import type { Metadata } from "next";
import Link from "next/link";
import localFont from "next/font/local";
import SettingsMenu from "@/components/SettingsMenu";
import { CURRENTS_CLEARED, CURRENTS_CREDIT } from "@/lib/licenceGate";
import AdScript from "@/components/AdScript";
import { SITE_NAME, SITE_URL } from "@/lib/seo";
import "./globals.css";

const geistSans = localFont({
  src: "./fonts/GeistVF.woff",
  variable: "--font-geist-sans",
  weight: "100 900",
});

const DEFAULT_TITLE = "News Charts — Every listed security on a timeline";
const DEFAULT_DESCRIPTION =
  "News, earnings, and SEC filings pegged to the price chart — for stocks, ETFs, and mutual funds.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  // Subject pages set their own title; this template frames it. `default` is the home/fallback.
  title: { default: DEFAULT_TITLE, template: `%s · ${SITE_NAME}` },
  description: DEFAULT_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    url: SITE_URL,
  },
  twitter: { card: "summary_large_image", title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} min-h-screen bg-slate-950 font-sans text-slate-200 antialiased`}
      >
        {/* One-time migration of localStorage from the "chronolens:" namespace back to
            "news-charts:". Inline so it runs while the HTML parses — before hydration, and
            therefore before any component's first read of a "news-charts:" key. An existing new
            key wins over an old one, and `Object.keys` snapshots first so removing during the
            walk is safe.

            One hop covers everybody: anyone who visited during either Chronolens era holds
            "chronolens:" keys (the prior shim moved the news-charts era's keys there), and
            anyone who has not been back since holds "news-charts:" keys already, which this
            shim leaves untouched. Follows, prefs, notes, AI settings and feed keys all live
            under it — getting this wrong silently empties them, which is why the prefix
            lengths are written out rather than trusted to a search-and-replace ("chronolens:"
            is 11 characters, "news-charts:" is 12).

            Then it deletes "news-charts:feed-keys:v1", the NYT and Guardian keys a visitor could
            save until batch 194. Both publishers' terms tie a key to the key holder's own site
            (read 2026-12-09), so the feature was removed and a stored key is never read again; it
            goes here, before any ad script can load, rather than staying in the browser. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              'try{for(var k of Object.keys(localStorage)){if(k.slice(0,11)==="chronolens:"){var n="news-charts:"+k.slice(11);if(localStorage.getItem(n)===null)localStorage.setItem(n,localStorage.getItem(k));localStorage.removeItem(k)}}localStorage.removeItem("news-charts:feed-keys:v1")}catch(e){}',
          }}
        />
        <header className="border-b border-slate-800/80 bg-slate-950/80 backdrop-blur-sm">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
            <Link href="/" className="text-lg font-black tracking-tight text-slate-100">
              news <span className="text-sky-400">charts</span>
            </Link>
            <div className="flex items-center gap-3">
              <Link
                href="/explore"
                className="text-xs font-semibold text-slate-400 transition-colors hover:text-slate-200"
              >
                Explore
              </Link>
              <Link
                href="/compare"
                className="text-xs font-semibold text-slate-400 transition-colors hover:text-slate-200"
              >
                Compare
              </Link>
              <Link
                href="/following"
                className="text-xs font-semibold text-slate-400 transition-colors hover:text-slate-200"
              >
                Following
              </Link>
              <span className="hidden text-xs text-slate-500 sm:inline">Timelines for analysts</span>
              <SettingsMenu />
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
        <footer className="mt-16 border-t border-slate-800/80 py-6">
          {/* slate-400, not slate-600: the disclaimer and licence credits are the legally
              important text, and slate-600 on slate-950 is 2.66:1 — below WCAG AA (NC-168). */}
          <div className="mx-auto max-w-6xl px-4 text-xs text-slate-400">
            <p>
              News Charts is a research tool, not investment advice. Price data from Yahoo Finance,
              filings, insiders&apos; trades, big investors&apos; 13F and funds&apos; N-PORT holdings reports from SEC EDGAR, recent news from{" "}
              <a href="https://www.gdeltproject.org/" className="underline decoration-slate-600 underline-offset-2 hover:text-slate-200" rel="noopener">
                the GDELT Project
              </a>
              , historical newspapers from the
              Library of Congress (Chronicling America), historical context from Wikipedia
              (CC BY-SA), federal rules and notices from the Federal Register, archived material
              from the Internet Archive, Fed policy decisions, press releases and
              enforcement actions from the Federal Reserve Board, with its weekly actions on bank
              applications (H.2),
              inflation reports from the U.S. Bureau of Labor Statistics, vehicle recalls and
              defect investigations from the National Highway Traffic Safety Administration,
              drug, device and food recalls, new-drug approvals and their efficacy supplements, device
              clearances, press releases and talk papers of 1962–2014, and warning letters from the U.S.
              Food and Drug Administration, and
              press releases from the U.S. Department of Justice and the U.S. Securities and
              Exchange Commission, with the SEC&apos;s litigation releases and administrative
              proceedings and its News Digest of 1956–1993, enforcement actions from the Consumer Financial Protection Bureau,
              civil enforcement cases from the U.S. Environmental Protection Agency, product recalls
              from the U.S. Consumer Product Safety Commission, railroad accident reports from the
              Federal Railroad Administration, mine accident reports from the Mine Safety and Health
              Administration of the U.S. Department of Labor, enforcement actions from the
              Commodity Futures Trading Commission, press releases from the U.S. Equal Employment
              Opportunity Commission, enforcement actions from the Office of the Comptroller of
              the Currency, with the Office of Thrift Supervision&apos;s of 1989–2011 from its archive,
              trade adjustment certifications from the U.S. Department of Labor, decisions from the
              National Labor Relations Board, early terminations of the merger waiting period from the
              Federal Trade Commission, Section 337 investigations from the U.S. International Trade
              Commission, merger notifications and competition decisions from the European
              Commission&apos;s Official Journal (© European Union, https://eur-lex.europa.eu), judgments of the Court of Justice of the
              European Union, and decisions of the Supreme Court of the United
              States from the U.S. Reports on govinfo and the Court&apos;s own opinion lists.
              {/* Currents' credit, in the words and with the link its terms ask for, only while its
                  headlines are on the pages (lib/licenceGate.ts, batch 189) */}
              {CURRENTS_CLEARED && (
                <>
                  {" "}Some recent headlines are found through Currents:{" "}
                  <a href={CURRENTS_CREDIT.href} className="underline decoration-slate-600 underline-offset-2 hover:text-slate-200" rel="noopener">
                    {CURRENTS_CREDIT.text}
                  </a>
                  .
                </>
              )}
            </p>
            {/* Explorers are credited separately because their standing is different: they read a
                public chain for us, they are not the authority for what it says. Every on-chain
                row carries the block or transaction it came from, so the claim can be checked
                against any explorer, not only the one we happened to ask. */}
            <p className="mt-2">
              On-chain events are read from the chains themselves — Bitcoin via mempool.space (Blockstream as
              fallback), Ethereum via Blockscout — and each row names the block or transaction it came from,
              so any explorer can be used to check it.
            </p>
            <nav aria-label="Legal" className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
              <Link href="/legal/terms" className="underline hover:text-slate-200">Terms</Link>
              <Link href="/legal/privacy" className="underline hover:text-slate-200">Privacy</Link>
              <Link href="/legal/disclaimer" className="underline hover:text-slate-200">Not investment advice</Link>
            </nav>
          </div>
        </footer>
        {/* the ad network's loader — dormant until one is configured, never in a browser holding a key */}
        <AdScript />
      </body>
    </html>
  );
}
