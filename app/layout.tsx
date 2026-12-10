import type { Metadata, Viewport } from "next";
import DeviceSettingsApplier from "./components/device-settings-applier";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import ServiceWorkerRegistrar from "./components/sw-register";
import OfflineBanner from "./components/offline-banner";
import QueryProvider from "./components/query-provider";
import PerfGate from "./components/perf-gate";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "songbird.",
  applicationName: "songbird.",
  description: "web ui for downloading formatted songs, for free!",
  manifest: "/manifest.json",
  // Browser tabs use app/favicon.ico only: the bare dove on a transparent background. The blue
  // tile is for the installed app alone, so no PNG <link rel="icon"> here (browsers may pick
  // those for tabs). Android installs from the manifest (any + maskable).
  // iOS uses apple-touch-icon for Add to Home Screen and does not reliably fall back to the
  // manifest icons; without it the home screen shows a generated letter tile. Opaque and
  // full-bleed: iOS applies its own mask and fills transparent pixels with black.
  icons: {
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "songbird.",
  },
};

export const viewport: Viewport = {
  viewportFit: 'cover',
  themeColor: '#0ea5e9',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased p-2 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]`}
      >
        <QueryProvider>
          <OfflineBanner />
          <ServiceWorkerRegistrar />
          <PerfGate />
          <DeviceSettingsApplier />
          {children}
        </QueryProvider>
      </body>
    </html>
  );
}
