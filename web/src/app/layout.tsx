import type { Metadata, Viewport } from "next";
import {
  Barlow_Condensed,
  JetBrains_Mono,
  Space_Grotesk,
} from "next/font/google";
import { BRAND, SportThemeProvider } from "@/design-system";
import { AppShell } from "@/features/shared/AppShell";
import "./globals.css";

const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["600", "700", "800", "900"],
  variable: "--font-barlow-condensed",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-space-grotesk",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: `${BRAND.name} — ${BRAND.tagline}`,
    template: `%s · ${BRAND.name}`,
  },
  description: `${BRAND.tagline}. ${BRAND.subtitle}.`,
  applicationName: BRAND.name,
  keywords: [
    "TugDaddyIntel",
    "sports analytics",
    "Gaussian copula",
    "correlated parlay simulator",
    "fractional Kelly portfolio",
    "NFL NBA MLB NHL quant",
  ],
};

export const viewport: Viewport = {
  themeColor: "#090A0D",
  colorScheme: "dark",
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-sport="all"
      className={`${barlowCondensed.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable} dark`}
    >
      <body className="obsidian-canvas min-h-screen antialiased">
        <SportThemeProvider initialSport="all">
          <AppShell>{children}</AppShell>
        </SportThemeProvider>
      </body>
    </html>
  );
}
