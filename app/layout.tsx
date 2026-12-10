import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, Instrument_Sans } from "next/font/google";
import type { ReactNode } from "react";

import { Providers } from "./_components/providers";
import { FINISH_BOOT_SCRIPT } from "./_lib/finish";
import "./globals.css";

const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-instrument-sans",
  display: "swap",
});
const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Protocol Mesh Studio · bridge-eve",
  description:
    "Watch an eve hub coordinate A2A, MCP, ACP and remote-eve traffic across workspace agents and registered external peers.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#091322" },
    { media: "(prefers-color-scheme: light)", color: "#F4F2EC" },
  ],
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    // The boot script may flip data-finish and .dark before hydration; that is expected.
    <html
      lang="en"
      data-finish="blueprint"
      className={`${instrumentSans.variable} ${ibmPlexMono.variable} dark`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: FINISH_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-stage font-sans text-ink antialiased">
        <Providers>{children}</Providers>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
