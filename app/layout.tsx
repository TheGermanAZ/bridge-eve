import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata, Viewport } from "next";
import { Inter_Tight, Source_Code_Pro } from "next/font/google";
import type { ReactNode } from "react";

import { Providers } from "./_components/providers";
import "./globals.css";

const interTight = Inter_Tight({
  subsets: ["latin"],
  weight: ["300", "400"],
  variable: "--font-inter-tight",
  display: "swap",
});
const sourceCodePro = Source_Code_Pro({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-source-code-pro",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Protocol mesh · bridge-eve",
  description:
    "Every hop crossing an eve hub's A2A, MCP, ACP and remote-eve mesh, and the one ctx.ask parked at the trust boundary.",
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en" className={`${interTight.variable} ${sourceCodePro.variable}`}>
      {/* Browser extensions (Grammarly and the like) add attributes to <body> before React hydrates. */}
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
