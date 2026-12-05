'use client'
import { ArtImage } from './art-image'
import { startPoller, pageActive } from '../lib/poller'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/plugins/regions'
import {
  DOWNLOAD_URL, createEditJob, deleteEditDraft, Cut, EditParams, FadeEdit, fetchEditDraft,
  pollEditJob, Properties, saveEditDraft, songArtworkUrl, artworkUrl, stageArtwork, stagedArtworkUrl,
  addToLibrary, removeFromLibrary, restoreSong, fetchSongById, removeServerOfflineSong,
  fetchSongEligibility, SongEligibility, isLosslessEligible, type AlbumChoice, type ArtworkChoice,
} from '../lib/data'
import { isApiArtUrl, applyAll, applyArtwork, changedFields, missingEditorFields, cleanDraftOverrides, isSavableArtUrl, overridesToSend, undoFill, type EditorField, type EditorForm, type FindHit } from '../lib/editor-form'
import FindPanel from './find-panel'
import SuggestInput from './suggest-input'
import ConfirmDialog from './confirm-dialog'
import AlbumPicker from './album-picker'
import { uncacheSong, cacheSong } from '../lib/offline'
import { FaPlay, FaPause, FaTimes, FaUndo, FaRedo, FaTrash, FaCut, FaChevronDown, FaMusic, FaSearch, FaUpload } from 'react-icons/fa'
import { buttonClass } from './button'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../lib/query-keys'
import { usePlayer } from './player'
import { useToast } from './toast'
import { EVENTS } from '../lib/events'
import QueryError from './query-error'
import { routes, editSongRoute } from '../lib/routes'
import { makeLocalId } from '../lib/uuid'

import { snap as _snap } from '../lib/snap'
import ScrubInput from './scrub-input'

type Tab = 'audio' | 'properties'

// Map a buffer-offset (seconds from buffer start) back to original audio time using kept segments
function _bufTimeToOrig(elapsed: number, segs: [number, number][]): number {
  let rem = elapsed
  for (const [s, e] of segs) {
    const d = e - s
    if (rem <= d) return s + rem
    rem -= d
  }
  return segs.length > 0 ? segs[segs.length - 1][1] : elapsed
}

// Map an original audio time to its offset in the spliced buffer (snaps into-cut times to segment start)
function _origToBufOffset(origTime: number, segs: [number, number][]): number {
  let off = 0
  for (const [s, e] of segs) {
    if (origTime <= s) return off
    if (origTime <= e) return off + (origTime - s)
    off += e - s
  }
  return off
}

// Deterministic bar heights for the waveform loading skeleton (0-100%)
const WAVEFORM_SKELETON = Array.from({ length: 80 }, (_, i) => {
  const t = i / 79
  const env = Math.sin(t * Math.PI) * 0.7 + 0.3
  const wave = Math.abs(Math.sin(i * 1.7) * 0.5 + Math.sin(i * 0.9) * 0.3 + Math.sin(i * 3.1) * 0.2)
  return Math.max(4, Math.round(wave * env * 88 + 6))
})

const DEFAULT_PARAMS: EditParams = {
  trim_start: 0,
  trim_end: null,
  volume: 1.0,
  fades: [],
  speed: 1.0,
  normalize: false,
  cuts: [],
}

// The audio edits only, as the API takes them. Properties, album and artwork are
// added from their own state, and never carry over into a new copy's draft.
function stripClientIds({ trim_start, trim_end, volume, fades, speed, normalize, cuts }: EditParams): EditParams {
  return {
    trim_start, trim_end, volume, speed, normalize,
    cuts: cuts.map(({ start, end, fade_in, fade_out }) => ({ start, end, fade_in, fade_out })),
    fades: fades.map(({ start, end, type }) => ({ start, end, type })),
  }
}

function paramsChanged(p: EditParams) {
  return p.trim_start !== 0 || p.trim_end !== null || p.volume !== 1 || p.fades.length > 0 || p.speed !== 1 || p.normalize || p.cuts.length > 0
}

const DRAFT_EXPIRY_DAYS = 30
const MAX_FADE_DUR = 15
const MIN_REGION_DUR = 0.5
const DEFAULT_FADE_DUR = 10
const OBSTACLE_GAP = 0.1
const DRAFT_SKIP_KEY = 'sb-skip-draft-banner'
const BAR_W = 2, BAR_GAP = 1, BAR_R = 2

const DB_AXIS = [0, -6, -12] as const
function DbfsAxis() {
  return (
    <div className="relative w-12 shrink-0 mt-5 min-h-[80px] select-none pointer-events-none">
      {DB_AXIS.map(db => {
        const pct = (1 - Math.pow(10, db / 20)) / 2 * 100
        return (
          <div
            key={db}
            className="absolute right-0 flex items-center gap-1"
            style={{ top: `${pct}%`, transform: db === 0 ? 'none' : 'translateY(-50%)' }}
          >
            <span className="text-[11px] font-mono text-gray-400 dark:text-gray-500 tabular-nums leading-none">{db}</span>
            <div className="w-2 h-px bg-slate-500/30 dark:bg-slate-400/20" />
          </div>
        )
      })}
    </div>
  )
}

interface Props {
  songId: string
  properties: Properties
  artworkCached?: boolean
  artworkUpdatedAt?: number | null
  parentSongId?: string | null
  rootSongId?: string | null
  isAdmin: boolean
  onRetryAudio: () => void
}

export default function EditorModal({
  songId, properties: initialProperties, artworkCached, artworkUpdatedAt, parentSongId, rootSongId, isAdmin, onRetryAudio,
}: Props) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const modalRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Tab>('audio')

  // --- audio params ---
  const [params, setParams] = useState<EditParams>(DEFAULT_PARAMS)
  const [duration, setDuration] = useState(0)
  const [draftUpdatedAt, setDraftUpdatedAt] = useState<string | null>(null)
  const [draftSaveStatus, setDraftSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [eligibility, setEligibility] = useState<SongEligibility | null>(null)

  const isLossless = useMemo(() => isLosslessEligible(params), [params])

  // --- undo/redo ---
  const historyRef = useRef<EditParams[]>([])
  const redoStackRef = useRef<EditParams[]>([])
  const paramsRef = useRef<EditParams>(DEFAULT_PARAMS)
  const pendingSnapshotRef = useRef<EditParams | null>(null)
  const regionPreDragRef = useRef<EditParams | null>(null)
  const pollIntervalRef = useRef<(() => void) | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  // --- waveform ---
  const waveRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const regionsRef = useRef<ReturnType<typeof RegionsPlugin.create> | null>(null)
  const [wsReady, setWsReady] = useState(false)
  const wsReadyRef = useRef(false)
  const [wsLoadError, setWsLoadError] = useState<Error | null>(null)
  const [origLoadError, setOrigLoadError] = useState<Error | null>(null)
  const [wfPlaying, setWfPlaying] = useState(false)

  const trimParamsRef = useRef({ trim_start: 0, trim_end: null as number | null })

  // --- original waveform ---
  const origWaveRef = useRef<HTMLDivElement>(null)
  const wsOrigRef = useRef<WaveSurfer | null>(null)
  const [origReady, setOrigReady] = useState(false)
  const [origDuration, setOrigDuration] = useState(0)
  const [origPlaying, setOrigPlaying] = useState(false)

  // active waveform: ref for stale-closure-safe event handlers, state for render
  const activeWaveformRef = useRef<'orig' | 'edit'>('edit')
  const [activeWaveform, setActiveWaveform] = useState<'orig' | 'edit'>('edit')
  function switchToWaveform(w: 'orig' | 'edit') {
    activeWaveformRef.current = w
    setActiveWaveform(w)
  }

  // tracks the "current" edit song — transitions to result_song_id after a non-overwrite save
  const [activeSongId, setActiveSongId] = useState(songId)
  const activeSongIdRef = useRef(songId)
  const [activeRootSongId, setActiveRootSongId] = useState<string | null | undefined>(rootSongId)

  // audio source: always the root original so edits are never stacked
  const audioSourceId = activeRootSongId ?? activeSongId

  // --- preview (Web Audio) ---
  const fullQualityBufferRef = useRef<AudioBuffer | null>(null)
  const previewSrcRef = useRef<AudioBufferSourceNode | null>(null)
  const previewCtxRef = useRef<AudioContext | null>(null)
  const previewGenRef = useRef(0)
  const [previewing, setPreviewing] = useState(false)
  const previewRafRef = useRef<number | null>(null)
  const previewCtxStartTimeRef = useRef<number>(0)
  const previewTrimDurRef = useRef<number>(0)
  const previewTrimStartRef = useRef<number>(0)
  const previewBufferRef = useRef<AudioBuffer | null>(null)
  const previewSegmentsRef = useRef<[number, number][]>([])
  const programmaticRegionRef = useRef(false)

  const { pause: pausePlayer, isPlaying: playerIsPlaying } = usePlayer()
  const { showToast } = useToast()

  // --- draft auto-save ---
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // --- waveform canvas rendering ---
  const peaksRef = useRef<Array<Float32Array | number[]> | null>(null)
  const waveCtxRef = useRef<CanvasRenderingContext2D | null>(null)
  const waveRafRef = useRef<number | null>(null)
  const playPositionRef = useRef<number>(-1)
  const wsPlayRafRef = useRef<number | null>(null)
  const currentTimeLabelRef = useRef<HTMLSpanElement | null>(null)
  const origCurrentTimeLabelRef = useRef<HTMLSpanElement | null>(null)

  // --- timeline ruler ---
  const timelineCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const origTimelineCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const timelineContainerRef = useRef<HTMLDivElement>(null)
  const playheadRef = useRef<HTMLDivElement>(null)
  const hoverPlayheadRef = useRef<HTMLDivElement>(null)

  // --- hover overlay tracking (for cleanup on delete-while-hovered) ---
  const overlayElemsRef = useRef<Map<string, HTMLElement>>(new Map())

  // --- edit clipboard (cut/copy/paste) ---
  type ClipboardSingle = { kind: 'cut'; data: Cut } | { kind: 'fade'; data: FadeEdit }
  type ClipboardEntry = ClipboardSingle | { kind: 'all'; cuts: Cut[]; fades: FadeEdit[] }
  const clipboardRef = useRef<ClipboardEntry | null>(null)

  // --- multi-select (all) ---
  const [allSelected, setAllSelected] = useState(false)
  const allSelectedRef = useRef(false)

  // --- fade handle drag (capture listener, always reads latest handler via ref) ---
  const fadeHandleDragRef = useRef<(e: PointerEvent) => void>(() => {})
  const fadeHandleHoverRef = useRef<(e: MouseEvent) => void>(() => {})
  // which fade zone is hovered: { cutId, side: 'left'|'right' } or null
  const hoveredFadeRef = useRef<{ cutId: string; side: 'left' | 'right' } | null>(null)

  // --- region drag vs resize detection (true = body drag, false = handle resize) ---
  const isRegionDragRef = useRef(false)
  const resizeHandleRef = useRef<'left' | 'right' | null>(null)

  // --- job submit ---
  const [jobStatus, setJobStatus] = useState<'idle' | 'submitting' | 'polling' | 'done' | 'error'>('idle')
  const [overwrite, setOverwrite] = useState(false)

  // --- waveform context menu ---

  // --- region selection ---
  const [selectedRegionId, setSelectedRegionId] = useState<string | null>(null)
  const selectedRegionIdRef = useRef<string | null>(null)
  const regionElemsRef = useRef<Map<string, HTMLElement>>(new Map())
  const [regionContextMenu, setRegionContextMenu] = useState<{ x: number; y: number; regionId: string; time?: number } | null>(null)

  // --- close guard ---
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [draftSaveFailed, setDraftSaveFailed] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // --- paste warning ---
  const [pasteWarning, setPasteWarning] = useState<string | null>(null)
  const pasteWarnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  function showPasteWarning(msg: string) {
    if (pasteWarnTimerRef.current) clearTimeout(pasteWarnTimerRef.current)
    setPasteWarning(msg)
    pasteWarnTimerRef.current = setTimeout(() => setPasteWarning(null), 4000)
  }

  // --- restore ---
  const [restoreConfirm, setRestoreConfirm] = useState<'original' | 'last' | null>(null)
  const [restoring, setRestoring] = useState(false)

  // --- properties tab ---
  const [props, setProps] = useState<Properties>(initialProperties)
  const propsRef = useRef<Properties>(initialProperties)
  // The album picked in this edit, sent with drafts and the save. Kept out of
  // params so undo/redo of audio edits doesn't undo it.
  const albumChoiceRef = useRef<AlbumChoice | null>(null)
  const initialPropsRef = useRef<Properties>(initialProperties)
  const [publishAsOriginal, setPublishAsOriginal] = useState(false)
  // New artwork picked in this edit; the song keeps its own until a save.
  const [artwork, setArtwork] = useState<ArtworkChoice | null>(null)
  const artworkRef = useRef<ArtworkChoice | null>(null)
  // The search for artwork and details: the query it opened with, or null when shut.
  const [findQuery, setFindQuery] = useState<string | null>(null)
  // Art versions of songbird songs whose artwork is picked, for their preview URLs.
  const [pickedVersions, setPickedVersions] = useState<Record<string, number>>({})
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  // The stored draft holds something, so undoing it all must be stored too.
  const draftHasContentRef = useRef(false)
  // While a save runs it owns the draft: an autosave then could bring back one it used.
  const savingRef = useRef(false)
  const [extraPropsOpen, setExtraPropsOpen] = useState(false)
  const artworkInputRef = useRef<HTMLInputElement>(null)

  const mainWaveCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const origWaveCanvasRef = useRef<HTMLCanvasElement | null>(null)

  function drawDbfsGridlines(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const centerY = height / 2
    const DB_LEVELS = [0, -6, -12]
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const dpr = window.devicePixelRatio ?? 1
    ctx.save()
    for (const db of DB_LEVELS) {
      const lin = Math.pow(10, db / 20)
      const yOff = lin * centerY
      for (const y of db === 0 ? [centerY] : [centerY - yOff, centerY + yOff]) {
        ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.2)' : 'rgba(100,116,139,0.18)'
        ctx.lineWidth = dpr
        ctx.setLineDash(db === 0 ? [] : [4 * dpr, 5 * dpr])
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke()
      }
    }
    ctx.setLineDash([])
    ctx.restore()
  }

  const renderOrigWave = useCallback((peaks: Array<Float32Array | number[]>, ctx: CanvasRenderingContext2D) => {
    const isReplacement = origWaveCanvasRef.current && !origWaveCanvasRef.current.isConnected
    if (!origWaveCanvasRef.current || isReplacement) origWaveCanvasRef.current = ctx.canvas
    if (ctx.canvas !== origWaveCanvasRef.current) { ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); return }
    const peakData = peaks[0]
    if (!peakData) return
    const { width, height } = ctx.canvas
    const centerY = height / 2
    const step = BAR_W + BAR_GAP
    const numBars = Math.floor(width / step)
    const numSamples = peakData.length
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#64748b'
    for (let i = 0; i < numBars; i++) {
      const si = Math.floor((i / numBars) * numSamples)
      const ei = Math.min(si + Math.ceil(numSamples / numBars), numSamples)
      let peak = 0
      for (let j = si; j < ei; j++) peak = Math.max(peak, Math.abs(peakData[j]))
      const barH = Math.max(1, peak * centerY)
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(i * step, centerY - barH, BAR_W, barH * 2, Math.min(BAR_R, barH))
      else ctx.rect(i * step, centerY - barH, BAR_W, barH * 2)
      ctx.fill()
    }
    drawDbfsGridlines(ctx, width, height)
  }, [])

  const renderWave = useCallback((peaks: Array<Float32Array | number[]>, ctx: CanvasRenderingContext2D) => {
    const isReplacement = mainWaveCanvasRef.current && !mainWaveCanvasRef.current.isConnected
    if (!mainWaveCanvasRef.current || isReplacement) mainWaveCanvasRef.current = ctx.canvas
    if (ctx.canvas !== mainWaveCanvasRef.current) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      return
    }
    peaksRef.current = peaks
    waveCtxRef.current = ctx
    const p = paramsRef.current
    const dur = wsRef.current?.getDuration() ?? 0
    if (!dur) return
    const peakData = peaks[0]
    if (!peakData) return
    const { width, height } = ctx.canvas
    const centerY = height / 2
    const step = BAR_W + BAR_GAP
    const numBars = Math.floor(width / step)
    const numSamples = peakData.length
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? dur
    ctx.clearRect(0, 0, width, height)

    for (let i = 0; i < numBars; i++) {
      const x = i * step
      const t = (x / width) * dur
      let amp = 1.0
      let color = '#475569'
      if (t < trimStart || t > trimEnd) {
        continue
      } else {
        let handled = false
        for (const cut of p.cuts) {
          if (t >= cut.start && t <= cut.end) {
            amp = 0.05; color = '#dc2626'; handled = true; break
          }
          if (cut.fade_out > 0 && t >= cut.start - cut.fade_out && t < cut.start) {
            amp = Math.min(amp, 1 - (t - (cut.start - cut.fade_out)) / cut.fade_out)
            color = '#ef4444'; handled = true; break
          }
          if (cut.fade_in > 0 && t > cut.end && t <= cut.end + cut.fade_in) {
            amp = Math.min(amp, (t - cut.end) / cut.fade_in)
            color = '#ef4444'; handled = true; break
          }
        }
        if (!handled) {
          for (const fade of p.fades) {
            if (t >= fade.start && t <= fade.end) {
              const prog = (t - fade.start) / (fade.end - fade.start)
              amp = Math.min(amp, fade.type === 'in' ? prog : 1 - prog)
              color = fade.type === 'in' ? '#0ea5e9' : '#f59e0b'
              break
            }
          }
        }
      }
      const si = Math.floor((i / numBars) * numSamples)
      const ei = Math.min(si + Math.ceil(numSamples / numBars), numSamples)
      let peak = 0
      for (let j = si; j < ei; j++) peak = Math.max(peak, Math.abs(peakData[j]))
      const barH = Math.max(1, Math.min(centerY, peak * amp * p.volume * centerY))
      ctx.fillStyle = color
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(x, centerY - barH, BAR_W, barH * 2, Math.min(BAR_R, barH))
      else ctx.rect(x, centerY - barH, BAR_W, barH * 2)
      ctx.fill()
    }
    drawDbfsGridlines(ctx, width, height)
    // Fade handle bar + triangle — triangle sits at fade extent, bar connects to cut edge
    const HS = 7 * (window.devicePixelRatio ?? 1)
    for (const cut of p.cuts) {
      if (cut.start > trimEnd || cut.end < trimStart) continue
      const fadeOut = cut.fade_out ?? 0
      const fadeIn = cut.fade_in ?? 0
      const xL = (cut.start / dur) * width
      const xR = (cut.end / dur) * width
      const xFO = ((cut.start - fadeOut) / dur) * width
      const xFI = ((cut.end + fadeIn) / dur) * width
      const midY = 2 + HS / 2
      ctx.fillStyle = '#dc2626'
      // Fade-out: bar from triangle to cut edge, then left-pointing triangle at fade extent
      if (fadeOut > 0) ctx.fillRect(xFO, midY - 0.5, xL - xFO, 1)
      ctx.beginPath(); ctx.moveTo(xFO, 2); ctx.lineTo(xFO, 2 + HS); ctx.lineTo(xFO - HS, midY); ctx.closePath(); ctx.fill()
      // Fade-in: bar from cut edge to triangle, then right-pointing triangle at fade extent
      if (fadeIn > 0) ctx.fillRect(xR, midY - 0.5, xFI - xR, 1)
      ctx.beginPath(); ctx.moveTo(xFI, 2); ctx.lineTo(xFI, 2 + HS); ctx.lineTo(xFI + HS, midY); ctx.closePath(); ctx.fill()
    }
    // Selected cut(s): outline the full fade+cut zone
    const cutsToOutline = allSelectedRef.current
      ? p.cuts
      : p.cuts.filter(c => c.id === selectedRegionIdRef.current)
    ctx.strokeStyle = '#dc2626'
    ctx.lineWidth = 1.5
    for (const selCut of cutsToOutline) {
      const x1 = Math.max(0, ((selCut.start - (selCut.fade_out ?? 0)) / dur) * width)
      const x2 = Math.min(width, ((selCut.end + (selCut.fade_in ?? 0)) / dur) * width)
      ctx.beginPath()
      if (ctx.roundRect) ctx.roundRect(x1, 1, x2 - x1, height - 2, 2)
      else ctx.rect(x1, 1, x2 - x1, height - 2)
      ctx.stroke()
    }
    // Hovered fade zone: outline just that fade portion
    const hov = hoveredFadeRef.current
    if (hov) {
      const hovCut = p.cuts.find(c => c.id === hov.cutId)
      if (hovCut) {
        let hx1: number, hx2: number
        if (hov.side === 'left') {
          hx1 = Math.max(0, ((hovCut.start - (hovCut.fade_out ?? 0)) / dur) * width)
          hx2 = (hovCut.start / dur) * width
        } else {
          hx1 = (hovCut.end / dur) * width
          hx2 = Math.min(width, ((hovCut.end + (hovCut.fade_in ?? 0)) / dur) * width)
        }
        ctx.strokeStyle = '#dc2626'
        ctx.lineWidth = 1
        ctx.beginPath()
        if (ctx.roundRect) ctx.roundRect(hx1, 1, hx2 - hx1, height - 2, 2)
        else ctx.rect(hx1, 1, hx2 - hx1, height - 2)
        ctx.stroke()
      }
    }
  }, []) // stable — reads paramsRef / wsRef at call time


  // focus modal on mount so Space key is captured
  useEffect(() => { modalRef.current?.focus() }, [])

  // pause global player when editor opens
  useEffect(() => { pausePlayer() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the editor any way (save, back, a link) stops its preview. A Web Audio
  // preview outlives the page otherwise, with nothing left to stop it. stopPreview
  // reads only refs, so the first render's copy is current.
  useEffect(() => () => stopPreview(), [])

  // stop editor audio when global player starts
  useEffect(() => {
    if (playerIsPlaying) {
      wsRef.current?.pause()
      wsOrigRef.current?.pause()
      stopPreview()
    }
   
  }, [playerIsPlaying])

  // load draft on open
  useEffect(() => {
    fetchEditDraft(songId).then(draftWithMeta => {
      if (draftWithMeta) {
        const draft = draftWithMeta.params
        setDraftUpdatedAt(draftWithMeta.updated_at)
        const cuts: Cut[] = (draft.cuts ?? []).map(c => ({ ...c, fade_in: c.fade_in ?? 0, fade_out: c.fade_out ?? 0, id: makeLocalId() }))
        const fades: FadeEdit[] = (draft.fades ?? []).map(f => ({ ...f, id: makeLocalId() }))
        const p = { ...stripClientIds({ ...draft, cuts: [], fades: [] }), cuts, fades }
        setParams(p)
        if (wsReadyRef.current) { syncCutRegions(cuts); syncFadeRegions(fades) }
        albumChoiceRef.current = draft.album ?? null
        draftHasContentRef.current = paramsChanged(p) || !!(draft.properties_overrides || draft.album || draft.artwork)
        if (draft.properties_overrides || draft.artwork) {
          propsHydrated.current = false  // hydration shouldn't trigger autosave
          if (draft.properties_overrides) {
            const saved = initialPropsRef.current
            setProps({ ...saved, ...cleanDraftOverrides({ ...saved, ...draft.properties_overrides }, saved) })
          }
          setArtwork(draft.artwork ?? null)
        }
      }
    }).catch(() => {})
   
  }, [songId])

  // fetch eligibility on mount and when active song changes
  useEffect(() => {
    fetchSongEligibility(activeSongId).then(e => setEligibility(e ?? null)).catch(() => {})
  }, [activeSongId])

  // keep refs in sync for stale-closure-safe event handlers
  useEffect(() => { wsReadyRef.current = wsReady }, [wsReady])
  useEffect(() => { allSelectedRef.current = allSelected }, [allSelected])

  function applyRegionOutlines(selId: string | null, selAll: boolean) {
    regionElemsRef.current.forEach((el, id) => {
      const isCut = !id.startsWith('fade-') && id !== 'trim'
      const isSelected = selAll ? !isCut : (id === selId && !isCut)
      if ((selAll && !isCut) || (!selAll && id === selId && !isCut)) {
        let color = '#38bdf8'
        if (id.startsWith('fade-')) {
          const fade = paramsRef.current.fades.find(f => f.id === id.slice(5))
          color = fade?.type === 'out' ? '#f59e0b' : '#38bdf8'
        }
        el.style.outline = `2px solid ${color}`
      } else {
        el.style.outline = ''
      }
      el.style.outlineOffset = '1px'
      void isSelected // suppress unused warning
    })
  }

  useEffect(() => {
    selectedRegionIdRef.current = selectedRegionId
    applyRegionOutlines(selectedRegionId, allSelectedRef.current)
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current)
    waveRafRef.current = requestAnimationFrame(() => {
      if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
    })
   
  }, [selectedRegionId, renderWave])

  useEffect(() => {
    applyRegionOutlines(selectedRegionIdRef.current, allSelected)
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current)
    waveRafRef.current = requestAnimationFrame(() => {
      if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
    })
   
  }, [allSelected, renderWave])
  useEffect(() => {
    paramsRef.current = params
    trimParamsRef.current = { trim_start: params.trim_start, trim_end: params.trim_end }
    if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current)
    waveRafRef.current = requestAnimationFrame(() => {
      if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
    })
  }, [params, renderWave])

  const propsHydrated = useRef(false)

  // draw timeline ruler ticks when duration is known
  useEffect(() => {
    function drawRuler(canvas: HTMLCanvasElement) {
      const dpr = window.devicePixelRatio ?? 1
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      if (!w || !h) return
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.scale(dpr, dpr)
      const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      const tickColor = isDark ? '#4b5563' : '#d1d5db'
      const labelColor = isDark ? '#6b7280' : '#9ca3af'
      ctx.clearRect(0, 0, w, h)
      const candidates = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]
      const pxPerSec = w / duration
      const fontSize = Math.max(10, Math.min(14, Math.round(w / 28)))
      ctx.font = `${fontSize}px system-ui, sans-serif`
      const minLabelPx = ctx.measureText('0:00').width + fontSize * 2
      const majorInterval = candidates.find(c => c * pxPerSec >= minLabelPx) ?? 120
      const minorInterval = majorInterval / 4
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      for (let t = 0; t <= duration + 1e-6; t += minorInterval) {
        const x = Math.round((t / duration) * w)
        const isMajor = Math.round(t / minorInterval) % 4 === 0
        const tickH = isMajor ? 7 : 3
        ctx.fillStyle = tickColor
        ctx.fillRect(x, h - tickH, 1, tickH)
        if (isMajor && t > 0) {
          const m = Math.floor(t / 60)
          const s = Math.floor(t % 60)
          const label = m > 0 ? `${m}:${s.toString().padStart(2, '0')}` : `${s}s`
          ctx.fillStyle = labelColor
          ctx.fillText(label, x, 0)
        }
      }
    }
    if (!duration) return
    const canvases = [timelineCanvasRef.current, origTimelineCanvasRef.current].filter((c): c is HTMLCanvasElement => !!c)
    canvases.forEach(drawRuler)
    let raf: number | null = null
    const ro = new ResizeObserver(() => {
      if (raf !== null) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => { raf = null; canvases.forEach(drawRuler) })
    })
    canvases.forEach(c => ro.observe(c))
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onSchemeChange = () => {
      canvases.forEach(drawRuler)
      if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
    }
    mq.addEventListener('change', onSchemeChange)
    return () => { ro.disconnect(); if (raf !== null) cancelAnimationFrame(raf); mq.removeEventListener('change', onSchemeChange) }
  }, [duration])

  // diff props vs initial; null if identical (so we don't pollute the draft)
  const propsOverridesIfChanged = useCallback((): Properties | null => {
    const cur = propsRef.current
    const init = initialPropsRef.current
    const keys = Object.keys(cur) as (keyof Properties)[]
    for (const k of keys) {
      if (cur[k] !== init[k]) return { ...cur }
    }
    for (const k of Object.keys(init) as (keyof Properties)[]) {
      if (cur[k] !== init[k]) return { ...cur }
    }
    return null
  }, [])

  // What a draft or a save holds now.
  const editContent = useCallback((p: EditParams): EditParams => ({
    ...stripClientIds(p),
    properties_overrides: overridesToSend(propsOverridesIfChanged(), initialPropsRef.current),
    album: albumChoiceRef.current,
    artwork: artworkRef.current,
  }), [propsOverridesIfChanged])

  // Stores the draft, unless there is nothing to store and nothing stored to clear.
  const storeDraft = useCallback(async (p: EditParams): Promise<boolean> => {
    const content = editContent(p)
    const hasContent = paramsChanged(p) || !!(content.properties_overrides || content.album || content.artwork)
    if (!hasContent && !draftHasContentRef.current) return false
    // A draft emptied of everything is deleted, so it leaves the drafts list.
    if (hasContent) await saveEditDraft(activeSongIdRef.current, content)
    else await deleteEditDraft(activeSongIdRef.current)
    draftHasContentRef.current = hasContent
    return true
  }, [editContent])

  // debounced auto-save
  const scheduleSave = useCallback((p: EditParams) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    if (savingRef.current) return
    saveTimerRef.current = setTimeout(() => {
      storeDraft(p)
        .then(stored => stored ? fetchSongEligibility(activeSongIdRef.current).then(e => setEligibility(e ?? null)) : undefined)
        .catch(() => {})
    }, 1000)
  }, [storeDraft])

  // autosave when properties or artwork change (skip the initial mount + draft hydration)
  useEffect(() => {
    propsRef.current = props
    artworkRef.current = artwork
    if (!propsHydrated.current) { propsHydrated.current = true; return }
    scheduleSave(paramsRef.current)
  }, [props, artwork, scheduleSave])

  // A draft names a songbird song's artwork by id alone: look up its current version.
  useEffect(() => {
    if (artwork?.source !== 'song' || artwork.value in pickedVersions) return
    const id = artwork.value
    fetchSongById(id)
      .then(s => { if (s) setPickedVersions(v => ({ ...v, [id]: s.artwork_updated_at ?? 0 })) })
      .catch(() => {})
  }, [artwork, pickedVersions])

  // --- filling from a search result ---
  const currentForm = (): EditorForm => ({ props: propsRef.current, artwork: artworkRef.current, album: albumChoiceRef.current })

  function setForm(form: EditorForm) {
    propsRef.current = form.props
    artworkRef.current = form.artwork
    albumChoiceRef.current = form.album
    setProps(form.props)
    setArtwork(form.artwork)
  }

  function handleUseHit(hit: FindHit, what: 'artwork' | 'all') {
    if (hit.source === 'songbird') setPickedVersions(v => ({ ...v, [hit.songId]: hit.artworkVersion ?? 0 }))
    const before = currentForm()
    const after = (what === 'all' ? applyAll : applyArtwork)(before, hit, initialPropsRef.current)
    setForm(after)
    showToast(what === 'all' ? 'details filled in' : 'artwork picked', false, undefined,
      { label: 'Undo', run: () => setForm(undoFill(currentForm(), before, after)) })
  }

  // init WaveSurfer
  useEffect(() => {
    if (!waveRef.current) return
    const regions = RegionsPlugin.create()
    regionsRef.current = regions
    const ws = WaveSurfer.create({
      container: waveRef.current,
      cursorColor: '#38bdf8',
      height: 80,
      plugins: [regions],
      fetchParams: { credentials: 'include' },
      renderFunction: renderWave,
    })
    wsRef.current = ws
    // No official API to disable the progress overlay. Patch the internal renderer method.
    // If a WaveSurfer upgrade breaks this, the overlay returns (benign visual regression).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(ws as any).renderer.renderProgress = () => {}
    ws.load(`${DOWNLOAD_URL}/${audioSourceId}`).catch((err: Error) => {
      if (err?.name !== 'AbortError') { console.error('WaveSurfer load:', err); setWsLoadError(err) }
    })
    ws.on('ready', () => {
      const dur = ws.getDuration()
      setDuration(dur)
      setWsReady(true)
      const saved = sessionStorage.getItem(`sb-cursor-${songId}`)
      if (saved) {
        const t = parseFloat(saved)
        if (!isNaN(t) && t > 0 && t < dur) ws.seekTo(t / dur)
      }
      // Read current params via ref — avoids calling addRegion inside a state setter
      // (React StrictMode calls state updaters twice, which would create duplicate regions)
      const p = paramsRef.current
      programmaticRegionRef.current = true
      regions.addRegion({
        id: 'trim', start: p.trim_start, end: p.trim_end ?? dur,
        color: 'rgba(56,189,248,0.1)', drag: true, resize: true,
      })
      p.cuts.forEach(cut => {
        regions.addRegion({
          id: cut.id ?? makeLocalId(),
          start: cut.start, end: cut.end,
          color: 'transparent', drag: true, resize: true,
        })
      })
      p.fades.forEach(fade => {
        regions.addRegion({
          id: `fade-${fade.id ?? makeLocalId()}`,
          start: fade.start, end: fade.end,
          color: 'transparent',
          drag: true, resize: true,
        })
      })
      programmaticRegionRef.current = false
    })
    ws.on('timeupdate', (time: number) => {
      const dur = ws.getDuration()
      if (!dur || !playheadRef.current || !timelineContainerRef.current) return
      playheadRef.current.style.left = `${(time / dur) * 100}%`
      if (currentTimeLabelRef.current) currentTimeLabelRef.current.textContent = fmt(time)
      sessionStorage.setItem(`sb-cursor-${songId}`, String(time))
    })
    const stopWsPlayRaf = () => {
      if (wsPlayRafRef.current !== null) { cancelAnimationFrame(wsPlayRafRef.current); wsPlayRafRef.current = null }
    }
    ws.on('play', () => {
      setWfPlaying(true)
      const tick = () => {
        const t = ws.getCurrentTime()
        if (currentTimeLabelRef.current) currentTimeLabelRef.current.textContent = fmt(t)
        sessionStorage.setItem(`sb-cursor-${songId}`, String(t))
        wsPlayRafRef.current = requestAnimationFrame(tick)
      }
      wsPlayRafRef.current = requestAnimationFrame(tick)
    })
    ws.on('pause', () => {
      setWfPlaying(false)
      stopWsPlayRaf()
      if (wsPreviewRef.current) { wsPreviewRef.current = false; setPreviewing(false) }
    })
    ws.on('finish', () => {
      setWfPlaying(false)
      stopWsPlayRaf()
      if (wsPreviewRef.current) { wsPreviewRef.current = false; setPreviewing(false); return }
    })
    ws.on('error', (err: Error) => { if (err?.name !== 'AbortError') { console.error('WaveSurfer:', err); setWsLoadError(err) } })
    regions.on('region-created', region => {
      const el = region.element as HTMLElement
      const isTrim = region.id === 'trim'
      const isCut = !isTrim && !region.id.startsWith('fade-')
      el.style.boxSizing = 'border-box'
      const handleColor = isTrim ? '#0369a1'
        : isCut ? '#b91c1c'
        : (paramsRef.current.fades.find(f => f.id === region.id.slice(5))?.type === 'in' ? '#0369a1' : '#92400e')
      const isTouch = navigator.maxTouchPoints > 0
      const handleW = isTouch ? '12px' : '10px'
      el.querySelectorAll<HTMLElement>('[part*="region-handle"]').forEach(h => {
        const isLeft = h.getAttribute('part')?.includes('left') ?? false
        Object.assign(h.style, {
          width: handleW,
          backgroundColor: 'transparent',
          borderLeft: isLeft ? `2px solid ${handleColor}` : 'none',
          borderRight: !isLeft ? `2px solid ${handleColor}` : 'none',
          cursor: 'ew-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: '10',
        })
        const grip = document.createElement('div')
        Object.assign(grip.style, {
          width: isTouch ? '3px' : '2px',
          height: isTouch ? '26px' : '20px',
          borderRadius: '1px',
          backgroundColor: handleColor,
          opacity: '0.8',
          pointerEvents: 'none',
        })
        h.appendChild(grip)
      })

      regionElemsRef.current.set(region.id, el)

      // click → select (stop propagation so waveform click doesn't also fire)
      el.addEventListener('click', e => {
        e.stopPropagation()
        setAllSelected(false)
        setSelectedRegionId(prev => prev === region.id ? null : region.id)
        setRegionContextMenu(null)
      })

      el.addEventListener('pointerdown', e => {
        const target = e.target as Element
        const isHandle = target.matches('[part*="region-handle"], [part*="region-handle"] *')
        isRegionDragRef.current = !isHandle
        if (isHandle) {
          const handleEl = (target.closest('[part*="region-handle"]') ?? target) as Element
          resizeHandleRef.current = handleEl.getAttribute('part')?.includes('left') ? 'left' : 'right'
        } else {
          resizeHandleRef.current = null
        }
      })

      el.addEventListener('contextmenu', e => {
        e.preventDefault()
        e.stopPropagation()
        if (isTrim) {
          const dur = wsRef.current?.getDuration() ?? 0
          const rect = el.parentElement?.getBoundingClientRect() ?? el.getBoundingClientRect()
          const time = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * dur
          setRegionContextMenu({ x: e.clientX, y: e.clientY, regionId: region.id, time })
          return
        }
        setSelectedRegionId(region.id)
        setRegionContextMenu({ x: e.clientX, y: e.clientY, regionId: region.id })
      })

      // long press → region context menu (mobile)
      let longPressTimer: ReturnType<typeof setTimeout> | null = null
      el.addEventListener('touchstart', e => {
        if (isTrim) {
          longPressTimer = setTimeout(() => {
            const touch = e.touches[0]
            const dur = wsRef.current?.getDuration() ?? 0
            const rect = el.parentElement?.getBoundingClientRect() ?? el.getBoundingClientRect()
            const time = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width)) * dur
            setRegionContextMenu({ x: touch.clientX, y: touch.clientY, regionId: region.id, time })
          }, 800)
          return
        }
        longPressTimer = setTimeout(() => {
          const touch = e.touches[0]
          setSelectedRegionId(region.id)
          setRegionContextMenu({ x: touch.clientX, y: touch.clientY, regionId: region.id })
        }, 800)
      }, { passive: true })
      el.addEventListener('touchend', () => { if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null } })
      el.addEventListener('touchmove', () => { if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null } })

      // hover overlay for cuts (shows extended fade zone)
      let overlay: HTMLElement | null = null
      let rafId: number | null = null
      const syncOverlay = () => {
        if (!overlay) return
        const cut = paramsRef.current.cuts.find(c => c.id === region.id)
        const dur = wsRef.current?.getDuration() ?? 1
        const container = el.parentElement
        if (!container) return
        const pxPerSec = container.clientWidth / dur
        const fadeOutPx = (cut?.fade_out ?? 0) * pxPerSec
        const fadeInPx = (cut?.fade_in ?? 0) * pxPerSec
        overlay.style.left = `${el.offsetLeft - fadeOutPx}px`
        overlay.style.width = `${el.clientWidth + fadeOutPx + fadeInPx}px`
        rafId = requestAnimationFrame(syncOverlay)
      }
      el.addEventListener('mouseenter', () => {
        if (isCut) {
          const container = el.parentElement
          if (container) {
            overlay = document.createElement('div')
            Object.assign(overlay.style, {
              position: 'absolute', top: '0', height: '100%',
              pointerEvents: 'none', boxSizing: 'border-box',
              border: `2px solid ${handleColor}`,
            })
            container.appendChild(overlay)
            overlayElemsRef.current.set(region.id, overlay)
            syncOverlay()
          }
        } else {
          const isFadeOut = region.id.startsWith('fade-') &&
            paramsRef.current.fades.find(f => f.id === region.id.slice(5))?.type === 'out'
          el.style.boxShadow = `0 0 0 2px ${isFadeOut ? '#f59e0b' : '#38bdf8'}`
        }
      })
      el.addEventListener('mouseleave', () => {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null }
        if (overlay) { overlay.remove(); overlay = null; overlayElemsRef.current.delete(region.id) }
        el.style.boxShadow = ''
      })
    })
    regions.on('region-removed', region => {
      regionElemsRef.current.delete(region.id)
      const staleOverlay = overlayElemsRef.current.get(region.id)
      if (staleOverlay) { staleOverlay.remove(); overlayElemsRef.current.delete(region.id) }
      if (selectedRegionIdRef.current === region.id) setSelectedRegionId(null)
    })
    regions.on('region-update', r => {
      if (programmaticRegionRef.current) return
      const dur = wsRef.current?.getDuration() ?? duration
      if (r.id === 'trim') {
        setParams(prev => {
          if (!regionPreDragRef.current) regionPreDragRef.current = prev
          const preDrag = regionPreDragRef.current ?? prev
          const origTrimSize = (preDrag.trim_end ?? dur) - preDrag.trim_start
          const isDragTrim = isRegionDragRef.current
          const contentStarts = [...prev.cuts.map(c => c.start - (c.fade_out ?? 0)), ...prev.fades.map(f => f.start)]
          const contentEnds = [...prev.cuts.map(c => c.end + (c.fade_in ?? 0)), ...prev.fades.map(f => f.end)]
          const hasContent = contentStarts.length > 0
          let newStart: number
          let newEnd: number
          if (isDragTrim) {
            newStart = Math.max(0, Math.min(dur - origTrimSize, r.start))
            newEnd = newStart + origTrimSize
            if (hasContent) {
              const minC = Math.min(...contentStarts)
              const maxC = Math.max(...contentEnds)
              if (newStart > minC) { newStart = minC; newEnd = newStart + origTrimSize }
              if (newEnd < maxC) { newEnd = maxC; newStart = newEnd - origTrimSize }
              newStart = Math.max(0, newStart)
              newEnd = Math.min(dur, newEnd)
            }
          } else {
            newStart = Math.max(0, r.start)
            newEnd = Math.min(dur, r.end)
            if (hasContent) {
              newStart = Math.min(newStart, Math.min(...contentStarts))
              newEnd = Math.max(newEnd, Math.max(...contentEnds))
            }
          }
          if (newEnd - newStart < MIN_REGION_DUR) {
            if (Math.abs(newStart - prev.trim_start) >= Math.abs(newEnd - (prev.trim_end ?? dur))) {
              newStart = newEnd - MIN_REGION_DUR
            } else {
              newEnd = newStart + MIN_REGION_DUR
            }
          }
          if (newStart !== r.start || newEnd !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start: newStart, end: newEnd })
            programmaticRegionRef.current = false
          }
          return { ...prev, trim_start: newStart, trim_end: newEnd }
        })
      } else if (r.id.startsWith('fade-')) {
        const fadeId = r.id.slice(5)
        setParams(prev => {
          if (!regionPreDragRef.current) regionPreDragRef.current = prev
          const trimStart = prev.trim_start
          const trimEnd = prev.trim_end ?? dur
          const isDrag = isRegionDragRef.current
          const preDragFade = regionPreDragRef.current?.fades.find(f => f.id === fadeId)
          const origSize = preDragFade ? preDragFade.end - preDragFade.start : undefined
          const fade = prev.fades.find(f => f.id === fadeId)
          const obstacles = [
            ...prev.fades,
            ...prev.cuts.map(c => ({ id: c.id, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
          ]
          let start: number, end: number
          if (isDrag) {
            const snapped = _snap(r.start, r.end, obstacles, fadeId, trimStart, trimEnd, true, origSize)
            start = snapped.start; end = snapped.end
          } else if (fade) {
            const leftMoved = r.start !== fade.start
            start = Math.max(trimStart, r.start)
            end = Math.min(trimEnd, r.end)
            for (const obs of obstacles.filter(o => o.id !== fadeId)) {
              if (start < obs.end && end > obs.start) {
                if (leftMoved) start = obs.end; else end = obs.start
              }
            }
            if (end - start < MIN_REGION_DUR) {
              if (leftMoved) start = end - MIN_REGION_DUR; else end = start + MIN_REGION_DUR
            }
            if (end - start > MAX_FADE_DUR) {
              if (leftMoved) start = end - MAX_FADE_DUR; else end = start + MAX_FADE_DUR
            }
          } else {
            start = r.start; end = r.end
          }
          if (start !== r.start || end !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start, end })
            programmaticRegionRef.current = false
          }
          return { ...prev, fades: prev.fades.map(f => f.id === fadeId ? { ...f, start, end } : f) }
        })
      } else {
        setParams(prev => {
          if (!regionPreDragRef.current) regionPreDragRef.current = prev
          const trimStart = prev.trim_start
          const trimEnd = prev.trim_end ?? dur
          const isDrag = isRegionDragRef.current
          const cut = prev.cuts.find(c => c.id === r.id)
          const fadeOut = cut?.fade_out ?? 0
          const fadeIn = cut?.fade_in ?? 0
          const preDragCut = regionPreDragRef.current?.cuts.find(c => c.id === r.id)
          const origExtSize = preDragCut
            ? (preDragCut.end + (preDragCut.fade_in ?? 0)) - (preDragCut.start - (preDragCut.fade_out ?? 0))
            : undefined
          const obstacles = [
            ...prev.cuts.map(c => ({ id: c.id, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
            ...prev.fades,
          ]
          let start: number, end: number
          if (isDrag) {
            const ext = _snap(r.start - fadeOut, r.end + fadeIn, obstacles, r.id, trimStart, trimEnd, true, origExtSize)
            start = ext.start + fadeOut
            end = ext.end - fadeIn
          } else if (cut) {
            if (resizeHandleRef.current === 'left') {
              end = cut.end
              start = Math.max(trimStart, r.start)
              for (const obs of obstacles.filter(o => o.id !== r.id)) {
                if (start < obs.end && end > obs.start) start = obs.end
              }
              if (end - start < MIN_REGION_DUR) start = end - MIN_REGION_DUR
            } else {
              start = cut.start
              end = Math.min(trimEnd, r.end)
              for (const obs of obstacles.filter(o => o.id !== r.id)) {
                if (start < obs.end && end > obs.start) end = obs.start
              }
              if (end - start < MIN_REGION_DUR) end = start + MIN_REGION_DUR
            }
          } else {
            start = r.start; end = r.end
          }
          if (start !== r.start || end !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start, end })
            programmaticRegionRef.current = false
          }
          return { ...prev, cuts: prev.cuts.map(c => c.id === r.id ? { ...c, start, end } : c) }
        })
      }
    })
    regions.on('region-updated', r => {
      if (programmaticRegionRef.current) return
      if (r.id === 'trim') {
        setParams(prev => {
          // region-update ran correct constrained math throughout the drag — trust those values
          const dur = wsRef.current?.getDuration() ?? duration
          const trimStart = prev.trim_start
          const trimEnd = prev.trim_end ?? dur
          if (trimStart !== r.start || trimEnd !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start: trimStart, end: trimEnd })
            programmaticRegionRef.current = false
          }
          const next = { ...prev, trim_start: trimStart, trim_end: trimEnd }
          scheduleSave(next)
          return next
        })
      } else if (r.id.startsWith('fade-')) {
        const fadeId = r.id.slice(5)
        setParams(prev => {
          if (!regionPreDragRef.current) regionPreDragRef.current = prev
          const trimStart = prev.trim_start
          const dur = wsRef.current?.getDuration() ?? duration
          const trimEnd = prev.trim_end ?? dur
          const isDrag = isRegionDragRef.current
          const preDragFade = regionPreDragRef.current?.fades.find(f => f.id === fadeId)
          const origSize = preDragFade ? preDragFade.end - preDragFade.start : undefined
          const fade = prev.fades.find(f => f.id === fadeId)
          const obstacles = [
            ...prev.fades,
            ...prev.cuts.map(c => ({ id: c.id, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
          ]
          let start: number, end: number
          if (isDrag) {
            const snapped = _snap(r.start, r.end, obstacles, fadeId, trimStart, trimEnd, true, origSize)
            start = snapped.start; end = snapped.end
          } else if (fade) {
            const leftMoved = r.start !== fade.start
            start = Math.max(trimStart, r.start)
            end = Math.min(trimEnd, r.end)
            for (const obs of obstacles.filter(o => o.id !== fadeId)) {
              if (start < obs.end && end > obs.start) {
                if (leftMoved) start = obs.end; else end = obs.start
              }
            }
            if (end - start < MIN_REGION_DUR) {
              if (leftMoved) start = end - MIN_REGION_DUR; else end = start + MIN_REGION_DUR
            }
            if (end - start > MAX_FADE_DUR) {
              if (leftMoved) start = end - MAX_FADE_DUR; else end = start + MAX_FADE_DUR
            }
          } else {
            start = r.start; end = r.end
          }
          if (start !== r.start || end !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start, end })
            programmaticRegionRef.current = false
          }
          const next = { ...prev, fades: prev.fades.map(f => f.id === fadeId ? { ...f, start, end } : f) }
          scheduleSave(next)
          return next
        })
      } else {
        setParams(prev => {
          if (!regionPreDragRef.current) regionPreDragRef.current = prev
          const trimStart = prev.trim_start
          const dur = wsRef.current?.getDuration() ?? duration
          const trimEnd = prev.trim_end ?? dur
          const isDrag = isRegionDragRef.current
          const cut = prev.cuts.find(c => c.id === r.id)
          const fadeOut = cut?.fade_out ?? 0
          const fadeIn = cut?.fade_in ?? 0
          const preDragCut = regionPreDragRef.current?.cuts.find(c => c.id === r.id)
          const origExtSize = preDragCut
            ? (preDragCut.end + (preDragCut.fade_in ?? 0)) - (preDragCut.start - (preDragCut.fade_out ?? 0))
            : undefined
          const obstacles = [
            ...prev.cuts.map(c => ({ id: c.id, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
            ...prev.fades,
          ]
          let start: number, end: number
          if (isDrag) {
            const ext = _snap(r.start - fadeOut, r.end + fadeIn, obstacles, r.id, trimStart, trimEnd, true, origExtSize)
            start = ext.start + fadeOut
            end = ext.end - fadeIn
          } else if (cut) {
            if (resizeHandleRef.current === 'left') {
              end = cut.end
              start = Math.max(trimStart, r.start)
              for (const obs of obstacles.filter(o => o.id !== r.id)) {
                if (start < obs.end && end > obs.start) start = obs.end
              }
              if (end - start < MIN_REGION_DUR) start = end - MIN_REGION_DUR
            } else {
              start = cut.start
              end = Math.min(trimEnd, r.end)
              for (const obs of obstacles.filter(o => o.id !== r.id)) {
                if (start < obs.end && end > obs.start) end = obs.start
              }
              if (end - start < MIN_REGION_DUR) end = start + MIN_REGION_DUR
            }
          } else {
            start = r.start; end = r.end
          }
          if (start !== r.start || end !== r.end) {
            programmaticRegionRef.current = true
            r.setOptions({ start, end })
            programmaticRegionRef.current = false
          }
          const next = { ...prev, cuts: prev.cuts.map(c => c.id === r.id ? { ...c, start, end } : c) }
          scheduleSave(next)
          return next
        })
      }
    })

    function handleRegionDragEnd() {
      isRegionDragRef.current = false
      resizeHandleRef.current = null
      const snapshot = regionPreDragRef.current
      if (!snapshot) return
      regionPreDragRef.current = null
      pushHistory(snapshot)
    }
    window.addEventListener('mouseup', handleRegionDragEnd)
    window.addEventListener('touchend', handleRegionDragEnd)
    window.addEventListener('pointerup', handleRegionDragEnd)

    // WaveSurfer debounces its own resize by 100ms — bypass it so regions
    // and waveform stay in sync during continuous window/orientation resize.
    let waveResizeRaf: number | null = null
    const waveRo = new ResizeObserver(() => {
      if (waveResizeRaf !== null) cancelAnimationFrame(waveResizeRaf)
      waveResizeRaf = requestAnimationFrame(() => {
        waveResizeRaf = null
        ws.getRenderer().reRender()
      })
    })
    waveRo.observe(waveRef.current)

    return () => {
      waveRo.disconnect()
      if (waveResizeRaf !== null) cancelAnimationFrame(waveResizeRaf)
      window.removeEventListener('mouseup', handleRegionDragEnd)
      window.removeEventListener('touchend', handleRegionDragEnd)
      window.removeEventListener('pointerup', handleRegionDragEnd)
      if (pollIntervalRef.current) { pollIntervalRef.current(); pollIntervalRef.current = null }
      if (waveRafRef.current) { cancelAnimationFrame(waveRafRef.current); waveRafRef.current = null }
      if (wsPlayRafRef.current !== null) { cancelAnimationFrame(wsPlayRafRef.current); wsPlayRafRef.current = null }
      peaksRef.current = null
      waveCtxRef.current = null
      mainWaveCanvasRef.current = null
      wsRef.current = null
      regionsRef.current = null
      ws.destroy()
    }
  }, [songId, audioSourceId, scheduleSave, renderWave])

  // Attach capturing pointerdown + mousemove listeners for fade handle interaction
  useEffect(() => {
    const container = waveRef.current
    if (!container) return
    const downHandler = (e: PointerEvent) => fadeHandleDragRef.current(e)
    const moveHandler = (e: MouseEvent) => fadeHandleHoverRef.current(e)
    const leaveHandler = () => {
      if (!hoveredFadeRef.current) return
      hoveredFadeRef.current = null
      if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current)
      waveRafRef.current = requestAnimationFrame(() => {
        if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
      })
    }
    container.addEventListener('pointerdown', downHandler, { capture: true })
    container.addEventListener('mousemove', moveHandler)
    container.addEventListener('mouseleave', leaveHandler)
    return () => {
      container.removeEventListener('pointerdown', downHandler, { capture: true })
      container.removeEventListener('mousemove', moveHandler)
      container.removeEventListener('mouseleave', leaveHandler)
    }
  }, [])

  // original waveform — read-only, no regions
  useEffect(() => {
    if (!origWaveRef.current) return
    const ws = WaveSurfer.create({
      container: origWaveRef.current,
      cursorColor: '#38bdf8',
      height: 80,
      fetchParams: { credentials: 'include' },
      renderFunction: renderOrigWave,
    })
    wsOrigRef.current = ws
     
    ws.load(`${DOWNLOAD_URL}/${audioSourceId}`).catch((err: Error) => {
      if (err?.name !== 'AbortError') { console.error('WaveSurfer orig:', err); setOrigLoadError(err) }
    })
    ws.on('ready', () => {
      setOrigReady(true)
      setOrigDuration(ws.getDuration())
      const saved = sessionStorage.getItem(`sb-cursor-orig-${songId}`)
      if (saved) {
        const t = parseFloat(saved)
        const dur = ws.getDuration()
        if (!isNaN(t) && t > 0 && t < dur) ws.seekTo(t / dur)
      }
    })
    ws.on('timeupdate', (time: number) => {
      if (origCurrentTimeLabelRef.current) origCurrentTimeLabelRef.current.textContent = fmt(time)
      sessionStorage.setItem(`sb-cursor-orig-${songId}`, String(time))
    })
    ws.on('play', () => setOrigPlaying(true))
    ws.on('pause', () => setOrigPlaying(false))
    ws.on('finish', () => setOrigPlaying(false))
    ws.on('error', (err: Error) => { if (err?.name !== 'AbortError') { console.error('WaveSurfer orig:', err); setOrigLoadError(err) } })
    return () => { wsOrigRef.current = null; ws.destroy() }
  }, [audioSourceId])

  // decode full-quality audio buffer for preview (WaveSurfer decodes at 8 kHz for waveform only)
  useEffect(() => {
    let cancelled = false
    fullQualityBufferRef.current = null
    fetch(`${DOWNLOAD_URL}/${audioSourceId}`, { credentials: 'include' })
      .then(r => r.arrayBuffer())
      .then(ab => {
        if (cancelled) return
        const ctx = new AudioContext()
        // Closed whether or not the file decodes: browsers cap live contexts.
        return ctx.decodeAudioData(ab).finally(() => ctx.close())
      })
      .then(buf => { if (!cancelled && buf) fullQualityBufferRef.current = buf })
      .catch(() => {})
    return () => { cancelled = true }
  }, [audioSourceId])

  // sync volume — clamp to [0,1] since HTMLMediaElement.volume only accepts that range
  useEffect(() => { wsRef.current?.setVolume(Math.min(1, params.volume)) }, [params.volume])

  function pushHistory(snapshot: EditParams) {
    historyRef.current = [...historyRef.current.slice(-19), snapshot]
    redoStackRef.current = []
    setCanUndo(true)
    setCanRedo(false)
  }

  function undo() {
    const hist = historyRef.current
    if (hist.length === 0) return
    const prev = hist[hist.length - 1]
    historyRef.current = hist.slice(0, -1)
    setCanUndo(historyRef.current.length > 0)
    redoStackRef.current = [...redoStackRef.current, paramsRef.current]
    setCanRedo(true)
    applyParams(prev)
    scheduleSave(prev)
  }

  function redo() {
    const stack = redoStackRef.current
    if (stack.length === 0) return
    const next = stack[stack.length - 1]
    redoStackRef.current = stack.slice(0, -1)
    setCanRedo(redoStackRef.current.length > 0)
    historyRef.current = [...historyRef.current, paramsRef.current]
    setCanUndo(true)
    applyParams(next)
    scheduleSave(next)
  }

  function syncCutRegions(cuts: Cut[]) {
    if (!regionsRef.current) return
    programmaticRegionRef.current = true
    regionsRef.current.getRegions().filter(r => r.id !== 'trim' && !r.id.startsWith('fade-')).forEach(r => r.remove())
    cuts.forEach(cut => {
      regionsRef.current!.addRegion({
        id: cut.id ?? makeLocalId(),
        start: cut.start, end: cut.end,
        color: 'rgba(239,68,68,0.15)', drag: true, resize: true,
      })
    })
    programmaticRegionRef.current = false
  }

  function syncFadeRegions(fades: FadeEdit[]) {
    if (!regionsRef.current) return
    programmaticRegionRef.current = true
    regionsRef.current.getRegions().filter(r => r.id.startsWith('fade-')).forEach(r => r.remove())
    fades.forEach(fade => {
      regionsRef.current!.addRegion({
        id: `fade-${fade.id ?? makeLocalId()}`,
        start: fade.start, end: fade.end,
        color: 'transparent',
        drag: true, resize: true,
      })
    })
    programmaticRegionRef.current = false
  }

  function applyParams(p: EditParams) {
    setParams(p)
    const region = regionsRef.current?.getRegions().find(r => r.id === 'trim')
    if (region && duration > 0) region.setOptions({ start: p.trim_start, end: p.trim_end ?? duration, drag: true })
    wsRef.current?.setVolume(p.volume)
    syncCutRegions(p.cuts)
    syncFadeRegions(p.fades)
  }

  function addCut() {
    if (!wsReady || !duration) return
    const p = paramsRef.current
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? duration
    const span = Math.min(10, trimEnd - trimStart)
    const obstacles = [
      ...p.fades,
      ...p.cuts.map(c => ({ ...c, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
    ].sort((a, b) => a.start - b.start)
    const cursor = wsRef.current?.getCurrentTime() ?? (trimStart + trimEnd) / 2
    let start = Math.max(trimStart, Math.min(trimEnd - span, cursor - span / 2))
    for (let i = 0; i <= obstacles.length; i++) {
      const end = Math.min(trimEnd, start + span)
      if (end - start < MIN_REGION_DUR) { showPasteWarning('No room for a new cut — remove or shrink existing regions first'); return }
      const hit = obstacles.find(o => start < o.end && end > o.start)
      if (!hit) break
      start = hit.end + OBSTACLE_GAP
    }
    const end = Math.min(trimEnd, start + span)
    if (end - start < MIN_REGION_DUR) { showPasteWarning('No room for a new cut — remove or shrink existing regions first'); return }
    const id = makeLocalId()
    pushHistory(p)
    regionsRef.current?.addRegion({ id, start, end, color: 'transparent', drag: true, resize: true })
    setParams(prev => ({ ...prev, cuts: [...prev.cuts, { id, start, end, fade_in: 0, fade_out: 0 }] }))
  }

  function removeCut(id: string) {
    pushHistory(paramsRef.current)
    regionsRef.current?.getRegions().find(r => r.id === id)?.remove()
    setParams(prev => ({ ...prev, cuts: prev.cuts.filter(c => c.id !== id) }))
  }

  function updateCutFade(id: string, key: 'fade_in' | 'fade_out', value: number) {
    setParams(prev => {
      const cut = prev.cuts.find(c => c.id === id)
      if (!cut) return prev
      const trimStart = prev.trim_start
      const trimEnd = prev.trim_end ?? duration
      let clamped = value
      if (key === 'fade_out') {
        const leftEdges = [
          trimStart,
          ...prev.fades.filter(f => f.end <= cut.start).map(f => f.end),
          ...prev.cuts.filter(c => c.id !== id && c.end <= cut.start).map(c => c.end + (c.fade_in ?? 0)),
        ]
        clamped = Math.min(value, cut.start - Math.max(...leftEdges))
      } else {
        const rightEdges = [
          trimEnd,
          ...prev.fades.filter(f => f.start >= cut.end).map(f => f.start),
          ...prev.cuts.filter(c => c.id !== id && c.start >= cut.end).map(c => c.start - (c.fade_out ?? 0)),
        ]
        clamped = Math.min(value, Math.min(...rightEdges) - cut.end)
      }
      const next = { ...prev, cuts: prev.cuts.map(c => c.id === id ? { ...c, [key]: Math.max(0, clamped) } : c) }
      scheduleSave(next)
      return next
    })
  }

  function addFade(type: 'in' | 'out') {
    if (!wsReady || !duration) return
    const p = paramsRef.current
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? duration
    const obstacles = [
      ...p.fades,
      ...p.cuts.map(c => ({ ...c, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
    ].sort((a, b) => a.start - b.start)
    let start: number, end: number
    if (type === 'in') {
      start = trimStart
      end = Math.min(trimEnd, trimStart + DEFAULT_FADE_DUR)
      for (const o of obstacles) {
        if (start < o.end && end > o.start) { start = o.end + OBSTACLE_GAP; end = Math.min(trimEnd, start + DEFAULT_FADE_DUR) }
      }
    } else {
      end = trimEnd
      start = Math.max(trimStart, trimEnd - DEFAULT_FADE_DUR)
      for (const o of [...obstacles].reverse()) {
        if (start < o.end && end > o.start) { end = o.start - OBSTACLE_GAP; start = Math.max(trimStart, end - DEFAULT_FADE_DUR) }
      }
    }
    if (end - start < MIN_REGION_DUR) { showPasteWarning('No room for a new fade — remove or shrink existing regions first'); return }
    const id = makeLocalId()
    pushHistory(paramsRef.current)
    regionsRef.current?.addRegion({ id: `fade-${id}`, start, end, color: 'transparent', drag: true, resize: true })
    setParams(prev => ({ ...prev, fades: [...prev.fades, { id, start, end, type }] }))
  }

  function addCutAtTime(time: number) {
    if (!wsReady || !duration) return
    const p = paramsRef.current
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? duration
    const span = Math.min(10, trimEnd - trimStart)
    const obstacles = [
      ...p.fades,
      ...p.cuts.map(c => ({ ...c, start: c.start - (c.fade_out ?? 0), end: c.end + (c.fade_in ?? 0) })),
    ].sort((a, b) => a.start - b.start)
    let start = Math.max(trimStart, Math.min(trimEnd - span, time - span / 2))
    for (let i = 0; i <= obstacles.length; i++) {
      const end = Math.min(trimEnd, start + span)
      if (end - start < MIN_REGION_DUR) return
      const hit = obstacles.find(o => start < o.end && end > o.start)
      if (!hit) break
      start = hit.end + OBSTACLE_GAP
    }
    const end = Math.min(trimEnd, start + span)
    if (end - start < MIN_REGION_DUR) return
    const id = makeLocalId()
    pushHistory(p)
    regionsRef.current?.addRegion({ id, start, end, color: 'transparent', drag: true, resize: true })
    setParams(prev => ({ ...prev, cuts: [...prev.cuts, { id, start, end, fade_in: 0, fade_out: 0 }] }))
  }

  function addFadeAtTime(time: number, type: 'in' | 'out') {
    if (!wsReady || !duration) return
    const p = paramsRef.current
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? duration
    let start: number, end: number
    if (type === 'in') {
      start = Math.max(trimStart, time)
      end = Math.min(trimEnd, start + DEFAULT_FADE_DUR)
    } else {
      end = Math.min(trimEnd, time)
      start = Math.max(trimStart, end - DEFAULT_FADE_DUR)
    }
    if (end - start < 0.5) return
    const id = makeLocalId()
    pushHistory(p)
    regionsRef.current?.addRegion({ id: `fade-${id}`, start, end, color: 'transparent', drag: true, resize: true })
    setParams(prev => ({ ...prev, fades: [...prev.fades, { id, start, end, type }] }))
  }

  function removeFade(id: string) {
    pushHistory(paramsRef.current)
    regionsRef.current?.getRegions().find(r => r.id === `fade-${id}`)?.remove()
    setParams(prev => {
      const next = { ...prev, fades: prev.fades.filter(f => f.id !== id) }
      scheduleSave(next)
      return next
    })
  }

  function executePaste(atTime?: number) {
    const entry = clipboardRef.current
    if (!entry) return
    const p = paramsRef.current
    const dur = wsRef.current?.getDuration() ?? 0
    const trimStart = p.trim_start
    const trimEnd = p.trim_end ?? dur
    pushHistory(p)

    // compute delta for "paste here" — shift so earliest edge aligns with atTime
    let delta = 0
    if (atTime !== undefined) {
      if (entry.kind === 'all') {
        const earliest = Math.min(
          ...entry.cuts.map(c => c.start),
          ...entry.fades.map(f => f.start),
          Infinity,
        )
        delta = earliest === Infinity ? 0 : atTime - earliest
      } else {
        delta = atTime - entry.data.start
      }
    }

    let dropped = 0; let clamped = 0

    function applyBounds(rawStart: number, rawEnd: number) {
      const s = Math.max(trimStart, rawStart)
      const e = Math.min(trimEnd, rawEnd)
      const fits = e - s >= 0.01
      if (!fits) dropped++
      else if (s !== rawStart || e !== rawEnd) clamped++
      return fits ? { start: s, end: e } : null
    }

    if (entry.kind === 'all') {
      const newCuts = entry.cuts.flatMap(c => {
        const b = applyBounds(c.start + delta, c.end + delta)
        return b ? [{ ...c, id: makeLocalId(), ...b }] : []
      })
      const newFades = entry.fades.flatMap(f => {
        const b = applyBounds(f.start + delta, f.end + delta)
        return b ? [{ ...f, id: makeLocalId(), ...b }] : []
      })
      const ac = [...p.cuts, ...newCuts]; const af = [...p.fades, ...newFades]
      setParams(prev => ({ ...prev, cuts: ac, fades: af }))
      syncCutRegions(ac); syncFadeRegions(af)
      setAllSelected(true); setSelectedRegionId(null)
    } else if (entry.kind === 'cut') {
      const b = applyBounds(entry.data.start + delta, entry.data.end + delta)
      if (b) {
        const id = makeLocalId()
        const nc: Cut = { ...entry.data, id, ...b }
        setParams(prev => ({ ...prev, cuts: [...prev.cuts, nc] }))
        syncCutRegions([...p.cuts, nc])
        setSelectedRegionId(id); setAllSelected(false)
      }
    } else {
      const b = applyBounds(entry.data.start + delta, entry.data.end + delta)
      if (b) {
        const id = makeLocalId()
        const nf: FadeEdit = { ...entry.data, id, ...b }
        setParams(prev => ({ ...prev, fades: [...prev.fades, nf] }))
        syncFadeRegions([...p.fades, nf])
        setSelectedRegionId(`fade-${id}`); setAllSelected(false)
      }
    }

    if (dropped > 0 || clamped > 0) {
      const parts = []
      if (dropped > 0) parts.push(`${dropped} ${dropped === 1 ? 'edit' : 'edits'} outside trim and removed`)
      if (clamped > 0) parts.push(`${clamped} clipped to fit`)
      showPasteWarning(parts.join(', ') + '.')
    }
  }

  function removeSelected() {
    const id = selectedRegionIdRef.current
    if (!id || id === 'trim') return
    if (id.startsWith('fade-')) removeFade(id.slice(5))
    else removeCut(id)
    setSelectedRegionId(null)
  }

  // (fade timing and cut timing are GUI-only via waveform drag)

  function handleSliderReset(key: keyof EditParams, defaultVal: number) {
    pushHistory(paramsRef.current)
    setParams(prev => { const next = { ...prev, [key]: defaultVal }; scheduleSave(next); return next })
  }

  function handleSliderStart() {
    pendingSnapshotRef.current = paramsRef.current
  }

  function handleSliderChange(key: keyof EditParams, value: number) {
    setParams(prev => {
      const next = { ...prev, [key]: value }
      scheduleSave(next)
      return next
    })
  }

  function handleSliderCommit() {
    if (pendingSnapshotRef.current) {
      pushHistory(pendingSnapshotRef.current)
      pendingSnapshotRef.current = null
    }
  }

  const wsPreviewRef = useRef(false)

  function scheduleGainEvents(
    gain: GainNode,
    ctx: AudioContext,
    startBufOff: number,
    totalBufDur: number,
    segs: [number, number][],
    cutsForRange: Cut[],
    p: EditParams
  ) {
    const speed = p.speed
    const now = ctx.currentTime
    const realOf = (b: number) => now + (b - startBufOff) / speed

    // Compute composite initGain at startBufOff
    let initGain = p.volume

    // Arbitrary fade contributions to initGain
    for (const fade of p.fades) {
      const bs = _origToBufOffset(fade.start, segs)
      const be = _origToBufOffset(fade.end, segs)
      const dur = be - bs
      if (dur <= 0) continue
      if (fade.type === 'in') {
        if (startBufOff < bs) {
          // before fade-in: full volume (no attenuation from this fade)
        } else if (startBufOff < be) {
          initGain = Math.min(initGain, p.volume * (startBufOff - bs) / dur)
        }
      } else {
        if (startBufOff >= be) {
          // fade-out fully passed — gain restored to full
        } else if (startBufOff >= bs) {
          initGain = Math.min(initGain, p.volume * (be - startBufOff) / dur)
        }
      }
    }

    // Cut fade contributions to initGain
    let bufAccum = 0
    for (let i = 0; i < segs.length - 1; i++) {
      bufAccum += segs[i][1] - segs[i][0]
      const B = bufAccum
      const cut = cutsForRange.find(c => Math.abs(c.start - segs[i][1]) < 0.05)
      if (!cut) continue
      if (cut.fade_out > 0 && startBufOff >= B - cut.fade_out && startBufOff < B) {
        initGain = Math.min(initGain, p.volume * (B - startBufOff) / cut.fade_out)
      }
      if (cut.fade_in > 0 && startBufOff >= B && startBufOff < B + cut.fade_in) {
        initGain = Math.min(initGain, p.volume * (startBufOff - B) / cut.fade_in)
      }
    }
    gain.gain.setValueAtTime(initGain, now)

    // Schedule future arbitrary fade events
    for (const fade of p.fades) {
      const bs = _origToBufOffset(fade.start, segs)
      const be = _origToBufOffset(fade.end, segs)
      if (be <= startBufOff) continue
      if (fade.type === 'in') {
        if (bs > startBufOff) {
          // fade-in starts in the future: jump to 0 at bs, ramp to volume at be
          gain.gain.setValueAtTime(p.volume, realOf(bs) - 1e-4)
          gain.gain.setValueAtTime(0, realOf(bs))
          gain.gain.linearRampToValueAtTime(p.volume, realOf(be))
        } else if (startBufOff < be) {
          // started inside fade-in: ramp to volume at be
          gain.gain.linearRampToValueAtTime(p.volume, realOf(be))
        }
      } else {
        if (bs > startBufOff) {
          // fade-out starts in the future
          gain.gain.setValueAtTime(p.volume, realOf(bs))
          gain.gain.linearRampToValueAtTime(0, realOf(be))
          gain.gain.setValueAtTime(p.volume, realOf(be) + 1e-4)
        } else if (startBufOff < be) {
          // started inside fade-out
          gain.gain.linearRampToValueAtTime(0, realOf(be))
          gain.gain.setValueAtTime(p.volume, realOf(be) + 1e-4)
        }
      }
    }

    // Cut fades (future boundaries only)
    bufAccum = 0
    for (let i = 0; i < segs.length - 1; i++) {
      bufAccum += segs[i][1] - segs[i][0]
      const B = bufAccum
      const cut = cutsForRange.find(c => Math.abs(c.start - segs[i][1]) < 0.05)
      if (!cut) continue
      const fo = cut.fade_out
      const fi = cut.fade_in
      if (fo > 0) {
        const foStart = B - fo
        if (foStart > startBufOff) {
          gain.gain.setValueAtTime(p.volume, realOf(foStart))
          gain.gain.linearRampToValueAtTime(0, realOf(B))
        } else if (startBufOff < B) {
          gain.gain.linearRampToValueAtTime(0, realOf(B))
        }
      }
      if (fi > 0) {
        if (B > startBufOff) {
          if (fo === 0) gain.gain.setValueAtTime(0, realOf(B))
          gain.gain.linearRampToValueAtTime(p.volume, realOf(B + fi))
        } else if (startBufOff < B + fi) {
          gain.gain.linearRampToValueAtTime(p.volume, realOf(B + fi))
        }
      } else if (fo > 0 && B > startBufOff) {
        gain.gain.setValueAtTime(p.volume, realOf(B) + 1e-4)
      }
    }
  }

  function stopPreview() {
    // A preview still starting (awaiting its context) sees this and gives up.
    previewGenRef.current++
    const wasWebAudio = previewSrcRef.current !== null
    if (previewRafRef.current) { cancelAnimationFrame(previewRafRef.current); previewRafRef.current = null }
    if (previewSrcRef.current) { previewSrcRef.current.onended = null; try { previewSrcRef.current.stop() } catch {} }
    previewCtxRef.current?.close()
    previewSrcRef.current = null
    previewCtxRef.current = null
    previewBufferRef.current = null
    previewSegmentsRef.current = []
    if (!wasWebAudio && wsPreviewRef.current) wsRef.current?.pause()
    wsPreviewRef.current = false
    setPreviewing(false)
  }

  async function handlePreview() {
    if (previewing) { stopPreview(); return }
    // Whatever an earlier start left behind stops first: one preview at a time.
    stopPreview()
    const run = previewGenRef.current
    wsRef.current?.pause()
    wsOrigRef.current?.pause()
    pausePlayer()

    const p = paramsRef.current
    const cursorTime = wsRef.current?.getCurrentTime() ?? p.trim_start
    const trimEnd = p.trim_end ?? duration
    // start from cursor if it falls inside the trim window, otherwise start from trim_start
    const startOrig = (cursorTime >= p.trim_start && cursorTime < trimEnd) ? cursorTime : p.trim_start

    const hasCuts = p.cuts.length > 0
    const needsWebAudio = hasCuts || p.speed !== 1.0 || p.fades.length > 0 || p.volume !== 1.0

    if (!needsWebAudio) {
      wsRef.current?.setVolume(1)
      wsRef.current?.play(startOrig, p.trim_end ?? undefined)
      wsPreviewRef.current = true
      setPreviewing(true)
      return
    }

    const raw = fullQualityBufferRef.current ?? wsRef.current?.getDecodedData()
    if (!raw) return
    const ctx = new AudioContext({ sampleRate: raw.sampleRate })
    if (ctx.state === 'suspended') await ctx.resume()
    if (run !== previewGenRef.current) { ctx.close(); return }

    const sr = raw.sampleRate
    const startFrame = Math.floor(p.trim_start * sr)
    const endFrame = p.trim_end !== null ? Math.floor(p.trim_end * sr) : raw.length

    const cutsInRange = [...p.cuts]
      .filter(c => c.end > p.trim_start && c.start < trimEnd)
      .sort((a, b) => a.start - b.start)
    const segments: [number, number][] = []
    let pos = startFrame
    for (const cut of cutsInRange) {
      const cs = Math.max(startFrame, Math.floor(cut.start * sr))
      const ce = Math.min(endFrame, Math.floor(cut.end * sr))
      if (cs > pos) segments.push([pos, cs])
      if (ce > pos) pos = ce
    }
    if (pos < endFrame) segments.push([pos, endFrame])

    const totalFrames = segments.reduce((sum, [s, e]) => sum + Math.max(0, e - s), 0)
    if (totalFrames <= 0) return

    const trimmed = ctx.createBuffer(raw.numberOfChannels, Math.max(1, totalFrames), sr)
    let offset = 0
    for (const [s, e] of segments) {
      const len = Math.max(0, e - s)
      for (let ch = 0; ch < raw.numberOfChannels; ch++) {
        trimmed.getChannelData(ch).set(raw.getChannelData(ch).subarray(s, s + len), offset)
      }
      offset += len
    }

    const segsSec: [number, number][] = segments.map(([s, e]) => [s / sr, e / sr])
    previewBufferRef.current = trimmed
    previewSegmentsRef.current = segsSec

    // Compute buffer offset for startOrig so we begin from cursor position
    const startBufOff = _origToBufOffset(startOrig, segsSec)
    const remainingBufDur = trimmed.duration - startBufOff

    const source = ctx.createBufferSource()
    source.buffer = trimmed
    source.playbackRate.value = p.speed

    const gain = ctx.createGain()
    scheduleGainEvents(gain, ctx, startBufOff, trimmed.duration, segsSec, cutsInRange, p)

    source.connect(gain)
    gain.connect(ctx.destination)
    source.start(0, startBufOff)
    previewSrcRef.current = source
    previewCtxRef.current = ctx
    previewCtxStartTimeRef.current = ctx.currentTime
    // trimDur is in buffer-seconds; rAF uses buffer elapsed = real elapsed * speed
    previewTrimDurRef.current = remainingBufDur
    previewTrimStartRef.current = startOrig
    setPreviewing(true)
    wsRef.current?.setTime(startOrig)
    function tickCursor() {
      if (!previewCtxRef.current || !previewSrcRef.current) return
      const realElapsed = previewCtxRef.current.currentTime - previewCtxStartTimeRef.current
      const bufElapsed = realElapsed * paramsRef.current.speed
      const t = _bufTimeToOrig(startBufOff + Math.min(bufElapsed, previewTrimDurRef.current), previewSegmentsRef.current)
      wsRef.current?.setTime(t)
      if (currentTimeLabelRef.current) currentTimeLabelRef.current.textContent = fmt(t)
      sessionStorage.setItem(`sb-cursor-${activeSongIdRef.current}`, String(t))
      previewRafRef.current = requestAnimationFrame(tickCursor)
    }
    previewRafRef.current = requestAnimationFrame(tickCursor)
    source.onended = () => {
      if (previewRafRef.current) { cancelAnimationFrame(previewRafRef.current); previewRafRef.current = null }
      previewSrcRef.current = null
      // A preview played to its end lets its context go too: browsers cap live contexts.
      previewCtxRef.current?.close()
      previewCtxRef.current = null
      previewBufferRef.current = null
      previewSegmentsRef.current = []
      setPreviewing(false)
    }
  }

  function seekWebAudioPreview(originalTime: number) {
    const ctx = previewCtxRef.current
    const buffer = previewBufferRef.current
    const segs = previewSegmentsRef.current
    if (!ctx || !buffer || segs.length === 0) return
    const bufOff = _origToBufOffset(originalTime, segs)
    const remaining = buffer.duration - bufOff
    if (remaining <= 0) return
    if (previewRafRef.current) { cancelAnimationFrame(previewRafRef.current); previewRafRef.current = null }
    if (previewSrcRef.current) { previewSrcRef.current.onended = null; try { previewSrcRef.current.stop() } catch {} }
    previewSrcRef.current = null
    const p = paramsRef.current
    const cutsForSeek = p.cuts.filter(c =>
      segs.some((seg, i) => i < segs.length - 1 && Math.abs(c.start - seg[1]) < 0.05)
    )
    const gain = ctx.createGain()
    scheduleGainEvents(gain, ctx, bufOff, buffer.duration, segs, cutsForSeek, p)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = p.speed
    source.connect(gain)
    gain.connect(ctx.destination)
    source.start(0, bufOff)
    previewSrcRef.current = source
    previewCtxStartTimeRef.current = ctx.currentTime
    previewTrimDurRef.current = remaining
    wsRef.current?.setTime(originalTime)
    const seekBufOff = bufOff
    function tickSeekCursor() {
      if (!previewCtxRef.current || !previewSrcRef.current) return
      const realElapsed = previewCtxRef.current.currentTime - previewCtxStartTimeRef.current
      const bufElapsed = realElapsed * paramsRef.current.speed
      const t = _bufTimeToOrig(seekBufOff + Math.min(bufElapsed, remaining), previewSegmentsRef.current)
      wsRef.current?.setTime(t)
      if (currentTimeLabelRef.current) currentTimeLabelRef.current.textContent = fmt(t)
      sessionStorage.setItem(`sb-cursor-${activeSongIdRef.current}`, String(t))
      previewRafRef.current = requestAnimationFrame(tickSeekCursor)
    }
    previewRafRef.current = requestAnimationFrame(tickSeekCursor)
    source.onended = () => {
      if (previewRafRef.current) { cancelAnimationFrame(previewRafRef.current); previewRafRef.current = null }
      previewSrcRef.current = null
      previewCtxRef.current?.close()
      previewCtxRef.current = null
      previewBufferRef.current = null
      previewSegmentsRef.current = []
      setPreviewing(false)
    }
  }

  function toggleWaveform() {
    if (!wsRef.current) return
    stopPreview()
    if (wfPlaying) wsRef.current.pause()
    else { pausePlayer(); wsOrigRef.current?.pause(); wsRef.current.play(params.trim_start, params.trim_end ?? undefined) }
  }

  async function handleSaveDraft() {
    setDraftSaveStatus('saving')
    try {
      if (!await storeDraft(paramsRef.current)) { setDraftSaveStatus('idle'); return }
      setDraftSaveStatus('saved')
      setTimeout(() => setDraftSaveStatus('idle'), 2000)
      fetchSongEligibility(activeSongIdRef.current).then(e => setEligibility(e ?? null)).catch(() => {})
    } catch (err) {
      setDraftSaveStatus('idle')
      showToast('draft save failed, try again', true)
      throw err
    }
  }

  async function handleUpload(file: File) {
    setUploading(true)
    setUploadError(null)
    try {
      const staged = await stageArtwork(file)
      if (!staged) throw new Error('not signed in')
      setArtwork({ source: 'staged', value: staged.id })
      setProps(p => ({ ...p, artworkUrl100: initialPropsRef.current.artworkUrl100 }))
    } catch (err) {
      const status = (err as { status?: number }).status
      setUploadError(status === 413 ? 'image is over 10 MB'
        : status === 409 ? 'too many unsaved uploads; save or discard a draft first'
        : status === 400 || status === 422 ? 'not a usable image'
        : 'upload failed')
    } finally {
      setUploading(false)
    }
  }

  async function handleDiscard() {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    try {
      await deleteEditDraft(activeSongIdRef.current)
      draftHasContentRef.current = false
    } catch {
      showToast('could not discard draft, try again', true)
      return
    }
    historyRef.current = []
    redoStackRef.current = []
    setCanUndo(false)
    setCanRedo(false)
    applyParams(DEFAULT_PARAMS)
  }

  function resetToSong(id: string, newRootId: string | null) {
    activeSongIdRef.current = id
    setActiveSongId(id)
    setActiveRootSongId(newRootId)
    setRestoreConfirm(null)
    setParams(DEFAULT_PARAMS)
    historyRef.current = []
    redoStackRef.current = []
    setCanUndo(false)
    setCanRedo(false)
    savingRef.current = false
    setJobStatus('idle')
    setWsReady(false)
    setOrigReady(false)
    regionsRef.current?.getRegions().forEach(r => r.remove())
    const sourceId = newRootId ?? id
    wsRef.current?.load(`${DOWNLOAD_URL}/${sourceId}`).catch((err: Error) => {
      if (err?.name !== 'AbortError') console.error('WaveSurfer reload:', err)
    })
    wsOrigRef.current?.load(`${DOWNLOAD_URL}/${sourceId}`).catch((err: Error) => {
      if (err?.name !== 'AbortError') console.error('WaveSurfer orig reload:', err)
    })
  }

  async function handleRestoreOriginal() {
    stopPreview()
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    const restoredId = rootSongId ?? songId
    setRestoring(true)
    await restoreSong(activeSongId, restoredId)
    await deleteEditDraft(restoredId)
    uncacheSong(activeSongId).catch(() => {})
    removeServerOfflineSong(activeSongId).catch(() => {})
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.library }),
      queryClient.invalidateQueries({ queryKey: queryKeys.librarySongs }),
      queryClient.invalidateQueries({ queryKey: queryKeys.drafts }),
    ])
    setRestoring(false)
    router.replace(editSongRoute(restoredId))
  }

  async function handleRevertLastSave() {
    if (!parentSongId) return
    stopPreview()
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    setRestoring(true)
    await restoreSong(activeSongId, parentSongId)
    uncacheSong(activeSongId).catch(() => {})
    removeServerOfflineSong(activeSongId).catch(() => {})
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.library }),
      queryClient.invalidateQueries({ queryKey: queryKeys.librarySongs }),
      queryClient.invalidateQueries({ queryKey: queryKeys.drafts }),
    ])
    setRestoring(false)
    router.replace(editSongRoute(parentSongId))
  }


  async function handleSave() {
    wsRef.current?.pause()
    wsOrigRef.current?.pause()
    stopPreview()
    setJobStatus('submitting')
    savingRef.current = true
    const saveFailed = () => {
      savingRef.current = false
      setJobStatus('idle')
      scheduleSave(paramsRef.current)
    }
    // A pending autosave would land after the save has used the draft.
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    const paramsToSend = editContent(paramsRef.current)
    let job
    try {
      job = await createEditJob(songId, paramsToSend, overwrite, isAdmin && publishAsOriginal)
    } catch (err: unknown) {
      saveFailed()
      showToast((err as { status?: number })?.status === 0 ? 'server unavailable' : 'save failed', true)
      return
    }
    if (!job) { saveFailed(); showToast('failed to start save', true); return }
    setJobStatus('polling')
    if (pollIntervalRef.current) pollIntervalRef.current()
    let attempts = 0
    pollIntervalRef.current = startPoller({ intervalMs: 1500, canRun: pageActive, run: async () => {
      attempts++
      const result = await pollEditJob(job.job_id)
      if (!result || attempts > 60) {
        pollIntervalRef.current?.()
        pollIntervalRef.current = null
        saveFailed()
        showToast('save timed out', true, result?.error ?? undefined)
        return
      }
      if (result.status === 'done') {
        pollIntervalRef.current?.()
        pollIntervalRef.current = null
        setJobStatus('done')
        if (isLossless && result.lossless === false) {
          showToast('edit was re-encoded — trim-only edits are lossless')
        }
        if (overwrite) {
          await deleteEditDraft(activeSongIdRef.current)
          uncacheSong(activeSongIdRef.current).then(() => cacheSong(activeSongIdRef.current))
        }
        const landId = (!overwrite && result.result_song_id) ? result.result_song_id : activeSongIdRef.current
        if (result.artwork_failed) {
          showToast('saved, but the new artwork could not be stored', true)
        } else if (overwrite && (paramsToSend.artwork || paramsToSend.properties_overrides?.artworkUrl100 !== initialPropsRef.current.artworkUrl100)) {
          // The same song with new art: the player bar needs its new version.
          const fresh = await fetchSongById(landId).catch(() => undefined)
          if (fresh) window.dispatchEvent(new CustomEvent(EVENTS.artworkChanged, { detail: { songId: landId, version: fresh.artwork_updated_at ?? null } }))
        }
        if (!overwrite && result.result_song_id) {
          await saveEditDraft(result.result_song_id, stripClientIds(paramsRef.current))
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.library }),
          queryClient.invalidateQueries({ queryKey: queryKeys.librarySongs }),
          queryClient.invalidateQueries({ queryKey: queryKeys.drafts }),
        ])
        router.push(`${routes.library}?song=${landId}`)
      }
      if (result.status === 'failed') {
        pollIntervalRef.current?.()
        pollIntervalRef.current = null
        saveFailed()
        showToast('save failed', true, result.error ?? undefined)
      }
    } })
  }

  async function handleClose() {
    wsRef.current?.pause()
    wsOrigRef.current?.pause()
    stopPreview()
    pausePlayer()
    if (jobStatus === 'done') {
      router.push(`${routes.library}?song=${activeSongId}`)
      return
    }
    const hasOverrides = Boolean(propsOverridesIfChanged() || artworkRef.current)
    if ((paramsChanged(params) || hasOverrides) && !localStorage.getItem(DRAFT_SKIP_KEY)) {
      setCloseConfirm(true)
      try {
        await handleSaveDraft()
        setCloseConfirm(false)
        router.back()
      } catch {
        setCloseConfirm(false)
        setDraftSaveFailed(true)
      }
    } else {
      router.back()
    }
  }

  function fmt(s: number) {
    const m = Math.floor(s / 60)
    return `${m}:${Math.floor(s % 60).toString().padStart(2, '0')}`
  }

  function handleOrigTimelineMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!wsOrigRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    const seek = (clientX: number) => wsOrigRef.current?.seekTo(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)))
    seek(e.clientX)
    const onMove = (me: MouseEvent) => seek(me.clientX)
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function handleOrigTimelineTouchStart(e: React.TouchEvent<HTMLCanvasElement>) {
    if (!wsOrigRef.current) return
    const rect = e.currentTarget.getBoundingClientRect()
    const seek = (clientX: number) => wsOrigRef.current?.seekTo(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)))
    seek(e.touches[0].clientX)
    const onMove = (te: TouchEvent) => seek(te.touches[0].clientX)
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd) }
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
  }

  function handleTimelineMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!wsRef.current || !duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const seek = (clientX: number) => {
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const t = pct * duration
      if (previewCtxRef.current) { seekWebAudioPreview(t); return }
      wsRef.current?.seekTo(pct)
      if (playheadRef.current) playheadRef.current.style.left = `${pct * 100}%`
    }
    seek(e.clientX)
    const onMove = (me: MouseEvent) => seek(me.clientX)
    const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  function handleTimelineTouchStart(e: React.TouchEvent<HTMLCanvasElement>) {
    if (!wsRef.current || !duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const seek = (clientX: number) => {
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const t = pct * duration
      if (previewCtxRef.current) { seekWebAudioPreview(t); return }
      wsRef.current?.seekTo(pct)
      if (playheadRef.current) playheadRef.current.style.left = `${pct * 100}%`
    }
    seek(e.touches[0].clientX)
    const onMove = (te: TouchEvent) => seek(te.touches[0].clientX)
    const onEnd = () => { window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd) }
    window.addEventListener('touchmove', onMove, { passive: true })
    window.addEventListener('touchend', onEnd)
  }

  function handleWaveformClick(e: React.MouseEvent<HTMLDivElement>) {
    setSelectedRegionId(null)
    setAllSelected(false)
    setRegionContextMenu(null)
    if (!wsReady || !duration || !waveRef.current) return
    const rect = waveRef.current.getBoundingClientRect()
    const progress = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const clickedTime = progress * duration
    if (previewCtxRef.current) {
      seekWebAudioPreview(clickedTime)
      return
    }
    wsRef.current?.seekTo(progress)
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    const target = e.target as HTMLElement
    const inInput = ['INPUT', 'TEXTAREA'].includes(target.tagName)

    if (e.key === 'Escape') {
      e.preventDefault()
      if (allSelectedRef.current) { setAllSelected(false); return }
      if (selectedRegionIdRef.current) { setSelectedRegionId(null); setRegionContextMenu(null); return }
      handleClose()
      return
    }
    if (!inInput && (e.key === 'Delete' || e.key === 'Backspace') && selectedRegionIdRef.current) {
      e.preventDefault()
      removeSelected()
      return
    }

    if (e.key === ' ' && !inInput) {
      e.preventDefault()
      e.stopPropagation()
      if (activeWaveformRef.current === 'orig') {
        if (origPlaying) wsOrigRef.current?.pause()
        else { pausePlayer(); wsRef.current?.pause(); stopPreview(); wsOrigRef.current?.play() }
      } else {
        wsOrigRef.current?.pause()
        handlePreview()
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
      e.preventDefault()
      undo()
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
      e.preventDefault()
      redo()
    }
    // copy / cut / paste / select-all for regions
    if (!inInput && (e.metaKey || e.ctrlKey) && e.key === 'a') {
      e.preventDefault()
      const p = paramsRef.current
      if (p.cuts.length === 0 && p.fades.length === 0) return
      setAllSelected(true)
      setSelectedRegionId(null)
      return
    }
    if (!inInput && (e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'x')) {
      e.preventDefault()
      if (allSelectedRef.current) {
        const p = paramsRef.current
        clipboardRef.current = { kind: 'all', cuts: p.cuts.map(c => ({ ...c })), fades: p.fades.map(f => ({ ...f })) }
        if (e.key === 'x') {
          pushHistory(p)
          setParams(prev => ({ ...prev, cuts: [], fades: [] }))
          syncCutRegions([])
          syncFadeRegions([])
          setAllSelected(false)
        }
        return
      }
      const id = selectedRegionIdRef.current
      if (!id || id === 'trim') return
      if (id.startsWith('fade-')) {
        const fade = paramsRef.current.fades.find(f => f.id === id.slice(5))
        if (fade) clipboardRef.current = { kind: 'fade', data: { ...fade } }
      } else {
        const cut = paramsRef.current.cuts.find(c => c.id === id)
        if (cut) clipboardRef.current = { kind: 'cut', data: { ...cut } }
      }
      if (e.key === 'x') removeSelected()
      return
    }
    if (!inInput && (e.metaKey || e.ctrlKey) && e.key === 'v') {
      if (!clipboardRef.current) return
      e.preventDefault()
      executePaste()
      return
    }
    if (!inInput && (e.key === 'j' || e.key === 'k')) {
      e.preventDefault()
      switchToWaveform(e.key === 'k' ? 'orig' : 'edit')
    }
    if (!inInput && (e.key === 'h' || e.key === 'l')) {
      e.preventDefault()
      const SEEK_SEC = 5
      const delta = e.key === 'h' ? -SEEK_SEC : SEEK_SEC
      if (activeWaveformRef.current === 'orig') {
        const ws = wsOrigRef.current
        if (!ws || !origReady) return
        const t = Math.max(0, Math.min(ws.getDuration(), (ws.getCurrentTime() ?? 0) + delta))
        ws.setTime(t)
      } else {
        if (!wsReady || !duration) return
        if (previewing && previewCtxRef.current) {
          const p = paramsRef.current
          const pEnd = p.trim_end ?? duration
          const currentT = wsRef.current?.getCurrentTime() ?? p.trim_start
          const t = Math.max(p.trim_start, Math.min(pEnd, currentT + delta))
          seekWebAudioPreview(t)
        } else {
          const t = Math.max(0, Math.min(duration, (wsRef.current?.getCurrentTime() ?? 0) + delta))
          wsRef.current?.setTime(t)
        }
      }
    }
  }

  // Refresh the fade-handle drag handler every render so the closure is always fresh
  fadeHandleDragRef.current = (e: PointerEvent) => {
    const container = waveRef.current
    if (!container || !wsReadyRef.current) return
    const dur = wsRef.current?.getDuration() ?? 0
    if (!dur) return
    const rect = container.getBoundingClientRect()
    const clickTime = ((e.clientX - rect.left) / rect.width) * dur
    const HIT_SEC = ((e.pointerType === 'touch' ? 32 : 12) / rect.width) * dur
    for (const cut of paramsRef.current.cuts) {
      if (!cut.id) continue
      const fadeOut = cut.fade_out ?? 0
      const fadeIn = cut.fade_in ?? 0
      const foTime = cut.start - fadeOut  // where left triangle is
      const fiTime = cut.end + fadeIn     // where right triangle is
      // Left triangle (fade-out): entire fade zone + small buffer past triangle
      if (clickTime >= foTime - HIT_SEC && clickTime <= cut.start) {
        e.stopPropagation()
        pushHistory(paramsRef.current)
        const cutStart = cut.start
        const cutId = cut.id
        const onMove = (me: PointerEvent) => {
          const t = Math.max(0, Math.min(1, (me.clientX - rect.left) / rect.width)) * dur
          updateCutFade(cutId, 'fade_out', Math.max(0, cutStart - t))
        }
        const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp) }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        return
      }
      // Right triangle (fade-in): entire fade zone + small buffer past triangle
      if (clickTime >= cut.end && clickTime <= fiTime + HIT_SEC) {
        e.stopPropagation()
        pushHistory(paramsRef.current)
        const cutEnd = cut.end
        const cutId = cut.id
        const onMove = (me: PointerEvent) => {
          const t = Math.max(0, Math.min(1, (me.clientX - rect.left) / rect.width)) * dur
          updateCutFade(cutId, 'fade_in', Math.max(0, t - cutEnd))
        }
        const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp) }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        return
      }
    }
  }

  fadeHandleHoverRef.current = (e: MouseEvent) => {
    const container = waveRef.current
    if (!container || !wsReadyRef.current) return
    const dur = wsRef.current?.getDuration() ?? 0
    if (!dur) return
    const rect = container.getBoundingClientRect()
    const hoverTime = ((e.clientX - rect.left) / rect.width) * dur
    const HIT_SEC = (12 / rect.width) * dur
    let newHov: { cutId: string; side: 'left' | 'right' } | null = null
    for (const cut of paramsRef.current.cuts) {
      if (!cut.id) continue
      const foTime = cut.start - (cut.fade_out ?? 0)
      const fiTime = cut.end + (cut.fade_in ?? 0)
      if (hoverTime >= foTime - HIT_SEC && hoverTime <= cut.start) {
        newHov = { cutId: cut.id, side: 'left' }
        break
      }
      if (hoverTime >= cut.end && hoverTime <= fiTime + HIT_SEC) {
        newHov = { cutId: cut.id, side: 'right' }
        break
      }
    }
    const prev = hoveredFadeRef.current
    const changed = prev?.cutId !== newHov?.cutId || prev?.side !== newHov?.side
    hoveredFadeRef.current = newHov
    const trimEl = regionElemsRef.current.get('trim') as HTMLElement | undefined
    container.style.cursor = newHov ? 'ew-resize' : ''
    if (trimEl) trimEl.style.cursor = newHov ? 'ew-resize' : ''
    if (changed) {
      if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current)
      waveRafRef.current = requestAnimationFrame(() => {
        if (peaksRef.current && waveCtxRef.current) renderWave(peaksRef.current, waveCtxRef.current)
      })
    }
  }

  const trimEnd = params.trim_end ?? duration
  const resultDuration = trimEnd - params.trim_start
  const savedArt = songArtworkUrl(songId, artworkCached, initialProperties.artworkUrl100, 600, artworkUpdatedAt)
  const typedArt = props.artworkUrl100 !== initialProperties.artworkUrl100 && isSavableArtUrl(props.artworkUrl100 ?? '') ? artworkUrl(props.artworkUrl100, 600) : null
  const newArt = artwork?.source === 'staged' ? stagedArtworkUrl(artwork.value)
    : artwork?.source === 'url' ? artworkUrl(artwork.value, 600)
    : artwork?.source === 'song' ? songArtworkUrl(artwork.value, true, undefined, 600, pickedVersions[artwork.value])
    : typedArt
  const shownArt = newArt ?? savedArt
  const changed = changedFields(props, artwork, initialProperties)
  // What the badge counts as missing, marked on the field itself: a phone has no hover title.
  const missing = missingEditorFields(eligibility?.missing_fields ?? [])
  const dot = (field: EditorField) => <>
    {changed.has(field) && <i aria-hidden data-testid={`changed-${field}`} className="inline-block w-1.5 h-1.5 rounded-full bg-sky-500" />}
    {missing.has(field) && <i role="img" aria-label="needed to publish" title="needed to publish" data-testid={`missing-${field}`} className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500" />}
  </>
  const labelClass = 'flex items-center gap-1.5 text-xs text-gray-400'
  const inputClass = (field?: EditorField) => `w-full min-w-0 rounded-lg bg-gray-100 dark:bg-gray-900 border focus:border-sky-500 px-3 py-1.5 text-base md:text-sm outline-none transition-colors ${field && changed.has(field) ? 'border-sky-500/30' : 'border-transparent'}`
  const saving = jobStatus === 'submitting' || jobStatus === 'polling' || jobStatus === 'done'
  // The properties tab is held to a readable width, its save controls with it,
  // and starts at the left like the header, the tabs and the audio tab.
  const columnClass = tab === 'properties' ? 'w-full max-w-[1012px]' : 'w-full'
  const numberPair = (field: EditorField, name: string, number: 'trackNumber' | 'discNumber', count: 'trackCount' | 'discCount') => (
    <div className="flex flex-col gap-1 min-w-0">
      <span className={labelClass}>{name} # / of {dot(field)}</span>
      <div className="flex gap-1">
        {([[number, `${name} number`], [count, `${name} count`]] as const).map(([key, aria]) => (
          <input key={key} type="number" aria-label={aria} value={props[key] ?? ''}
            onChange={e => setProps(p => ({ ...p, [key]: parseInt(e.target.value) || 0 }))}
            className={inputClass(field)} />
        ))}
      </div>
    </div>
  )

  const btnPrimary = 'px-3 py-1 rounded-full text-sm font-medium transition-colors disabled:opacity-40 bg-sky-500 hover:bg-sky-400 text-white'
  const btnGhost = 'text-gray-400 hover:text-sky-500 transition-colors disabled:opacity-30'
  const Kbd = ({ children }: { children: React.ReactNode }) => (
    <kbd className="inline-flex items-center justify-center px-1.5 py-px text-[10px] font-mono bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded text-gray-500 dark:text-gray-400 leading-none">
      {children}
    </kbd>
  )

  return (
    <div
      ref={modalRef}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      data-testid="editor-modal"
      className="fixed inset-0 z-[60] bg-white dark:bg-gray-950 flex flex-col overflow-y-auto outline-none"
      onClick={() => setRegionContextMenu(null)}
    >
        {/* header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-100 dark:border-gray-800 shrink-0">
          {shownArt && (
            <ArtImage src={shownArt} alt="" width={36} height={36} className="rounded shrink-0 object-cover w-9 h-9" unoptimized fallback={null} />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-medium truncate text-base">{props.trackName}</p>
            <p className="text-sm text-sky-500 truncate">{props.artistName}</p>
            {draftUpdatedAt && (() => {
              const exp = new Date(draftUpdatedAt)
              exp.setDate(exp.getDate() + DRAFT_EXPIRY_DAYS)
              const daysLeft = Math.ceil((exp.getTime() - Date.now()) / 86400000)
              const urgent = daysLeft <= 7
              return (
                <p className={`text-xs mt-0.5 ${urgent ? 'text-orange-400' : 'text-gray-400'}`}>
                  draft expires {exp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ({daysLeft > 0 ? `${daysLeft}d left` : 'today'})
                </p>
              )
            })()}
          </div>
          <button onClick={handleClose} data-testid="editor-close" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 shrink-0 p-2 -m-1 ml-1 transition-colors touch-manipulation">
            <FaTimes size={13} />
          </button>
        </div>

        {/* close guard */}
        {closeConfirm && (
          <div data-testid="editor-close-guard" className="flex items-center justify-between gap-3 px-4 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 shrink-0">
            <p className="text-sm text-amber-700 dark:text-amber-400">Draft auto-saved — closing…</p>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={() => {
                  localStorage.setItem(DRAFT_SKIP_KEY, '1')
                  setCloseConfirm(false)
                  router.back()
                }}
                className="text-xs text-gray-400 hover:text-gray-300 transition-colors"
              >
                don&apos;t show again
              </button>
            </div>
          </div>
        )}
        {draftSaveFailed && (
          <div data-testid="draft-save-failed" className="flex items-center justify-between gap-3 px-4 py-2.5 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900 shrink-0">
            <p className="text-sm text-red-700 dark:text-red-400">draft couldn&apos;t be saved</p>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={() => { setDraftSaveFailed(false); handleClose() }}
                className="text-xs text-gray-400 hover:text-gray-300 transition-colors"
              >
                retry
              </button>
              <button
                onClick={() => { setDraftSaveFailed(false); router.back() }}
                className="text-xs text-red-400 hover:text-red-300 transition-colors"
              >
                exit without saving
              </button>
            </div>
          </div>
        )}

        {/* tabs */}
        <div className="flex border-b border-gray-100 dark:border-gray-800 shrink-0">
          {(['audio', 'properties'] as Tab[]).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-5 py-2.5 text-sm font-medium capitalize transition-colors flex items-center gap-2 ${tab === t ? 'border-b-2 border-sky-500 text-sky-500' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
            >
              {t}
              {t === 'properties' && eligibility !== null && (
                <span
                    title={eligibility.eligible ? 'publish eligible' : `missing: ${eligibility.missing_fields.join(', ')}`}
                    className={`text-[10px] font-medium normal-case px-1.5 py-0.5 rounded-full border ${eligibility.eligible ? 'text-emerald-400 border-emerald-500/40' : 'text-amber-500 border-amber-600/40'}`}
                >
                  {eligibility.eligible ? 'eligible' : `missing ${eligibility.missing_fields.length}`}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* audio tab */}
        <div className={`p-4 flex flex-col gap-4 ${tab !== 'audio' ? 'hidden' : ''}`}>

            {/* original waveform */}
            {origLoadError && <QueryError error={origLoadError} retry={onRetryAudio} context="original audio" />}
            <div
              className={`rounded-lg border transition-colors cursor-pointer select-none ${activeWaveform === 'orig' ? 'border-sky-500/40' : activeRootSongId && activeRootSongId !== activeSongId ? 'border-amber-400/30' : 'border-gray-100 dark:border-gray-800'}`}
              onClick={() => switchToWaveform('orig')}
            >
              <div className="flex items-center justify-between gap-2 px-2 pt-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-gray-400">original</span>
                </div>
              </div>
              <div className="relative pb-2">
                <div className="flex items-stretch pl-1 pr-2">
                  <DbfsAxis />
                  <div className="relative flex-1">
                    <canvas
                      ref={origTimelineCanvasRef}
                      className="w-full h-5 block cursor-pointer select-none"
                      onMouseDown={handleOrigTimelineMouseDown}
                      onTouchStart={handleOrigTimelineTouchStart}
                      onPointerMove={e => {
                        const container = e.currentTarget.parentElement
                        if (!container) return
                        const rect = container.getBoundingClientRect()
                        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                        const h = container.querySelector<HTMLElement>('[data-orig-hover]')
                        if (h) { h.style.left = `${pct * 100}%`; h.style.display = 'block' }
                      }}
                      onPointerLeave={e => {
                        const h = e.currentTarget.parentElement?.querySelector<HTMLElement>('[data-orig-hover]')
                        if (h) h.style.display = 'none'
                      }}
                    />
                    <div ref={origWaveRef} className="w-full min-h-[80px]" />
                    <div
                      data-orig-hover=""
                      className="absolute top-0 bottom-0 pointer-events-none"
                      style={{ display: 'none', left: '0%', width: '1px', background: '#94a3b8', opacity: 0.5 }}
                    />
                    {!origReady && !origLoadError && (
                      <div className="absolute inset-0 flex items-end justify-center gap-px pb-0 pointer-events-none overflow-hidden">
                        {WAVEFORM_SKELETON.slice(0, 80).map((h, i) => (
                          <div key={i} className="flex-1 bg-gray-200 dark:bg-gray-800 rounded-sm animate-pulse"
                            style={{ height: `${h * 0.6}%`, animationDelay: `${(i % 8) * 60}ms` }} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 px-2 pb-2 border-t border-gray-100 dark:border-gray-800 pt-1.5">
                <button
                  data-testid="orig-play"
                  onClick={e => { e.stopPropagation(); switchToWaveform('orig'); if (origPlaying) wsOrigRef.current?.pause(); else { pausePlayer(); wsRef.current?.pause(); stopPreview(); wsOrigRef.current?.play() } }}
                  disabled={!origReady}
                  className={`shrink-0 p-2 -m-1 touch-manipulation ${origReady ? 'text-sky-500 hover:text-sky-400' : 'text-gray-300 dark:text-gray-700'}`}
                >
                  {origPlaying ? <FaPause size={12} /> : <FaPlay size={12} />}
                </button>
                <span ref={origCurrentTimeLabelRef} className="text-xs text-gray-400 tabular-nums">0:00</span>
                {origDuration > 0 && <span className="text-xs text-gray-300 dark:text-gray-600 tabular-nums"> / {fmt(origDuration)}</span>}
                <span className="text-xs text-gray-400 flex-1">
                  {activeRootSongId && activeRootSongId !== activeSongId ? ' · prev. edit' : ' · original'}
                </span>
              </div>
            </div>

            {/* edit waveform with fade overlays */}
            {wsLoadError && <QueryError error={wsLoadError} retry={onRetryAudio} context="edited audio" />}
            <div
              className={`rounded-lg border transition-colors select-none ${activeWaveform === 'edit' ? 'border-sky-500/40' : 'border-gray-100 dark:border-gray-800'}`}
              onClick={() => switchToWaveform('edit')}
            >
              <div className="flex items-center gap-2 px-2 pt-2">
                <span data-testid="version-badge" className={`text-xs font-medium ${previewing ? 'text-orange-400' : jobStatus === 'submitting' || jobStatus === 'polling' ? 'text-sky-400' : activeRootSongId ? 'text-amber-400' : 'text-gray-400'}`}>
                  {previewing ? 'preview' : jobStatus === 'submitting' ? 'submitting…' : jobStatus === 'polling' ? 'processing…' : activeRootSongId ? 'edited' : 'edit'}
                </span>
              </div>
              <div className="relative pb-2">
                <div className="flex items-stretch pl-1 pr-2">
                  <DbfsAxis />
                  {/* DAW-style seek strip + waveform share a relative container so the playhead spans both */}
                  <div
                    ref={timelineContainerRef}
                    className="relative flex-1"
                  >
                    {/* Timeline ruler — tap/drag to seek */}
                    <canvas
                      ref={timelineCanvasRef}
                      className="w-full h-5 block cursor-pointer select-none"
                      onMouseDown={handleTimelineMouseDown}
                      onTouchStart={handleTimelineTouchStart}
                      onPointerMove={e => {
                        const el = timelineContainerRef.current
                        const h = hoverPlayheadRef.current
                        if (!el || !h) return
                        const rect = el.getBoundingClientRect()
                        const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                        h.style.left = `${pct * 100}%`
                        h.style.display = 'block'
                      }}
                      onPointerLeave={() => { if (hoverPlayheadRef.current) hoverPlayheadRef.current.style.display = 'none' }}
                    />
                    <div ref={waveRef} data-testid="waveform" onClick={handleWaveformClick} className="w-full rounded overflow-hidden min-h-[80px] cursor-crosshair" />
                    {/* Playhead — spans ruler + waveform, no pointer events so regions still receive clicks */}
                    <div
                      ref={playheadRef}
                      className="absolute top-0 bottom-0 pointer-events-none z-20"
                      style={{ left: '0%', width: '1px', background: '#38bdf8', opacity: 0.85 }}
                    />
                    {/* Ghost playhead — follows mouse hover */}
                    <div
                      ref={hoverPlayheadRef}
                      className="absolute top-0 bottom-0 pointer-events-none z-19"
                      style={{ display: 'none', left: '0%', width: '1px', background: '#94a3b8', opacity: 0.5 }}
                    />
                    {!wsReady && !wsLoadError && (
                      <div className="absolute inset-0 flex items-end justify-center gap-px pb-0 pointer-events-none overflow-hidden">
                        {WAVEFORM_SKELETON.map((h, i) => (
                          <div key={i} className="flex-1 bg-gray-200 dark:bg-gray-800 rounded-sm animate-pulse"
                            style={{ height: `${h}%`, animationDelay: `${(i % 8) * 60}ms` }} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {pasteWarning && (
                <div
                  data-testid="editor-paste-warning"
                  className="mx-2 mt-1 px-3 py-1.5 rounded text-xs bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2 cursor-pointer"
                  onClick={() => setPasteWarning(null)}
                >
                  <span>{pasteWarning}</span>
                  <span className="shrink-0 text-amber-400">✕</span>
                </div>
              )}

              {/* transport row inside edit waveform card */}
              <div className="flex items-center gap-3 px-2 pb-2 border-t border-gray-100 dark:border-gray-800 pt-1.5" onClick={e => e.stopPropagation()}>
                <button data-testid="editor-preview-btn" onClick={() => { switchToWaveform('edit'); handlePreview() }} disabled={!wsReady} title={previewing ? 'stop preview' : 'preview with edits'} className={`shrink-0 p-2 -m-1 touch-manipulation ${wsReady ? 'text-sky-500 hover:text-sky-400' : 'text-gray-300 dark:text-gray-700'}`}>
                  {previewing ? <FaPause size={12} /> : <FaPlay size={12} />}
                </button>

              <span className="text-sm text-gray-400 tabular-nums">
                <span ref={currentTimeLabelRef}>{fmt(params.trim_start)}</span>
                <span className="text-gray-300 dark:text-gray-600"> / {fmt(duration)}</span>
              </span>
              {duration > 0 && (
                <span className="text-sm text-gray-400 dark:text-gray-600 tabular-nums">· {fmt(resultDuration)}</span>
              )}
              <div className="flex-1" />
              <button data-testid="editor-undo-btn" onClick={undo} disabled={!canUndo} title="undo (Ctrl+Z)" className={btnGhost}>
                <FaUndo size={13} />
              </button>
              <button data-testid="editor-redo-btn" onClick={redo} disabled={!canRedo} title="redo (Ctrl+Shift+Z)" className={btnGhost}>
                <FaRedo size={13} />
              </button>
            </div>
            </div>{/* end edit waveform card */}

            {/* sliders/cuts/actions — clicking any of these keeps edit waveform active */}
            <div className="flex flex-col gap-4" onClick={() => switchToWaveform('edit')}>

            {/* volume · speed · normalize · overwrite */}
            <div className="flex items-center gap-4 flex-wrap text-sm">
              <span className="flex items-center gap-1.5">
                <span className={params.volume !== 1 ? 'text-sky-500' : 'text-gray-400'}>Vol</span>
                <ScrubInput
                  value={params.volume <= 0 ? -Infinity : 20 * Math.log10(params.volume)}
                  min={-40} max={6} step={0.3}
                  format={db => isFinite(db) ? `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB` : '-∞ dB'}
                  // value/format/onChange all live in dB display space — parse
                  // must too. The prior `Math.pow(10, .../20)` here was double
                  // converting (parse→multiplier, then onChange→multiplier
                  // again), so e.g. typing +3.0 dB landed at +1.4 dB.
                  parse={s => parseFloat(s.replace(/[^0-9.\-+]/g, ''))}
                  onChange={db => handleSliderChange('volume', Math.pow(10, db / 20))}
                  onStart={handleSliderStart}
                  onCommit={db => { handleSliderCommit(); handleSliderChange('volume', Math.pow(10, db / 20)) }}
                  modified={params.volume !== 1}
                  label="volume"
                />
                {params.volume !== 1 && (
                  <button onClick={() => handleSliderReset('volume', 1)} className="text-[10px] text-gray-400 hover:text-sky-500 transition-colors">↺</button>
                )}
              </span>
              <span className="text-gray-200 dark:text-gray-700 select-none">·</span>
              <span className="flex items-center gap-1.5">
                <span className={params.speed !== 1 ? 'text-sky-500' : 'text-gray-400'}>Speed</span>
                <ScrubInput
                  value={params.speed}
                  min={0.25} max={4} step={0.01}
                  format={v => `${v.toFixed(2)}×`}
                  parse={s => parseFloat(s.replace('×', ''))}
                  onChange={v => handleSliderChange('speed', v)}
                  onStart={handleSliderStart}
                  onCommit={v => { handleSliderCommit(); handleSliderChange('speed', v) }}
                  modified={params.speed !== 1}
                  disabled={!wsReady}
                  label="speed"
                />
                {params.speed !== 1 && (
                  <button onClick={() => handleSliderReset('speed', 1)} className="text-[10px] text-gray-400 hover:text-sky-500 transition-colors">↺</button>
                )}
              </span>
              <span className="text-gray-200 dark:text-gray-700 select-none">·</span>
              <div className="flex items-center gap-3 shrink-0">
                <label className="flex items-center gap-1.5 text-sm select-none">
                  <input data-testid="editor-normalize-checkbox" type="checkbox" checked={params.normalize} onChange={e => { pushHistory(paramsRef.current); setParams(prev => { const next = { ...prev, normalize: e.target.checked }; scheduleSave(next); return next }) }} className="accent-sky-500" />
                  <span className={params.normalize ? 'text-sky-500' : 'text-gray-400'}>Normalize</span>
                </label>
              </div>
            </div>

            {/* cuts */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <span className="text-base text-gray-400">Cuts</span>
                <button onClick={addCut} disabled={!wsReady} className="text-sm text-sky-500 hover:text-sky-400 transition-colors disabled:opacity-40">+ add cut</button>
              </div>
              {params.cuts.length > 0 && (
                <div className="flex flex-col gap-2 max-w-sm">
                  {params.cuts.map(cut => (
                    <div key={cut.id} className="flex flex-col gap-2 bg-red-50 dark:bg-red-950/30 rounded px-2 py-2">
                      <div className="flex items-center gap-2 text-sm">
                        <FaCut size={10} className="text-red-400 shrink-0" />
                        <div className="flex items-center gap-1 min-w-0 flex-1">
                          <span className="tabular-nums text-sm text-gray-500 dark:text-gray-400">{fmt(cut.start)}</span>
                          <span className="text-gray-400 text-sm">–</span>
                          <span className="tabular-nums text-sm text-gray-500 dark:text-gray-400">{fmt(cut.end)}</span>
                          <span className="text-gray-400 dark:text-gray-600 text-sm tabular-nums">({fmt(cut.end - cut.start)})</span>
                        </div>
                        {(cut.fade_out > 0 || cut.fade_in > 0) && (
                          <span className="text-xs text-red-400 tabular-nums">
                            {cut.fade_out > 0 && `◀${cut.fade_out.toFixed(1)}s`}{cut.fade_out > 0 && cut.fade_in > 0 && ' '}{cut.fade_in > 0 && `${cut.fade_in.toFixed(1)}s▶`}
                          </span>
                        )}
                        <button data-testid="editor-remove-cut-btn" onClick={() => removeCut(cut.id!)} title="remove cut" className="text-gray-400 hover:text-red-400 transition-colors shrink-0">
                          <FaTimes size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* fades */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-3">
                <span className="text-base text-gray-400">Fades</span>
                <button onClick={() => addFade('in')} disabled={!wsReady} className="text-sm text-sky-500 hover:text-sky-400 transition-colors disabled:opacity-40">+ fade in</button>
                <button onClick={() => addFade('out')} disabled={!wsReady} className="text-sm text-amber-500 hover:text-amber-400 transition-colors disabled:opacity-40">+ fade out</button>
              </div>
              {params.fades.length > 0 && (
                <div className="flex flex-col gap-2 max-w-sm">
                  {params.fades.map(fade => {
                    const dur = fade.end - fade.start
                    const isIn = fade.type === 'in'
                    return (
                      <div key={fade.id} className={`flex items-center gap-2 rounded px-2 py-1.5 ${isIn ? 'bg-sky-100 dark:bg-sky-950/30' : 'bg-amber-100 dark:bg-amber-950/30'}`}>
                        <span className={`text-sm font-medium shrink-0 w-16 ${isIn ? 'text-sky-400' : 'text-amber-400'}`}>{isIn ? 'fade in' : 'fade out'}</span>
                        <div className="flex items-center gap-1 min-w-0 flex-1 text-sm text-gray-500">
                          <span className="tabular-nums">{fmt(fade.start)}</span>
                          <span className="text-gray-400">–</span>
                          <span className="tabular-nums">{fmt(fade.end)}</span>
                          <span className="text-gray-400 dark:text-gray-600 tabular-nums">({dur.toFixed(1)}s)</span>
                        </div>
                        <button onClick={() => removeFade(fade.id!)} className="text-gray-400 hover:text-red-400 transition-colors shrink-0"><FaTimes size={12} /></button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            </div>{/* end edit-controls wrapper */}

            {/* help panel */}
            {showHelp && (
              <div className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-4 text-xs text-gray-600 dark:text-gray-400 flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                  <p className="text-gray-400 dark:text-gray-500 font-medium text-xs uppercase tracking-wide">Controls</p>
                  <p><span className="text-gray-800 dark:text-gray-300 font-medium">Volume</span> — −40 to +6 dB (0 dB = original level, +6 dB ≈ 2× amplitude). The edit waveform scales with volume so you can see the output level. The Y-axis labels (0, −6, −12 dBFS) show peak amplitude — 0 dBFS is the top edge (maximum before clipping).</p>
                  <p><span className="text-gray-800 dark:text-gray-300 font-medium">Speed</span> — 0.25× to 4×. Affects pitch. Preview matches.</p>
                  <p><span className="text-gray-800 dark:text-gray-300 font-medium">Normalize</span> — raises or lowers gain so the loudest peak hits 0 dBFS, maximising loudness without clipping.</p>
                  <p><span className="text-gray-800 dark:text-gray-300 font-medium">Cuts</span> — removes a section of audio. Drag the triangles at each cut edge to add a crossfade.</p>
                  <p><span className="text-gray-800 dark:text-gray-300 font-medium">Fades</span> — volume fade-in or fade-out over a region. Drag either edge to resize.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <p className="text-gray-400 dark:text-gray-500 font-medium text-xs uppercase tracking-wide">Keyboard shortcuts</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <span className="flex items-center gap-1"><Kbd>Space</Kbd> play/pause</span>
                    <span className="flex items-center gap-1"><Kbd>H</Kbd><Kbd>L</Kbd> seek ±5s</span>
                    <span className="flex items-center gap-1"><Kbd>J</Kbd><Kbd>K</Kbd> switch waveform</span>
                    <span className="flex items-center gap-1"><Kbd>Del</Kbd> delete selected</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>Z</Kbd> undo</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>⇧Z</Kbd> redo</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>C</Kbd> copy region</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>X</Kbd> cut region</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>V</Kbd> paste at cursor</span>
                    <span className="flex items-center gap-1"><Kbd>Ctrl</Kbd><Kbd>A</Kbd> cycle regions</span>
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-gray-400 dark:text-gray-500 font-medium text-xs uppercase tracking-wide">Audio quality</p>
                  <p><span className="text-green-500 font-medium">Lossless</span> — trim-only and cut-only edits (no crossfades) stream-copy the original audio data with zero re-encoding. No quality loss.</p>
                  <p><span className="text-amber-500 font-medium">Re-encode</span> — volume, speed, fades, normalize, or cut crossfades require decoding and re-encoding at the highest quality VBR setting. Edits always apply to the original import, so only one generation of re-encoding ever occurs.</p>
                  <p>The badge next to the save button shows which mode your current edits will use.</p>
                </div>
                <div className="flex flex-col gap-1">
                  <p className="text-gray-400 dark:text-gray-500 font-medium text-xs uppercase tracking-wide">Tips</p>
                  <p>Double-click any value (Vol, Speed) to type a number directly.</p>
                  <p>Drag the trim region handles to set the start and end of the kept audio.</p>
                  <p>Saving to library commits edits permanently — you can always revert via restore original.</p>
                </div>
              </div>
            )}

            {/* footer */}
            <div className="flex items-center justify-between pt-1 border-t border-gray-100 dark:border-gray-800">
              <button
                onClick={() => setShowHelp(s => !s)}
                className="text-xs text-gray-400 hover:text-gray-300 transition-colors flex items-center gap-1"
              >
                <span className="w-4 h-4 rounded-full border border-current flex items-center justify-center text-[10px] font-bold leading-none">?</span>
                {showHelp ? 'hide help' : 'help'}
              </button>
              <div className="flex items-center gap-3">
                <button onClick={handleDiscard} className="flex items-center gap-1 text-sm text-gray-400 hover:text-red-400 transition-colors">
                  <FaTrash size={11} />
                  discard
                </button>
              </div>
            </div>
          </div>

        {/* properties tab */}
        <div className={`p-4 shrink-0 ${columnClass} ${tab !== 'properties' ? 'hidden' : ''}`}>
          <div className="grid gap-4 min-[700px]:grid-cols-[220px_minmax(0,1fr)] min-[700px]:gap-7">

            {/* artwork */}
            <div data-testid="editor-artwork-column" className="flex gap-3 items-start min-[700px]:flex-col">
              <div className="flex flex-col gap-1 shrink-0 w-[120px] min-[700px]:w-[220px]">
                <span className={labelClass}>Artwork {dot('artwork')}</span>
                {(() => {
                  const none = (
                    <div className="aspect-square w-full rounded-lg bg-gray-100 dark:bg-gray-900 flex items-center justify-center text-gray-400"><FaMusic size={28} /></div>
                  )
                  return shownArt
                    ? <ArtImage data-testid="editor-artwork" src={shownArt} alt="artwork" width={220} height={220} className="aspect-square w-full rounded-lg object-cover" unoptimized fallback={none} />
                    : none
                })()}
                <span data-testid="editor-artwork-caption" className={`text-xs ${newArt ? 'text-amber-500' : 'text-gray-400'}`}>
                  {newArt ? 'New artwork, not saved' : savedArt ? 'Saved artwork' : 'No artwork'}
                </span>
              </div>
              <div className="flex flex-col gap-2 flex-1 min-w-0 w-full pt-5 min-[700px]:pt-0">
                <div className="flex flex-col items-start gap-2">
                  <button
                    type="button"
                    data-testid="editor-find-btn"
                    aria-expanded={findQuery !== null}
                    onClick={() => setFindQuery(q => q === null ? `${props.collectionName || props.trackName || ''} ${props.artistName ?? ''}`.trim() : null)}
                    className={`${buttonClass('primary')} flex items-center gap-1.5`}
                  >
                    <FaSearch size={10} />
                    find art &amp; details
                  </button>
                  <button
                    type="button"
                    onClick={() => artworkInputRef.current?.click()}
                    disabled={uploading || saving}
                    className={`${buttonClass()} flex items-center gap-1.5`}
                  >
                    <FaUpload size={10} />
                    {uploading ? 'uploading…' : 'upload'}
                  </button>
                </div>
                {artwork && (
                  <button type="button" onClick={() => setArtwork(null)} className="text-left text-xs text-gray-400 hover:text-red-400 transition-colors">
                    Keep saved artwork
                  </button>
                )}
                {uploadError && <span role="alert" className="text-red-400 text-xs">{uploadError}</span>}
                <input
                  ref={artworkInputRef}
                  data-testid="editor-artwork-file"
                  type="file"
                  accept="image/jpeg,image/png,image/gif,image/webp"
                  className="hidden"
                  onChange={e => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void handleUpload(file)
                  }}
                />
              </div>
            </div>

            {/* On a phone the search opens under the artwork, where it was asked
                for; wider, it spans both columns under the fields. */}
            {findQuery !== null && (
              <div className="min-w-0 min-[700px]:col-span-2 min-[700px]:order-last">
                <FindPanel songId={songId} initialQuery={findQuery} onUse={handleUseHit} onClose={() => setFindQuery(null)} disabled={saving} />
              </div>
            )}

            {/* fields */}
            <div className="flex flex-col gap-3 min-w-0">
              <label className="flex flex-col gap-1">
                <span className={labelClass}>Track name {dot('trackName')}</span>
                <input type="text" value={String(props.trackName ?? '')} onChange={e => setProps(p => ({ ...p, trackName: e.target.value }))} className={inputClass('trackName')} />
              </label>
              <div className="flex flex-col gap-1">
                <label htmlFor="editor-artist" className={labelClass}>Artist {dot('artistName')}</label>
                <SuggestInput id="editor-artist" field="artistName" value={String(props.artistName ?? '')} onChange={v => setProps(p => ({ ...p, artistName: v }))} className={inputClass('artistName')} />
              </div>
              <div className="flex flex-col gap-1">
                <span className={labelClass}>Album {dot('album')}</span>
                <AlbumPicker
                  name={String(props.collectionName ?? '')}
                  newAlbumArtist={String(props.collectionArtistName ?? '')}
                  trackArtist={String(props.artistName ?? '')}
                  onPick={(choice, shown) => {
                    albumChoiceRef.current = choice
                    // A new album with no album artist takes the track artist, as the server does.
                    setProps(p => ({ ...p, collectionName: shown.name, collectionArtistName: shown.artist || String(p.artistName ?? '') }))
                  }}
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="editor-genre" className={labelClass}>Genre {dot('genre')}</label>
                <SuggestInput id="editor-genre" field="primaryGenreName" value={String(props.primaryGenreName ?? '')} onChange={v => setProps(p => ({ ...p, primaryGenreName: v }))} className={inputClass('genre')} />
              </div>

              <div className="grid grid-cols-2 gap-3 min-[700px]:grid-cols-[1.4fr_1fr_1fr]">
                <label className="flex flex-col gap-1 min-w-0 col-span-2 min-[700px]:col-span-1">
                  <span className={labelClass}>Release date {dot('releaseDate')}</span>
                  <input type="text" value={props.releaseDate ?? ''} onChange={e => setProps(p => ({ ...p, releaseDate: e.target.value }))} className={inputClass('releaseDate')} />
                </label>
                {numberPair('track', 'Track', 'trackNumber', 'trackCount')}
                {numberPair('disc', 'Disc', 'discNumber', 'discCount')}
              </div>

              {/* extra / iTunes fields */}
              <div>
                <button
                  type="button"
                  onClick={() => setExtraPropsOpen(v => !v)}
                  className="text-xs text-gray-400 hover:text-gray-300 flex items-center gap-1 transition-colors"
                >
                  <FaChevronDown size={8} className={`transition-transform ${extraPropsOpen ? 'rotate-180' : ''}`} />
                  extra
                </button>
                {extraPropsOpen && (
                  <div className="flex flex-col gap-1 mt-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-xs text-gray-400">Artwork URL</span>
                      <input
                        type="text"
                        value={props.artworkUrl100 ?? ''}
                        onChange={e => { setArtwork(null); setProps(p => ({ ...p, artworkUrl100: e.target.value })) }}
                        className={inputClass()}
                      />
                    </label>
                    {props.artworkUrl100 && props.artworkUrl100 !== initialProperties.artworkUrl100 && !isSavableArtUrl(props.artworkUrl100) && (
                      <span className="text-xs text-amber-500">
                        {isApiArtUrl(props.artworkUrl100)
                          ? 'That is songbird’s own artwork address; it won’t be saved. Use Find to pick a song’s artwork.'
                          : 'Not an https:// image address; it won’t be saved.'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* save controls, under both tabs */}
        <div data-testid="editor-save-block" className={`px-4 pb-4 shrink-0 ${columnClass}`}>
          <div className="flex flex-col gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
            {isAdmin && (
              <label className="flex items-center gap-1.5 text-sm select-none cursor-pointer self-start">
                <input data-testid="editor-overwrite-checkbox" type="checkbox" checked={publishAsOriginal} onChange={e => { setPublishAsOriginal(e.target.checked); setOverwrite(e.target.checked) }} className="accent-red-500" />
                <span className={publishAsOriginal ? 'text-red-400 font-medium' : 'text-gray-400'}>save as original</span>
              </label>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={handleSave}
                disabled={!wsReady || uploading || saving}
                className={btnPrimary}
                title="Commits your edits to the library. You can always revert via restore original."
              >
                {jobStatus === 'submitting' ? 'Starting…' : jobStatus === 'polling' ? 'Processing…' : jobStatus === 'done' ? 'Saved ✓' : 'Save to Library'}
              </button>
              {paramsChanged(params) && (
                <span data-testid="editor-quality-badge" className={`text-xs px-2 py-0.5 rounded-full border ${isLossless
                  ? 'bg-green-50 dark:bg-green-950/30 text-green-600 dark:text-green-400 border-green-200 dark:border-green-900'
                  : 'bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-900'
                }`}>
                  {isLossless ? 'lossless' : 're-encode'}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <button
                onClick={handleSaveDraft}
                disabled={draftSaveStatus === 'saving' || saving}
                className={`text-xs transition-colors disabled:opacity-40 ${draftSaveStatus === 'saved' ? 'text-amber-400 hover:text-amber-300' : 'text-gray-400 hover:text-sky-500'}`}
              >
                {draftSaveStatus === 'saving' ? 'Saving…' : draftSaveStatus === 'saved' ? 'Draft saved ✓' : 'Save Draft'}
              </button>
              {parentSongId && parentSongId !== rootSongId && (
                <button onClick={() => setRestoreConfirm('last')} disabled={saving} className="text-xs text-gray-400 hover:text-gray-300 transition-colors disabled:opacity-40">
                  Revert to Last Save
                </button>
              )}
              {activeRootSongId && activeRootSongId !== activeSongId && (
                <button onClick={() => setRestoreConfirm('original')} disabled={saving} className="text-xs text-amber-400 hover:text-amber-300 transition-colors disabled:opacity-40">
                  Restore Original
                </button>
              )}
            </div>
          </div>
        </div>

      {/* unified region context menu — trim = add/paste/select-all; cut/fade = copy/cut/paste/remove */}
      {regionContextMenu && (
        <div
          className="fixed z-[70] bg-surface border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl py-1 min-w-[160px] text-sm"
          style={{ left: regionContextMenu.x, top: regionContextMenu.y }}
          onClick={e => e.stopPropagation()}
          onMouseLeave={() => setRegionContextMenu(null)}
        >
          {(() => {
            const id = regionContextMenu.regionId
            const time = regionContextMenu.time
            if (id === 'trim') {
              return <>
                {time !== undefined && (
                  <div className="px-3 py-1 text-[10px] text-gray-400 border-b border-gray-100 dark:border-gray-800 font-mono tabular-nums">
                    {fmt(time)}
                  </div>
                )}
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-red-400 transition-colors"
                  onClick={() => { if (time !== undefined) addCutAtTime(time); setRegionContextMenu(null) }}>Add cut here</button>
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-sky-400 transition-colors"
                  onClick={() => { if (time !== undefined) addFadeAtTime(time, 'in'); setRegionContextMenu(null) }}>Fade in from here</button>
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-amber-400 transition-colors"
                  onClick={() => { if (time !== undefined) addFadeAtTime(time, 'out'); setRegionContextMenu(null) }}>Fade out to here</button>
                {clipboardRef.current && <>
                  <div className="border-t border-gray-100 dark:border-gray-800 my-1" />
                  <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                    onClick={() => { executePaste(); setRegionContextMenu(null) }}>Paste</button>
                  {time !== undefined && (
                    <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                      onClick={() => { executePaste(time); setRegionContextMenu(null) }}>Paste here</button>
                  )}
                </>}
                {(params.cuts.length > 0 || params.fades.length > 0) && <>
                  <div className="border-t border-gray-100 dark:border-gray-800 my-1" />
                  <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                    onClick={() => { setAllSelected(true); setSelectedRegionId(null); setRegionContextMenu(null) }}>Select all</button>
                </>}
              </>
            }
            const isFade = id.startsWith('fade-')
            const cut = isFade ? null : paramsRef.current.cuts.find(c => c.id === id)
            const fade = isFade ? paramsRef.current.fades.find(f => f.id === id.slice(5)) : null
            return <>
              <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors" onClick={() => {
                if (fade) clipboardRef.current = { kind: 'fade', data: { ...fade } }
                else if (cut) clipboardRef.current = { kind: 'cut', data: { ...cut } }
                setRegionContextMenu(null)
              }}>Copy</button>
              <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors" onClick={() => {
                if (fade) clipboardRef.current = { kind: 'fade', data: { ...fade } }
                else if (cut) clipboardRef.current = { kind: 'cut', data: { ...cut } }
                removeSelected(); setRegionContextMenu(null)
              }}>Cut</button>
              {clipboardRef.current && (
                <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors" onClick={() => {
                  executePaste(); setRegionContextMenu(null)
                }}>Paste</button>
              )}
              <div className="border-t border-gray-100 dark:border-gray-800 my-1" />
              <button className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-red-400 transition-colors"
                onClick={() => { removeSelected(); setRegionContextMenu(null) }}>Remove</button>
            </>
          })()}
        </div>
      )}

      {/* restore confirm overlay */}
      {restoreConfirm && (
        <ConfirmDialog
          title={restoreConfirm === 'original' ? 'Restore original?' : 'Revert to last save?'}
          message={restoreConfirm === 'original'
            ? 'This removes your edited version from the library and restores the original. Your edits will be lost.'
            : 'This reverts to your previous saved edit. The current version will be removed from the library.'}
          confirmLabel={restoreConfirm === 'original' ? 'Yes, restore' : 'Yes, revert'}
          busy={restoring}
          busyLabel="Restoring…"
          onConfirm={restoreConfirm === 'original' ? handleRestoreOriginal : handleRevertLastSave}
          onCancel={() => setRestoreConfirm(null)}
        />
      )}

    </div>
  )
}
