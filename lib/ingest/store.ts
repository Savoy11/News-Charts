import type { PoolClient } from "pg";
import { contentHash, dedupKey } from "./keys";
import { FetchOutcome, PricePoint, SourceKey, TimelineEvent } from "../types";
import { deterministicScore, type SubjectContext } from "../enrich/relevance";
import { safeHref } from "../safeUrl";
import { fullHistoryQuery } from "../prices";

/**
 * Everything upsertEvent needs to score a row at link time: the subject it is being linked
 * to, plus the alias set already computed once per ingest run rather than once per event.
 */
export interface ScoringContext {
  subject: SubjectContext;
  aliases: string[];
  /** a company's EDGAR CIK: its rows are read against the names its record took (lib/takenNames.ts, batch 117) */
  cik?: number | string;
}

export const SOURCES: {
  id: number;
  key: SourceKey;
  name: string;
  license: string;
  attribution: string;
  commercialOk: boolean;
  /**
   * When this entry's licence and `commercialOk` judgement were last written down (YYYY-MM-DD),
   * taken from the commit that set them (NC-026). It is the date someone last looked — not a
   * promise the provider's terms still say the same. An undated flag was indistinguishable from
   * one nobody had read in a year; re-reading the terms, on any trigger the release gate in
   * docs/MASTER-CHECKLIST.md lists, is what moves this date.
   */
  reviewedOn: string;
  /**
   * Set where the provider's terms, as last read, do NOT clear a public ad-supported site and the
   * source is kept on the ingest path only while the site is private to its owner (batch 186, the
   * terms reading of 2026-11-25). It is not a clearance: the pre-release feed gate in
   * docs/MASTER-CHECKLIST.md names every such source, and check:commercial-mode holds the two
   * together. `commercialOk` stays true only because a false there bars ingest outright, which
   * would blank a private build's charts before their replacement exists.
   */
  launchBlocker?: string;
  notes?: string;
}[] = [
  {
    id: 1,
    key: "wikipedia",
    name: "Wikipedia",
    license: "CC BY-SA 4.0",
    attribution: "Wikipedia contributors",
    commercialOk: true,
    // Read 2026-11-25: the Wikimedia Terms of Use in effect since 7 June 2023 allow reuse, commercial
    // included, under the licence: credit by a link to the article, and share-alike for adapted text.
    reviewedOn: "2026-11-25",
  },
  {
    id: 2,
    key: "loc_chronam",
    name: "Chronicling America (Library of Congress)",
    license: "public domain",
    attribution: "Library of Congress, Chronicling America",
    commercialOk: true,
    // Read 2026-11-25, loc.gov/legal (dated 17 December 2020): the Library "generally do[es] not own
    // the rights to materials in our collections" and leaves each item's rights to the user; its
    // guideline is "no more than 10 requests per minute". The API's own page answered 403 that day.
    reviewedOn: "2026-11-25",
    notes: "503s under load; never sort by date — OCR misreads surface first; the Library's guideline is 10 requests a minute",
  },
  {
    id: 3,
    key: "gdelt",
    name: "GDELT 2.0",
    license: "open data — any academic, commercial or governmental use, with a citation and a link",
    attribution: "The GDELT Project",
    commercialOk: true,
    // Read 2026-11-25, gdeltproject.org/about.html: its datasets are "available for unlimited and
    // unrestricted use for any academic, commercial, or governmental use of any kind without fee",
    // and "any use or redistribution of the data must include a citation to the GDELT Project and a
    // link to this website". The footer carries both. A headline is still its publisher's.
    reviewedOn: "2026-11-25",
    notes: "~1 req/5s per IP; throttle replies arrive as HTTP 200 with a text body",
  },
  {
    id: 4,
    key: "sec_edgar",
    name: "SEC EDGAR",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    commercialOk: true,
    reviewedOn: "2026-07-28",
    notes: "requires a User-Agent with contact details",
  },
  {
    id: 5,
    key: "federal_register",
    name: "Federal Register",
    license: "public domain",
    attribution: "U.S. Government Publishing Office, Federal Register",
    commercialOk: true,
    reviewedOn: "2026-07-28",
    notes: "industry-level rules, proposed rules and notices; no key, generous limits",
  },
  {
    id: 6,
    key: "yahoo_finance",
    name: "Yahoo Finance RSS",
    license: "Yahoo Terms of Service (1 November 2026) — feed items unchanged with a link, no advertising, no commercial reuse without permission",
    attribution: "Yahoo Finance",
    // Off the ingest path since batch 189, by the owner's call of 2026-11-26 ("Drop Yahoo's feed"): a
    // stored headline is withheld from a public page (lib/licenceGate.ts). The adapter stays for the
    // feed diagnostics. The terms were read 2026-11-25. The RSS clause: "you are only permitted to
    // display the content that is provided in the feed, without modification, and you must provide
    // attribution to our source website and link to the full article … You may not incorporate
    // advertising into any Yahoo RSS Feed." And generally: "Unless otherwise expressly stated, you may
    // not access or reuse the Services, or any portion thereof, for any commercial purpose", with no
    // automated collection "without our express, prior permission".
    commercialOk: false,
    reviewedOn: "2026-11-26",
    notes: "per-ticker feed; headline/link/date only, article stays on yahoo.com. Dropped 2026-11-26 (NC-021)",
  },
  {
    id: 7,
    key: "nyt",
    name: "NYT Article Search",
    license: "NYT API terms — non-commercial; one key per application",
    attribution: "The New York Times",
    // Read 2026-12-09 in a browser (developer.nytimes.com/terms, which the build container could not
    // open): no use "for any commercial purpose"; "You may only create a single API key per
    // application or service and such API key must accompany all web services requests coming from
    // that application"; no sharing "access codes thereto" or deriving income from the APIs without
    // written permission. A visitor's key inside this site is neither theirs nor allowed, so the
    // visitor-key feature was removed (batch 194, NC-136, the owner's call "Remove it").
    commercialOk: false,
    reviewedOn: "2026-12-09",
    notes: "archive to 1851; free key (NYT_API_KEY), for the owner's own machine only. Re-license before the ad-supported path uses it",
  },
  {
    id: 8,
    key: "guardian",
    name: "The Guardian Open Platform",
    license: "Guardian Open Platform terms — a key per registered website; end users' personal, non-commercial use; no data mining",
    attribution: "Guardian News & Media",
    // Read 2026-12-09 (theguardian.com/open-platform/terms-and-conditions, fetched from the owner's
    // machine): a key is issued for each of "Your Websites", "You may not use the OP Content in
    // conjunction with any website to which an API key has not been registered", content is held 24
    // hours at most, end users' use is "personal and non-commercial", and no use "for any text and
    // data aggregation, analysis or mining purposes (including to generate any patterns, trends or
    // correlations)". The visitor-key feature was removed (batch 194, NC-136).
    commercialOk: false,
    reviewedOn: "2026-12-09",
    notes: "archive to 1999; free key (GUARDIAN_API_KEY), for the owner's own machine only. Its terms bar the pattern-finding this site does, whatever the tier",
  },
  {
    id: 9,
    key: "newsdata",
    name: "Newsdata.io",
    license: "Newsdata.io terms — free tier for personal/testing use",
    attribution: "Newsdata.io",
    commercialOk: false,
    reviewedOn: "2026-07-28",
    notes: "multi-outlet aggregator, recent news; free key (NEWSDATA_API_KEY), 200 credits/day. Re-license before the ad-supported path uses it",
  },
  {
    id: 10,
    key: "gnews",
    name: "GNews",
    license: "GNews terms — free tier is non-commercial",
    attribution: "GNews",
    commercialOk: false,
    reviewedOn: "2026-07-28",
    notes: "Google News results as JSON, recent news; free key (GNEWS_API_KEY), 100 req/day, 10 articles/req. Re-license before the ad-supported path uses it",
  },
  {
    id: 11,
    key: "currents",
    name: "Currents API",
    license: "Currents terms — its pricing page allows commercial use with attribution on every plan; its terms bar building a database of its data. Held until Currents answers in writing",
    attribution: "Powered by Currents News API",
    // Dropped on 2026-10-19 on the July reading that its free tier was non-commercial. Read again
    // 2026-11-26, and its two pages do not say the same thing. The pricing page: "Commercial use:
    // every self-service plan, including Free, allows commercial use with attribution and a link to
    // the original article. AI summaries or republication of article text need separate terms." The
    // terms (last updated December 27, 2025), of the data: "Unless applicable by law or expressly
    // permitted by the owner of the data, you may not … Create permanent copies of, scrape, build
    // databases of such data", and of the service's credit: "display an attribution to Currents News
    // API Service beside the display of data", preferably a link reading "Powered by Currents News
    // API". This corpus is a database, and a stored headline is kept. The owner's call of that day was
    // "Bring back Currents" (batch 189), on a proposal that put Currents' written confirmation first:
    // so the reader is built (`fetchCurrentsNews`: a headline, its day and its link, never the preview
    // text or the image) and wired (`scripts/ingest.ts`), and stays off until that answer. To switch it
    // on: record the answer in docs/decisions/, set `commercialOk: true` here, take 11 out of
    // `NON_COMMERCIAL_SOURCE_IDS` (lib/licenceGate.ts) and `currents` out of check:wiring's
    // `NOT_INGESTED_BY_LICENCE`, and set CURRENTS_API_KEY on the host. check:commercial-mode,
    // check:wiring and check:currents (whose last section holds the hold itself) fail until all agree.
    commercialOk: false,
    reviewedOn: "2026-11-26",
    notes: "multi-outlet aggregator, recent news; free key (CURRENTS_API_KEY), 250 requests a day resetting at 00:00 UTC, 20 results a request, the last 30 days. Built and wired in batch 189, off until Currents confirms in writing that a stored headline with a link is within its terms",
  },
  {
    id: 12,
    key: "marketaux",
    name: "Marketaux",
    license: "Marketaux terms — free tier is non-commercial",
    attribution: "Marketaux",
    commercialOk: false,
    reviewedOn: "2026-07-28",
    notes: "finance-native news tagged by ticker; free key (MARKETAUX_API_KEY), 100 req/day, 3 articles/req. Re-license before the ad-supported path uses it",
  },
  {
    id: 13,
    key: "eodhd",
    name: "EODHD Financial News",
    license: "EODHD terms — free tier for personal/evaluation use",
    attribution: "EOD Historical Data",
    commercialOk: false,
    reviewedOn: "2026-07-28",
    notes: "ticker-keyed financial news; free key (EODHD_API_KEY), ~20 req/day and news access varies by plan — adapter degrades to empty. Re-license before the ad-supported path uses it",
  },
  {
    id: 14,
    key: "finnhub",
    name: "Finnhub Company News",
    license: "Finnhub terms — free tier is personal/non-commercial",
    attribution: "Finnhub",
    commercialOk: false,
    reviewedOn: "2026-07-28",
    notes: "ticker-keyed company news, trailing year on the free tier; free key (FINNHUB_API_KEY), 60 req/min. Re-license before the ad-supported path uses it",
  },
  {
    id: 15,
    key: "onchain",
    name: "On-chain records",
    license: "public domain (on-chain facts)",
    attribution: "Bitcoin and Ethereum block data via mempool.space, Blockstream Esplora and Blockscout",
    // Raw chain facts are nobody's copyright. This stays true only while the sources stay raw:
    // Dune and Nansen sell *aggregations*, and their terms bar the ad-supported path. Read
    // 2026-11-25: Etherscan's API terms (last updated 1 October 2026) license its free plan "for
    // Personal & Research use only" and count advertising as commercial use, so the two feeds that
    // need its key (stablecoin and Tether supply moves) are off the ingest path by the owner's call
    // of that day (`fetchOnchainFor`). The three keyless explorers were read 2026-12-09 from the
    // owner's machine (NC-063): mempool.space's Terms of Service ("Updated: July 10, 2024", read from
    // its source repository, as the page renders only in a browser) hold warranty and liability
    // clauses and no licence or reuse clause; Blockstream's Terms of Use (Version 1.0) are its site's
    // and say nothing of the Esplora API or of reuse; Blockscout's Terms & Conditions ("Last
    // Updated: December 6, 2024") grant a licence "to access and use the Products for their intended
    // purposes" and bar disrupting them or cloning a product, not commercial use. None bars this use.
    // Blockscout's docs say its per-instance API "WILL BE DEPRECATED JULY 1" in favour of its
    // multichain API (5 requests a second free); eth.blockscout.com still answered on 2026-12-09.
    commercialOk: true,
    reviewedOn: "2026-12-09",
    notes: "keyless BTC/ETH milestones only; the Etherscan-keyed token supply feeds are off (its free plan is personal and research use). No aggregator data — raw chain + public explorers only",
  },
  {
    id: 16,
    key: "internet_archive",
    name: "Internet Archive",
    license: "varies by item; index and metadata openly available",
    attribution: "Internet Archive (archive.org, Wayback Machine)",
    // What is used here is the *index*: an item's title, date and identifier, plus a link to
    // archive.org. Individual items carry their own rights and are never copied or served from
    // here. Republishing item *content* would be a different question and this adapter does not do it.
    // Read 2026-12-09 in a browser (archive.org/about/terms, "31 Dec 2014"): "Access to the Archive's
    // Collections is provided at no cost to you and is granted for scholarship and research purposes
    // only." The owner's call that day: "Keep it on", reading an item's title, date and link as
    // outside that clause; the question is the lawyer's (NC-023, question 7 in docs/decisions/).
    commercialOk: true,
    reviewedOn: "2026-12-09",
    notes: "keyless. advancedsearch for dated items, Wayback CDX for site captures. Metadata quality is uneven — bare years are common and stay year-precision",
  },
  {
    id: 17,
    key: "snapshot",
    name: "Snapshot",
    license: "public governance records; open API, no key",
    attribution: "Snapshot Labs (snapshot.org)",
    // What is read is the record of a public vote — who proposed what and how the tally landed.
    // Governance results are facts about a protocol, not anyone's copyrighted work. Looked for
    // 2026-12-09 in a browser: Snapshot publishes no terms (none linked from snapshot.box, none in
    // docs.snapshot.box), and its docs invite other apps to query the hub's GraphQL API, 100
    // requests a minute without a key. The owner's call that day: "Keep it cleared" (NC-063).
    commercialOk: true,
    reviewedOn: "2026-12-09",
    notes: "keyless GraphQL. Off-chain signed votes, NOT transactions — filed as 'governance', never 'onchain'",
  },
  {
    id: 18,
    key: "defillama",
    name: "DefiLlama (hacks dataset)",
    license: "DefiLlama Terms of Use (24 June 2025) — personal, non-commercial; no republishing without written consent",
    attribution: "DefiLlama",
    // Read 2026-11-25: the terms grant a licence "to access and use the Site for personal,
    // non-commercial purposes" and bar anyone to "republish the data in any form without permission"
    // or "copy, scrape, harvest or otherwise exploit the Content & Data for commercial purposes
    // without prior written consent", with liquidated damages for a breach. The "open data" reading
    // of July did not survive them. Off the ingest path by the owner's call of that day; a stored
    // row is withheld from a public page (lib/licenceGate.ts).
    commercialOk: false,
    reviewedOn: "2026-11-25",
    notes: "incidents are ATTRIBUTED, not confirmed on-chain by us — the 'exploit' kind exists to keep that distinction visible",
  },
  {
    id: 19,
    key: "yahoo_prices",
    name: "Yahoo Finance chart",
    license: "unofficial chart API, no licence — Yahoo's Terms of Service (1 November 2026) bar commercial reuse and automated collection",
    attribution: "Yahoo Finance",
    // Prices always came from this endpoint; they were logged under the RSS feed's key, or not at
    // all. A key of its own changes what is recorded, not what is used — the terms question in
    // the release gate is the same one the RSS row carries. Read 2026-11-25: the endpoint is
    // undocumented and carries no licence, and the Terms of Service bar accessing or collecting data
    // "using any automated means" and reuse "for any commercial purpose" without permission. The
    // owner's call that day: a licensed end-of-day provider replaces it before anyone else loads
    // the site (NC-130).
    commercialOk: true,
    reviewedOn: "2026-11-25",
    launchBlocker: "no licence for the chart endpoint; a licensed end-of-day price provider replaces it before public launch (NC-130, the owner's call of 2026-11-25)",
    notes: "daily closes for the price chart; its own window and outcome log, separate from the RSS headlines (NC-103)",
  },
  {
    id: 20,
    key: "fed_fomc",
    name: "Federal Reserve FOMC calendar",
    license: "public domain",
    attribution: "Board of Governors of the Federal Reserve System",
    // A U.S. government work. What is used is the date of each policy statement and a link to it.
    commercialOk: true,
    reviewedOn: "2026-10-20",
    notes: "FOMC policy statements since 1994 from the calendar and year pages; no key (NC-080)",
  },
  {
    id: 21,
    key: "bls_cpi",
    name: "BLS CPI release archive",
    license: "public domain",
    attribution: "U.S. Bureau of Labor Statistics",
    commercialOk: true,
    reviewedOn: "2026-10-20",
    notes: "Consumer Price Index release dates since 2008; refuses requests without a contact User-Agent (NC-080)",
  },
  {
    id: 22,
    key: "nhtsa_recalls",
    name: "NHTSA vehicle recalls",
    license: "public domain",
    attribution: "National Highway Traffic Safety Administration, U.S. Department of Transportation",
    // "Public Domain U.S. Government" in the dataset's own licence field (data.transportation.gov,
    // 6axg-epim); the federal data catalog lists the recalls file as us-pd. Used: the campaign's
    // date, subject line, vehicle count, defect summary and a link to NHTSA's page for it.
    commercialOk: true,
    reviewedOn: "2026-10-22",
    notes: "recall campaigns since 1966 for the vehicle makers lib/recalls.ts maps; no key (batch 30)",
  },
  {
    id: 23,
    key: "doj_press",
    name: "Justice Department press releases",
    license: "public domain",
    attribution: "U.S. Department of Justice",
    // justice.gov/legalpolicies: "Unless otherwise indicated, information on Department of Justice
    // websites is in the public domain and may be copied and distributed without permission."
    // Used: the release's title, date, teaser and link — never its photos.
    commercialOk: true,
    reviewedOn: "2026-10-22",
    notes: "releases since 2001 whose title makes a listed company a party: the API's from 2009 (lib/doj.ts, batch 32), the archive's month pages for 2001–2008 (lib/dojArchive.ts, batch 94); no key",
  },
  {
    id: 24,
    key: "fda_enforcement",
    name: "FDA enforcement reports",
    license: "public domain (CC0 1.0)",
    attribution: "U.S. Food and Drug Administration (openFDA)",
    // open.fda.gov/license: "public domain and made available with a Creative Commons CC0 1.0
    // Universal dedication… You can copy, modify, distribute and perform the work, even for
    // commercial purposes, all without asking permission." Used: the recall's date, class, product
    // name, reason and a link to the enforcement report's page for it.
    commercialOk: true,
    reviewedOn: "2026-10-24",
    notes: "Class I and II drug, device and food recalls since 2012 for the firms lib/fdaRecalls.ts maps; no key (batch 40)",
  },
  {
    id: 25,
    key: "nhtsa_investigations",
    name: "NHTSA defect investigations",
    license: "public domain",
    attribution: "National Highway Traffic Safety Administration, U.S. Department of Transportation",
    // "Public Domain U.S. Government" in the dataset's own licence field (data.transportation.gov,
    // b3rp-be92, "Investigations Data", read 2026-10-27), linked to usa.gov/government-works.
    // Used: the investigation's number, type, subject line, component, dates, the recall NHTSA
    // links to it, and a link to NHTSA's page for it. Approved by the owner on 2026-10-26.
    commercialOk: true,
    reviewedOn: "2026-10-27",
    notes: "defect investigations since 1975 into the vehicle makers lib/recalls.ts maps, shown with recalls; no key (batch 66)",
  },
  {
    id: 26,
    key: "fed_enforcement",
    name: "Federal Reserve enforcement actions",
    license: "public domain",
    attribution: "Board of Governors of the Federal Reserve System",
    // "Unless otherwise indicated, information on Board's website is in the public domain and may be
    // copied and distributed without permission. Please cite to the Board as the source of the
    // information." (federalreserve.gov/disclaimer.htm, read 2026-10-26). Used: each action's day,
    // the Board's words for it, the organisation it names, the day it ended, and a link to its
    // press release. Approved by the owner on 2026-10-26.
    commercialOk: true,
    reviewedOn: "2026-10-27",
    notes: "the Board's enforcement actions since 1989 against the banks lib/fedActions.ts maps; two keyless files, no key (batch 69)",
  },
  {
    id: 27,
    key: "sec_press",
    name: "SEC press releases",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // "Information presented on sec.gov is considered public information and may be copied or
    // further distributed by users of the web site without the SEC's permission. Please consider
    // appropriate citation to the SEC as the source." (sec.gov/about/privacy-information, "Website
    // Dissemination", read 2026-10-28). Used: the release's headline, day, number and a link to
    // it. Approved by the owner on 2026-10-29.
    commercialOk: true,
    reviewedOn: "2026-10-29",
    notes: "the newsroom's releases since 1997 whose headline makes a listed company the party (lib/secPress.ts); no key (batch 73)",
  },
  {
    id: 28,
    key: "sec_cases",
    name: "SEC litigation releases and administrative proceedings",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // The press releases' licence, on the same host: "Information presented on sec.gov is
    // considered public information and may be copied or further distributed by users of the web
    // site without the SEC's permission. Please consider appropriate citation to the SEC as the
    // source." (sec.gov/about/privacy-information, "Website Dissemination", read 2026-10-28). Used:
    // each row's caption, day, numbers and a link to it. Approved by the owner on 2026-11-01.
    commercialOk: true,
    reviewedOn: "2026-11-01",
    notes: "the SEC's two case listings since 1995, kept where a caption names a listed company as a defendant or respondent (lib/secCases.ts); no key (batch 83)",
  },
  {
    id: 29,
    key: "fed_press",
    name: "Federal Reserve Board press releases",
    license: "public domain",
    attribution: "Board of Governors of the Federal Reserve System",
    // The enforcement files' licence, on the same host, read again for this source: "Unless
    // otherwise indicated, information on Board's website is in the public domain and may be copied
    // and distributed without permission. Please cite to the Board as the source of the
    // information." (federalreserve.gov/disclaimer.htm, read 2026-11-01). Used: each release's
    // title, day, time, type and a link to it. Approved by the owner on 2026-11-01.
    commercialOk: true,
    reviewedOn: "2026-11-01",
    notes: "the Board's press releases since 2006, kept where an order's applicant or a policy release's subject is a listed company (lib/fedPress.ts); one keyless file, no key (batch 84)",
  },
  {
    id: 30,
    key: "cfpb",
    name: "CFPB enforcement actions",
    license: "public domain",
    attribution: "Consumer Financial Protection Bureau",
    // "Information created by the CFPB is in the public domain and you may reproduce, publish, or
    // otherwise use it without the Bureau's permission. Please consider appropriate citation to the
    // Bureau as the source." (consumerfinance.gov/privacy/website-privacy-policy/, "Legal notices",
    // read 2026-11-02 and again 2026-11-05). Used: each action's respondents, day, one-sentence
    // summary and a link to it. Approved by the owner on 2026-11-02.
    commercialOk: true,
    reviewedOn: "2026-11-05",
    notes: "the Bureau's enforcement actions since 2012, kept where the respondents named are a listed company or a unit it owned (lib/cfpb.ts); no key (batch 89)",
  },
  {
    id: 31,
    key: "epa_cases",
    name: "EPA civil enforcement cases",
    license: "public domain",
    attribution: "U.S. Environmental Protection Agency",
    // "Unless otherwise specified, all data produced by the U.S EPA is by default in the public
    // domain and is not subject to domestic copyright protection under 17 U.S.C. § 105." (EPA
    // Standard Open Data License, edg.epa.gov/EPA_Data_License.html, read 2026-11-05.) The
    // disclaimers page's note that commercial use of documents on EPA's sites "may be protected"
    // concerns documents; what is kept is the case file's fields and a link to EPA's case report.
    // Approved by the owner on 2026-11-05 with both texts in front of them.
    commercialOk: true,
    reviewedOn: "2026-11-05",
    notes: "EPA's civil enforcement cases from the 1970s, kept where a defendant is a listed company by the caption rule (lib/epaCases.ts); one keyless file a month (batch 95)",
  },
  {
    id: 32,
    key: "cpsc_recalls",
    name: "CPSC product recalls",
    license: "public domain",
    attribution: "U.S. Consumer Product Safety Commission",
    // The Commission's own recalls, a work of the U.S. Government, outside copyright by 17 U.S.C.
    // § 105; the federal data catalog lists the Recalls API under the usa.gov public-domain label
    // (docs/proposals/2026-10-22-news-sources.md #4). Not re-read 2026-11-05: cpsc.gov answered this
    // session 403 and the catalog's search 404; the service itself answered. Used: a recall's
    // title, day, hazard, units, the firms it names and a link to its notice, never its images.
    // Approved by the owner on 2026-11-05.
    commercialOk: true,
    reviewedOn: "2026-11-05",
    notes: "the Commission's consumer-product recalls from 1973, kept where a listed company made, imported, distributed or sold the product (lib/cpscRecalls.ts); one keyless answer a week (batch 96)",
  },
  {
    id: 33,
    key: "cftc",
    name: "CFTC enforcement actions",
    license: "public domain",
    attribution: "Commodity Futures Trading Commission",
    // "Government information at the CFTC website is in the public domain. Public domain
    // information may be freely distributed and copied, but it is requested that in any subsequent
    // use the CFTC be given appropriate acknowledgement." (www.cftc.gov/WebPolicy/index.htm,
    // "Copyright", read 2026-11-05.) Used: each action's title, day and link. Approved by the owner
    // on 2026-11-05.
    commercialOk: true,
    reviewedOn: "2026-11-05",
    notes: "the Commission's enforcement actions since 1995, kept where the title makes a listed company the party (lib/cftc.ts); no key (batch 97)",
  },
  {
    id: 34,
    key: "sec_digest",
    name: "SEC News Digest",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // "Information presented on sec.gov is considered public information and may be copied or
    // further distributed by users of the web site without the SEC's permission. Please consider
    // appropriate citation to the SEC as the source." (www.sec.gov/about/privacy-information,
    // re-read 2026-11-02, docs/proposals/2026-11-02-proposals.md #1.) Used: each entry's party,
    // section, day, its line of the issue and a link to the issue's PDF; the PDFs are not kept.
    // Approved by the owner on 2026-11-02 (the source) and 2026-11-06 (step 2).
    commercialOk: true,
    reviewedOn: "2026-11-06",
    notes: "the SEC's daily summary of 1956–1993, kept where an entry's party is a listed company under the name its EDGAR record had that day (lib/secDigest.ts); no key (batch 102)",
  },
  {
    id: 35,
    key: "fda_approvals",
    name: "FDA new-drug approvals",
    license: "public domain",
    attribution: "U.S. Food and Drug Administration",
    // "Unless otherwise noted, the contents of the FDA website (www.fda.gov) — both text and
    // graphics — are not copyrighted. They are in the public domain and may be republished,
    // reprinted and otherwise used freely by anyone without the need to obtain permission from
    // FDA." (www.fda.gov/about-fda/about-website/website-policies, read 2026-11-06.) Used: each
    // approval's day, names, applicant, application, indication and review, and a link to
    // Drugs@FDA. Approved by the owner on 2026-11-06.
    commercialOk: true,
    reviewedOn: "2026-11-06",
    notes: "CDER's new molecular entities and new biologics since 1985, kept where the applicant is a listed company, its firm or a unit it then owned (lib/fdaApprovals.ts); one committed workbook a year, no key (batch 105)",
  },
  {
    id: 36,
    key: "fda_supplements",
    name: "FDA efficacy supplements",
    license: "public domain (CC0 1.0)",
    attribution: "U.S. Food and Drug Administration (Drugs@FDA, via openFDA)",
    // "unless otherwise noted, the content, data, documentation, code, and related materials on
    // openFDA is public domain and made available with a Creative Commons CC0 1.0 Universal
    // dedication. … You can copy, modify, distribute and perform the work, even for commercial
    // purposes, all without asking permission." (open.fda.gov/license, "Data Licensing", last
    // modified May 27, 2014, read 2026-11-07.) Used: each efficacy supplement's number, day, review
    // and orphan mark, the application's sponsor today, and a link to the letter Drugs@FDA lists.
    // Approved by the owner on 2026-11-07 (docs/proposals/2026-11-07-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-07",
    notes: "the approved efficacy supplements of the compilation's drugs, kept where the drug never left the company that held it on the day (lib/fdaSupplements.ts); one committed file a month, no key (batch 115)",
  },
  {
    id: 37,
    key: "fra_accidents",
    name: "FRA railroad accident reports",
    license: "public domain",
    attribution: "Federal Railroad Administration, U.S. Department of Transportation",
    // "Public Domain U.S. Government" in the dataset's own licence field, linked to
    // usa.gov/government-works (data.transportation.gov, 85tf-25kj, "Rail Equipment Accident/Incident
    // Data (Form 54)", /api/views/85tf-25kj.json read 2026-11-09), the label NHTSA's recalls carry.
    // Used: each report's railroad, accident number, day, type, place, the people killed, injured and
    // evacuated, the cars that released hazardous material, the damage, the railroad's cause code and
    // a link to FRA's readout of the report. Approved by the owner on 2026-11-09
    // (docs/proposals/2026-11-09-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-09",
    notes: "railroad accidents since 1975 with a death, an evacuation or $5,000,000 of damage, for the railroads lib/railAccidents.ts maps, each between its owner's days; no key (batch 127)",
  },
  {
    id: 38,
    key: "msha_accidents",
    name: "MSHA mine accident reports",
    license: "public domain",
    attribution: "Mine Safety and Health Administration, U.S. Department of Labor",
    // The Labor Department's terms (www.dol.gov/general/aboutdol/copyright, read 2026-11-10):
    // "Materials created by the federal government are generally part of the public domain and may be
    // used, reproduced and distributed without permission", but "may not be used in a manner that
    // implies any affiliation or endorsement by the DOL"; credited "to the U.S. Department of Labor";
    // its seals and logos are not used. Used: each fatal accident's mine, day, time, dead, the
    // contractor's share, MSHA's classification, accident type and narrative, and the mine's present
    // name, place and operator from the Mines file. Approved by the owner on 2026-11-10, after this
    // licence was read (docs/proposals/2026-11-09b-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-10",
    notes: "deaths at mines since 2000, for the controllers lib/mineAccidents.ts maps, each between its company's days; MSHA's two open-data zips read once a week for every company, no key (batch 134)",
  },
  {
    id: 39,
    key: "fda_warning_letters",
    name: "FDA warning letters",
    license: "public domain",
    attribution: "U.S. Food and Drug Administration",
    // "Unless otherwise noted, the contents of the FDA website (www.fda.gov) — both text and
    // graphics — are not copyrighted. They are in the public domain and may be republished,
    // reprinted and otherwise used freely by anyone without the need to obtain permission from
    // FDA. Credit to the U.S. Food and Drug Administration as the source is appreciated but not
    // required." (www.fda.gov/about-fda/about-website/website-policies, read 2026-11-11.) Used: each
    // letter's addressee, issue and posting days, issuing office, subject, close-out day and a link to
    // the letter's page; the letters' text is not kept. Approved by the owner on 2026-11-11
    // (docs/proposals/2026-11-11-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-11",
    notes: "the FDA's warning letters since 2021, kept where the addressee is a listed company on the issue day by the approvals' rule or the letters' hand list (lib/fdaWarningLetters.ts); the whole list read once a week for every company, no key (batch 140)",
  },
  {
    id: 40,
    key: "fda_device_recalls",
    name: "FDA device recalls before the enforcement reports",
    license: "public domain (CC0 1.0)",
    attribution: "U.S. Food and Drug Administration (openFDA)",
    // open.fda.gov/license, read 2026-11-11: "unless otherwise noted, the content, data,
    // documentation, code, and related materials on openFDA is public domain and made available with
    // a Creative Commons CC0 1.0 Universal dedication… You can copy, modify, distribute and perform
    // the work, even for commercial purposes, all without asking permission." The class comes from the
    // FDA's recall-database page on www.accessdata.fda.gov, whose contents the FDA's website policies
    // call "not copyrighted" (as fda_warning_letters quotes). Used: the recall's day, class, product
    // name, reason and a link to its page. Approved by the owner on 2026-11-12
    // (docs/proposals/2026-11-11b-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-12",
    notes: "Class I and II device recalls of 2000 to mid-2012, before the reports, for the firms lib/fdaRecalls.ts maps (lib/fdaDeviceRecalls.ts); openFDA's device recall file and each recall's class read once from the FDA's recall database, no key (batch 144)",
  },
  {
    id: 41,
    key: "eeoc_press",
    name: "EEOC press releases",
    license: "public domain (17 U.S.C. § 105)",
    attribution: "U.S. Equal Employment Opportunity Commission",
    // The site states no licence. Its disclaimer (www.eeoc.gov, read 2026-11-11 and 2026-11-15):
    // "Reference herein to any specific commercial products, process, or service by trade name,
    // trademark, manufacturer, or otherwise, does not constitute or imply its endorsement,
    // recommendation, or favoring by the United States Government… and shall not be used for
    // advertising or product endorsement purposes." The releases are the Commission's own work, 17
    // U.S.C. § 105, usable under the owner's ruling of 2026-11-12 where a federal site states no
    // licence. Used: each release's title, day, first lines and a link; credited to the EEOC, implying
    // no endorsement. Approved by the owner on 2026-11-15 (docs/proposals/2026-11-15-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-15",
    notes: "the Commission's suits and settlements since 1994, kept where the title makes a listed company the party by the Justice rule or the Commission's own shapes (lib/eeoc.ts); the newsroom listing read whole once a year and its newest page daily for every company, no key (batch 152)",
  },
  {
    id: 42,
    key: "occ_actions",
    name: "OCC enforcement actions",
    license: "public domain (17 U.S.C. § 105)",
    attribution: "Office of the Comptroller of the Currency",
    // The OCC's enforcement pages and its web privacy policy (occ.gov/about/policies/
    // web-privacy-policy.html, read 2026-11-15) state no licence and no copyright terms. The orders
    // are a federal agency's own work, 17 U.S.C. § 105, usable under the owner's ruling of 2026-11-12
    // where a federal site states no licence. Used: each action's day, kind, amount, subject matters,
    // order number, the day it ended, the bank's name and a link to its document. Approved by the
    // owner on 2026-11-15 (docs/proposals/2026-11-15-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-15",
    notes: "the OCC's orders against national banks since 1987, kept where the bank is a listed company's by the caption rule and the release map (lib/occActions.ts); the search page's own API, every institution action in one keyless answer, read once a process (batch 153); with the OTS's orders of 1989–2011 from the archive the OCC keeps, one workbook read once and committed (lib/otsOrders.ts, batch 154)",
  },
  {
    id: 43,
    key: "dol_taa",
    name: "Labor Department trade adjustment certifications",
    license: "public domain",
    attribution: "U.S. Department of Labor",
    // The Labor Department's terms (www.dol.gov/general/aboutdol/copyright, read 2026-11-10 for MSHA,
    // source 38; www.dol.gov refused this container on 2026-11-18): "Materials created by the federal
    // government are generally part of the public domain and may be used, reproduced and distributed
    // without permission", credited "to the U.S. Department of Labor", never "in a manner that implies
    // any affiliation or endorsement by the DOL". The open-data portal's catalog and its download state
    // none of their own, and the zip asks no key. Used: each certification's petition number, firm,
    // division, town, product or service, day, the day separations are covered from and the
    // Department's worker estimate. Approved by the owner on 2026-11-18 (docs/proposals/2026-11-18-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-18",
    notes: "the Department's certifications of 1975–2022 that a named plant's or office's job losses came from foreign trade, kept where the firm is a listed company's by the caption rule, the release map and its units (lib/taaPetitions.ts); one keyless zip read once and committed, no petition being decided after 2022-06-30 (batch 159)",
  },
  {
    id: 44,
    key: "nlrb_decisions",
    name: "NLRB Board decisions",
    license: "public domain (17 U.S.C. § 105)",
    attribution: "National Labor Relations Board",
    // The NLRB's site policies (www.nlrb.gov/site-policies, read 2026-11-18) state no licence or copyright
    // terms. The decisions are a federal agency's own work, 17 U.S.C. § 105, usable under the owner's ruling of
    // 2026-11-12 where a federal site states no licence. The page states a disclaimer ("the information
    // available on this web site may not reflect official positions of the NLRB") and a bulk-data policy:
    // bulk extractions "between 11pm EST – 6am EST", no more than 5 concurrent requests or 20 per 200 ms,
    // which the walk keeps (lib/ingest/nlrbWalk.ts). Used: each decision's day, citation, case name, case
    // number and a link to the decision. Approved by the owner on 2026-11-18 (docs/proposals/2026-11-18-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-18",
    notes: "the Board's decisions in the company's own cases, unfair labor practice and representation cases, kept where the caption names a listed company by EPA's form of the caption rule, the release map and the units lists (lib/nlrbDecisions.ts); the decision listing, read whole once a year at night and its newest page daily for every company, no key (batch 161)",
  },
  {
    id: 45,
    key: "hsr_early",
    name: "FTC early terminations of the merger waiting period",
    license: "public domain",
    attribution: "Federal Trade Commission",
    // The notices are the FTC's and the Justice Department's own work, printed in the Federal Register,
    // which this registry records as public domain (source 5). They are read from the Government Publishing
    // Office's copy on govinfo, whose policies page (www.govinfo.gov/about/policies, read 2026-11-22)
    // states: "Copyright protection under this title is not available for any work of the United States
    // Government … public documents can generally be reprinted without legal restriction", and asks that
    // "customary credit should be given to the Government department or agency which prepared the
    // material". Its robots.txt leaves /content/ open; no key is asked. Used: each grant's transaction
    // number, the day the waiting period was ended, the parties as the notice names them, and the notice's
    // number, day and link. Approved by the owner on 2026-11-22 (docs/proposals/2026-11-22-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the antitrust agencies' grants of early termination of the Hart-Scott-Rodino waiting period, 1994 on, kept where the acquiring person, the acquired person or an acquired entity is a listed company by the caption rule and the release map (lib/hsrEarly.ts); the Federal Register's notices read monthly from govinfo and committed, no key (batch 166)",
  },
  {
    id: 46,
    key: "itc_337",
    name: "ITC Section 337 investigations",
    license: "public domain",
    attribution: "U.S. International Trade Commission",
    // The notices are the Commission's own work, printed in the Federal Register, which this registry
    // records as public domain (source 5), and read from govinfo, whose policies page (read 2026-11-22, as
    // for source 45) states that "Copyright protection under this title is not available for any work of the
    // United States Government" and asks that "customary credit should be given to the Government department
    // or agency which prepared the material". No key is asked. Used: each investigation's number, products,
    // complainants and respondents as the notice of institution names them, its outcome as the Commission's
    // later notices state it, and the notices' numbers, days and links. Approved by the owner on 2026-11-22
    // (docs/proposals/2026-11-22-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the ITC's Section 337 investigations of imports said to infringe a patent or trademark, 1995 on, kept where a complainant or a respondent is a listed company by the merger notices' rule (lib/itc337.ts); instituted and decided on the merits, each on its day; the Federal Register's notices read monthly from govinfo and committed, no key (batch 167)",
  },
  {
    id: 47,
    key: "fda_history",
    name: "FDA press releases and talk papers, 1962–2014",
    license: "public domain (CC0 1.0)",
    attribution: "U.S. Food and Drug Administration (openFDA)",
    // open.fda.gov/license, read 2026-11-11 for source 40 and again 2026-11-22: "unless otherwise noted, the
    // content, data, documentation, code, and related materials on openFDA is public domain and made available
    // with a Creative Commons CC0 1.0 Universal dedication… You can copy, modify, distribute and perform the
    // work, even for commercial purposes, all without asking permission." The historical documents file is
    // openFDA's own download, keyless, and its header points to those terms and warns "Do not rely on openFDA to
    // make decisions regarding medical care… you should assume all results are unvalidated." Used: each
    // document's kind, day, lead and the sentence naming the company, as the OCR text gives them. Approved by
    // the owner on 2026-11-22 (docs/proposals/2026-11-22-proposals.md #3).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the FDA's own press releases and talk papers of 1962–2014, kept where one names a listed company and at most one other by the prose rule, each kept row read by hand once (lib/fdaHistory.ts); a release of an approval's day joins that approval's row; openFDA's historical documents file read once and committed, no key (batch 169)",
  },
  {
    id: 48,
    key: "fda_clearances",
    name: "FDA 510(k) clearances and De Novo grants",
    license: "public domain (CC0 1.0)",
    attribution: "U.S. Food and Drug Administration (openFDA)",
    // open.fda.gov/license, as recorded for sources 40 and 47 (read 2026-11-22): "unless otherwise noted, the
    // content, data, documentation, code, and related materials on openFDA is public domain and made available
    // with a Creative Commons CC0 1.0 Universal dedication… You can copy, modify, distribute and perform the work,
    // even for commercial purposes, all without asking permission." The device/510k file is openFDA's own keyless
    // download; its header points to those terms and warns "Do not rely on openFDA to make decisions regarding
    // medical care… you should assume all results are unvalidated." Used: each decision's number, day, applicant,
    // device name, product code and decision code, and a link to the FDA's own page of it. Approved by the owner on
    // 2026-11-22 (docs/proposals/2026-11-22b-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the FDA's 510(k) clearances and De Novo grants of 1976 on, kept where the applicant is a listed company on the decision's day by the approvals' rule, the namesakes and the units' names before their purchase read by hand (lib/fdaClearances.ts); one row a company a month, a De Novo grant its own; openFDA's device/510k file streamed monthly and committed, no key (batch 172)",
  },
  {
    id: 49,
    key: "fed_h2",
    name: "Federal Reserve H.2 actions on applications",
    license: "public domain",
    attribution: "Board of Governors of the Federal Reserve System",
    // The Board's own release, on the host whose notice this registry records for sources 26 and 29, read again
    // on 2026-11-22 (federalreserve.gov/disclaimer.htm): "Unless otherwise indicated, information on Board's
    // website is in the public domain and may be copied and distributed without permission. Please cite to the
    // Board as the source of the information." The site serves no robots.txt (404) and asks no key. Used: each
    // action's day, outcome, category, the Reserve Bank or Board office that took it, its text as the weekly
    // release prints it, and a link to the week's release. Approved by the owner on 2026-11-22
    // (docs/proposals/2026-11-22b-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the Federal Reserve's actions on bank holding company, merger, change-in-control and financial holding company applications, 1996 on, from the Board's weekly H.2 release, kept where an applicant or a company acquired is a listed company by the merger notices' rule, the namesakes read by hand by city (lib/fedH2.ts); routine actions make no row; a Board action joins the Board's own release of its day; the week's PDF read once and committed, no key (batch 173)",
  },
  {
    id: 50,
    key: "eu_mergers",
    name: "European Commission merger notifications",
    license: "© European Union, reuse permitted (Decision 2011/833/EU)",
    attribution: "© European Union, https://eur-lex.europa.eu",
    // EUR-Lex's legal notice, read 2026-11-22 (eur-lex.europa.eu/content/legal-notice/legal-notice.html): "Copyright
    // notice © European Union, 1998-2026 The Commission's document reuse policy is based on Decision 2011/833/EU. Unless
    // otherwise specified, you can re-use the legal documents published in EUR-Lex for commercial or non-commercial
    // purposes." The notices are the Official Journal's, listed by the Publications Office's SPARQL endpoint and read
    // from its document store, CELLAR, whose robots.txt (op.europa.eu) allows them; no key. Used: each notification's
    // case number, title, publication day, the day the Commission received it, its first paragraph's parties as the
    // notice names them, the publication day of its notice of non-opposition, and a link to the notice at EUR-Lex.
    // Approved by the owner on 2026-11-22 (docs/proposals/2026-11-22b-proposals.md #3).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the European Commission's merger notifications under the EU Merger Regulation, 1990 on, from the Official Journal, kept where a party the notice's first paragraph names in full is a listed company by the merger notices' rule (lib/euMergers.ts); one row a company a day on the day the Commission received it, the first-phase clearance a line on it; the Publications Office's SPARQL list and CELLAR's texts read monthly and committed, no key (batch 174)",
  },
  {
    id: 51,
    key: "supreme_court",
    name: "Supreme Court decisions",
    license: "public domain",
    attribution: "Supreme Court of the United States",
    // The decisions are the Court's own, a work of the United States Government, read from the Government Publishing
    // Office's U.S. Reports on govinfo, whose policies page (www.govinfo.gov/about/policies, as recorded for sources 45
    // and 46) states that "Copyright protection under this title is not available for any work of the United States
    // Government … public documents can generally be reprinted without legal restriction" and asks that "customary credit
    // should be given to the Government department or agency which prepared the material"; its robots.txt leaves
    // /metadata/ and /content/ open. After the bound volumes, the Court's own slip-opinion lists, whose site
    // (www.supremecourt.gov/policies/web_policies_and_notices.aspx, read 2026-11-22) states no licence for its own pages,
    // speaking only of the copyrighted materials of the sites it links to; its robots.txt allows /opinions/ with a 1 s
    // crawl delay. No key. Used: each case's name, citation, day, disposition, kind, how it came to the Court and its
    // docket number, as the volume's record, the list or the case's PDF give them, and links to the case. Approved by the
    // owner on 2026-11-22 (docs/proposals/2026-11-22c-proposals.md #1).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the Supreme Court of the United States's decisions, 1962 on: the U.S. Reports volumes 368 on from govinfo and the Court's slip-opinion lists from the 2018 term, kept where a party the case's name gives is a listed company by the merger notices' rule with a legal word or a name of two words or more (lib/supremeCourt.ts); one row a company a day, its disposition and side; read monthly and committed, no key (batch 176)",
  },
  {
    id: 52,
    key: "eu_antitrust",
    name: "European Commission competition decisions",
    license: "© European Union, reuse permitted (Decision 2011/833/EU)",
    attribution: "© European Union, https://eur-lex.europa.eu",
    // EUR-Lex's legal notice, as recorded for source 50 (read 2026-11-22): "The Commission's document reuse policy is based
    // on Decision 2011/833/EU. Unless otherwise specified, you can re-use the legal documents published in EUR-Lex for
    // commercial or non-commercial purposes." The decisions and notices are the Official Journal's, listed by the
    // Publications Office's SPARQL endpoint and read from its document store, CELLAR, as for source 50; no key. Used: each
    // antitrust decision's title, day, case number, its addressees as its own passages name them and the fines its text
    // states, each State aid notice's or decision's title, day, case number and beneficiary, and links to EUR-Lex.
    // Approved by the owner on 2026-11-22 (docs/proposals/2026-11-22c-proposals.md #2).
    commercialOk: true,
    reviewedOn: "2026-11-22",
    notes: "the European Commission's antitrust and cartel decisions, 1973 on, kept where an addressee its text names is a listed company by the merger notices' rule, with the fines it states, and its State aid notices and decisions whose title names a listed company as the beneficiary (lib/euAntitrust.ts); one row a company a day; the Publications Office's lists and CELLAR's texts read monthly and committed, no key (batch 177)",
  },
  {
    id: 53,
    key: "inst_13f",
    name: "SEC Form 13F holdings changes",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // sec.gov's dissemination notice, as for source 31: "Information presented on sec.gov is considered public information
    // and may be copied or further distributed by users of the web site without the SEC's permission. Please consider
    // appropriate citation to the SEC as the source." The Form 13F data sets, the fails-to-deliver files and the XBRL
    // frames are the SEC's own work (17 U.S.C. § 105), with no key. Used: each manager's name and its shares of a page's
    // security in two quarters' reports, the change, the filing's day and a link to it. Approved by the owner on
    // 2026-11-24 (13F, N-PORT and insider trades; "one row per quarter naming the biggest buyers and sellers, plus a
    // separate row for any single holder whose change equals 1% or more of the company's shares").
    commercialOk: true,
    reviewedOn: "2026-11-24",
    notes: "big investors' quarterly holdings changes in a listed security from the SEC's Form 13F data sets, 2013 on: a summary row each quarter naming the three biggest buyers and sellers, and a row for each manager whose change equals 1% or more of the company's shares (lib/instHoldings.ts), by the ticker the security's CUSIP has (lib/cusipMap.ts); read monthly and committed, no key (batch 179)",
  },
  {
    id: 54,
    key: "fund_nport",
    name: "SEC Form N-PORT fund holdings changes",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // sec.gov's dissemination notice, as for sources 31 and 53. The Form N-PORT data sets are the SEC's own work (17 U.S.C.
    // § 105), with no key, and hold only the reports the SEC makes public. Used: each fund's name, its shares of a security
    // and their stated value in two of its reports, the change, the filing's day and a link to it. Approved by the owner
    // on 2026-11-24 with source 53 ("Mutual funds and ETFs, N-PORT").
    commercialOk: true,
    reviewedOn: "2026-11-24",
    notes: "mutual funds' and ETFs' holdings changes from the SEC's Form N-PORT data sets, 2019 on: on a fund's page, a row for each of its reports with a purchase or sale of half a percent of its net assets or more, naming its three biggest each way; on a company's page, a row for each fund whose change equals 1% or more of the company's shares (lib/fundHoldings.ts); read quarterly and committed, no key (batch 180)",
  },
  {
    id: 55,
    key: "insider_trades",
    name: "SEC Forms 4 and 5 insider trades",
    license: "public domain",
    attribution: "U.S. Securities and Exchange Commission",
    // sec.gov's dissemination notice, as for sources 31, 53 and 54. The insider transactions data sets are the SEC's own
    // work (17 U.S.C. § 105), with no key. Used: each reporting owner's name, relationship and title as filed, the shares,
    // price and day of each open-market purchase or sale, the filing's day and a link to it. Approved by the owner on
    // 2026-11-24 ("Insider trades, Form 4"), reversing the call of 2026-10-18 to leave insider forms out.
    commercialOk: true,
    reviewedOn: "2026-11-24",
    notes: "officers', directors' and 10% owners' open-market purchases (code P) and sales (code S) of the company's shares from the SEC's insider transactions data sets (Forms 4 and 5), 2006 on: one row a company a filing day naming each insider, a day's trades together worth $1 million or more (the owner's call of 2026-11-24, batch 182), grants, exercises, tax withholding and gifts left out (lib/insiderTrades.ts); read quarterly and committed, no key (batch 181)",
  },
  {
    id: 56,
    key: "eu_courts",
    name: "Court of Justice of the European Union judgments",
    license: "© European Union, reproduction permitted with the source acknowledged",
    attribution: "Court of Justice of the European Union",
    // The Court's copyright page (curia.europa.eu, read 2026-11-22 by the scout): "The original content on this website is
    // copyright of the European Union. Editorial content and the case-law can be reproduced provided the source is
    // acknowledged … You may reproduce the judicial decisions found in the case-law database." It states no restriction
    // to non-commercial use. The titles and the Official Journal's notices are listed by the Publications Office's SPARQL
    // endpoint and read from CELLAR, under EUR-Lex's legal notice as for sources 50 and 52; no key. Used: each judgment's
    // court, day, case numbers, the parties and subject words its title gives, its operative part, and links to EUR-Lex.
    // Approved by the owner on 2026-11-22 (docs/proposals/2026-11-22c-proposals.md #3), with call (a).
    commercialOk: true,
    reviewedOn: "2026-11-24",
    notes: "the EU courts' judgments, 1954 on (the Court of Justice's and the General Court's), kept where a party the title names is a listed company by the merger notices' rule, trade mark and design cases against the EU's IP office and staff cases left out (lib/euCourts.ts); one row a company a day, with the court's operative part; the Publications Office's lists and CELLAR's texts read monthly and committed, no key (batch 183)",
  },
];

const SOURCE_ID = new Map(SOURCES.map((s) => [s.key, s.id]));

export async function ensureSources(client: PoolClient): Promise<void> {
  for (const s of SOURCES) {
    await client.query(
      `INSERT INTO sources (id, key, name, license, attribution, commercial_ok, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO UPDATE
          SET name = EXCLUDED.name, license = EXCLUDED.license,
              attribution = EXCLUDED.attribution,
              commercial_ok = EXCLUDED.commercial_ok, notes = EXCLUDED.notes`,
      [s.id, s.key, s.name, s.license, s.attribution, s.commercialOk, s.notes ?? null]
    );
  }
}

/** Keys whose terms bar commercial use, derived from SOURCES so there is one registry, not two. */
const NON_COMMERCIAL: ReadonlySet<SourceKey> = new Set(
  SOURCES.filter((s) => !s.commercialOk).map((s) => s.key)
);

/**
 * The sources the ingest path is allowed to reach, i.e. the ones we may write into the shared
 * corpus. This is `assertCommercialOk` as a set rather than a throw, so a check can assert the
 * rule statically instead of waiting for a runtime refusal — see `scripts/check-wiring.ts`.
 *
 * A non-commercial source is not merely gated by `COMMERCIAL_MODE` on the ingest path: ingesting
 * is republishing, so it is barred outright.
 */
export const INGESTABLE_SOURCES: ReadonlySet<SourceKey> = new Set(
  SOURCES.filter((s) => s.commercialOk).map((s) => s.key)
);

/**
 * Set `COMMERCIAL_MODE=true` in any environment someone other than the owner can load — a
 * private preview included — before the first such visit (D22, applied 2026-10-19). The site is
 * ad-supported by design, so it is commercial from its first outside visitor, not its first ad.
 * See the pre-release feed gate in docs/MASTER-CHECKLIST.md.
 */
export function commercialMode(): boolean {
  return process.env.COMMERCIAL_MODE === "true";
}

/**
 * The API key for a source, or null when the adapter must not run.
 *
 * `assertCommercialOk` below guards the ingest worker; this guards the adapters themselves,
 * wherever they are called from. When it was written the page path called the eight keyed
 * adapters on every view. Since the scheduler cut-over pages read only the database, and today
 * nothing on the ingest or page path calls them either: they are reached by the feed
 * diagnostics (`scripts/check-feeds.ts`) alone, and `scripts/check-wiring.ts` records why each
 * stays off (NC-035). The gate stays, so that wiring one up later cannot skip the licence check.
 *
 * Returning null rather than throwing is deliberate — it is the same signal as "no key
 * configured", which every adapter already degrades from cleanly, so switching the flag on can
 * empty a feed but can never break a page.
 */
export function licensedKey(envVar: string, source: SourceKey): string | null {
  if (commercialMode() && NON_COMMERCIAL.has(source)) return null;
  return process.env[envVar] || null;
}

/** Why an adapter is sitting out, for the CLI feed report — null when it should run. */
export function skipReason(envVar: string, source: SourceKey): string | null {
  if (commercialMode() && NON_COMMERCIAL.has(source)) {
    return "blocked by COMMERCIAL_MODE (source is not licensed for commercial use)";
  }
  return process.env[envVar] ? null : `no ${envVar} set`;
}

/**
 * Refuse to ingest from a source whose terms bar commercial use.
 *
 * A source the `sources` table has never heard of is a refusal, not a pass. This used to read
 * `if (rows[0] && !rows[0].commercial_ok)`, so on a database where nothing had ever called
 * `ensureSources` the lookup returned no row, the condition was false, and every source ingested
 * with the licence check silently permitting it — including the eight flagged `commercialOk:
 * false` above. No migration seeds this table, and the scheduled refresh path did not seed it
 * either, so "no row" was the *normal* state of a fresh production database rather than an
 * exotic one. A gate that answers "fine" for a source it cannot find is not defence in depth.
 */
export async function assertCommercialOk(client: PoolClient, key: SourceKey): Promise<void> {
  const { rows } = await client.query<{ commercial_ok: boolean }>(
    "SELECT commercial_ok FROM sources WHERE key = $1",
    [key]
  );
  if (!rows[0]) {
    throw new Error(
      `source ${key} is not in the sources registry — ingest refused. ` +
        `Call ensureSources() before ingesting.`
    );
  }
  if (!rows[0].commercial_ok) {
    throw new Error(`source ${key} is not licensed for commercial use — ingest refused`);
  }
}

/**
 * When each source was last asked about this subject, for the per-source refresh windows.
 *
 * Only successful-ish attempts count as "asked": an `error` row means we never got an answer,
 * and treating that as a fresh fetch would silence a broken feed for hours.
 *
 * Lives here rather than in `lib/store/read.ts` because its caller is `scripts/ingest.ts`, and
 * that module memoises with React's `cache` — importing it from a plain node script throws on
 * load. Page reads and ingest reads are different worlds; this one belongs to ingest.
 */
export async function loadLastFetched(
  client: PoolClient,
  subjectId: number
): Promise<Map<SourceKey, Date>> {
  const { rows } = await client.query<{ key: SourceKey; fetched_at: Date }>(
    `SELECT DISTINCT ON (s.key) s.key, f.fetched_at
       FROM source_fetches f
       JOIN sources s ON s.id = f.source_id
      WHERE f.subject_id = $1 AND f.outcome IN ('ok','empty')
      ORDER BY s.key, f.fetched_at DESC`,
    [subjectId]
  );
  return new Map(rows.map((r) => [r.key, r.fetched_at]));
}

/**
 * True when the last attempt at this source failed recently, so we shouldn't ask again.
 * Covers `error` as well as `throttled`: a rate-limited host often stops answering
 * altogether (GDELT returns 429 and then drops the connection), and retrying a source
 * that is actively refusing us just deepens the ban.
 */
export async function shouldBackOff(
  client: PoolClient,
  sourceKey: SourceKey,
  subjectId: number,
  minutes: number
): Promise<FetchOutcome | null> {
  /**
   * A throttle is the whole source's, not one subject's: GDELT and LoC rate-limit by IP. Looked
   * up per subject alone, one throttled run kept asking for every subject after it — about 600
   * requests into an active GDELT ban per hourly run (NC-143). So the source's latest attempt,
   * whichever subject it was for, decides first: throttled means everyone waits out the window,
   * and the first subject after it is the probe that finds out whether the ban has lifted. An
   * `error` stays per subject — one bad query is not the host refusing us.
   */
  const { rows } = await client.query<{ mine: FetchOutcome | null; latest: FetchOutcome | null }>(
    `SELECT (SELECT outcome FROM source_fetches
              WHERE source_id = $1 AND subject_id = $2
                AND fetched_at > now() - ($3 || ' minutes')::interval
              ORDER BY fetched_at DESC LIMIT 1) AS mine,
            (SELECT outcome FROM source_fetches
              WHERE source_id = $1
                AND fetched_at > now() - ($3 || ' minutes')::interval
              ORDER BY fetched_at DESC LIMIT 1) AS latest`,
    [SOURCE_ID.get(sourceKey), subjectId, String(minutes)]
  );
  if (rows[0]?.latest === "throttled") return "throttled";
  const mine = rows[0]?.mine;
  return mine === "throttled" || mine === "error" ? mine : null;
}

export async function logFetch(
  client: PoolClient,
  sourceKey: SourceKey,
  subjectId: number,
  query: string,
  outcome: FetchOutcome,
  eventCount: number,
  httpStatus?: number,
  detail?: string
): Promise<void> {
  await client.query(
    `INSERT INTO source_fetches
       (source_id, subject_id, query, outcome, event_count, http_status, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      SOURCE_ID.get(sourceKey),
      subjectId,
      query,
      outcome,
      eventCount,
      httpStatus ?? null,
      detail ?? null,
    ]
  );
}

export async function upsertSubject(
  client: PoolClient,
  s: {
    kind: "topic" | "company" | "industry";
    slug: string;
    displayName: string;
    ticker?: string;
    cik?: string;
    sic?: string | null;
    wikipediaTitle?: string;
    summary?: string | null;
    siteDomain?: string | null;
    firstEventOn?: string | null;
  }
): Promise<number> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO subjects
       (kind, slug, display_name, ticker, cik, sic, wikipedia_title, summary,
        site_domain, first_event_on, refreshed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
     ON CONFLICT (slug) DO UPDATE
        SET display_name    = EXCLUDED.display_name,
            sic             = COALESCE(EXCLUDED.sic, subjects.sic),
            wikipedia_title = COALESCE(EXCLUDED.wikipedia_title, subjects.wikipedia_title),
            summary         = COALESCE(EXCLUDED.summary, subjects.summary),
            site_domain     = COALESCE(EXCLUDED.site_domain, subjects.site_domain),
            first_event_on  = LEAST(
              COALESCE(EXCLUDED.first_event_on, subjects.first_event_on),
              COALESCE(subjects.first_event_on, EXCLUDED.first_event_on)),
            refreshed_at    = now()
     RETURNING id`,
    [
      s.kind,
      s.slug.toLowerCase(),
      s.displayName,
      s.ticker ?? null,
      s.cik ?? null,
      s.sic ?? null,
      s.wikipediaTitle ?? null,
      s.summary ?? null,
      s.siteDomain ?? null,
      s.firstEventOn ?? null,
    ]
  );
  return Number(rows[0].id);
}

/**
 * Find-or-create a topic subject **by the article it resolves to**, not by what the
 * visitor typed. "electric car" and "electric cars" both land on Electric car, so they
 * must share one subject; the typed strings become aliases so every URL still resolves.
 *
 * Keying on the search string instead is what produced duplicate subjects holding
 * identical events.
 */
export async function upsertTopicSubject(
  client: PoolClient,
  s: {
    searchTerm: string;
    wikipediaTitle: string;
    displayName: string;
    summary?: string | null;
    firstEventOn?: string | null;
    /**
     * The slug to mint a new subject under, when it should not be the typed words — the paths
     * that mint from what a visitor typed pass the article's name (NC-157). Taken only if no
     * other subject holds it; otherwise the typed slug, as before.
     */
    canonicalSlug?: string;
  }
): Promise<number> {
  const slug = s.searchTerm.toLowerCase();

  const existing = await client.query<{ id: string }>(
    `SELECT id FROM subjects WHERE kind = 'topic' AND wikipedia_title = $1 LIMIT 1`,
    [s.wikipediaTitle]
  );

  let id: number;
  if (existing.rows[0]) {
    id = Number(existing.rows[0].id);
    await client.query(
      `UPDATE subjects
          SET display_name   = $2,
              summary        = COALESCE($3, summary),
              first_event_on = LEAST(COALESCE($4::date, first_event_on),
                                     COALESCE(first_event_on, $4::date)),
              refreshed_at   = now()
        WHERE id = $1`,
      [id, s.displayName, s.summary ?? null, s.firstEventOn ?? null]
    );
  } else {
    // A slug another subject holds would make the upsert below update *that* subject.
    let mintAs = slug;
    if (s.canonicalSlug && s.canonicalSlug !== slug) {
      const taken = await client.query(`SELECT 1 FROM subjects WHERE slug = $1`, [s.canonicalSlug]);
      if (!taken.rows.length) mintAs = s.canonicalSlug;
    }
    id = await upsertSubject(client, {
      kind: "topic",
      slug: mintAs,
      displayName: s.displayName,
      wikipediaTitle: s.wikipediaTitle,
      summary: s.summary,
      firstEventOn: s.firstEventOn,
    });
  }

  // record the phrasing that was searched, so /topic/<that> keeps resolving
  await client.query(
    `INSERT INTO subject_aliases (subject_id, alias) VALUES ($1,$2)
     ON CONFLICT DO NOTHING`,
    [id, slug]
  );
  return id;
}

/**
 * Create (or find) the industry a company belongs to and record the membership.
 * Industries are ordinary subjects, so they get timelines, syntheses and relevance
 * scoring for free — an industry-level event simply links to the industry subject.
 */
/**
 * Group subjects that share a role rather than a SIC code.
 *
 * Crypto has no SIC code and never will, but the grouping question is the same one the industry
 * graph already answers: *what else is like this, and did the same thing happen to all of them?*
 * A stablecoin sector page puts every issuer's supply moves on one axis, which is where a
 * redemption wave is visible and on any single issuer's page it is not.
 *
 * Reuses `kind = 'industry'` deliberately. A fourth subject kind would need a migration, a fourth
 * page type, and would inherit none of the timeline, SEO or follow behaviour industries already
 * have — for a distinction that is ours, not the reader's. The membership row records `curated`
 * rather than `sic`, which is the honest provenance: nobody assigned these, we did.
 */
export async function linkToSector(
  client: PoolClient,
  memberSubjectId: number,
  sector: { slug: string; displayName: string; summary?: string }
): Promise<number> {
  const industryId = await upsertSubject(client, {
    kind: "industry",
    slug: sector.slug,
    displayName: sector.displayName,
    summary: sector.summary,
  });
  await client.query(
    `INSERT INTO subject_members (industry_id, member_id, source)
     VALUES ($1,$2,'curated')
     ON CONFLICT (industry_id, member_id) DO NOTHING`,
    [industryId, memberSubjectId]
  );
  return industryId;
}

export async function linkToIndustry(
  client: PoolClient,
  companySubjectId: number,
  industry: { sic: string; description: string }
): Promise<{ industryId: number; slug: string }> {
  const slug = `sic-${industry.sic}`;
  const industryId = await upsertSubject(client, {
    kind: "industry",
    slug,
    displayName: industry.description,
    sic: industry.sic,
  });
  await client.query(
    `INSERT INTO subject_members (industry_id, member_id, source)
     VALUES ($1,$2,'sic')
     ON CONFLICT (industry_id, member_id) DO NOTHING`,
    [industryId, companySubjectId]
  );
  return { industryId, slug };
}

export interface UpsertStats {
  events: number;
  newEvents: number;
  attestations: number;
  newAttestations: number;
  links: number;
  /** links taken off rows the source's rules no longer give the subject (`unlinkGone`) */
  unlinked?: number;
}

export function emptyStats(): UpsertStats {
  return { events: 0, newEvents: 0, attestations: 0, newAttestations: 0, links: 0 };
}

/**
 * Takes the subject off one source's stored rows that this run's complete answer no longer holds
 * (batch 108, the 2026-11-07 audit's set-aside). Only links go: a row another company's rules give
 * it stays on that company's page, and the event itself is kept.
 *
 * A row is this source's alone (no other source attests it), and outside `events` by identity: a
 * row moved onto a new key this run (`legacyDedupBasis`) was re-keyed before, so it is not taken off.
 * With `before`, only rows dated before it, where the source is read whole: the Justice
 * Department's archive of 2001–2008 is, its API's capped answers are not.
 */
export async function unlinkGone(
  client: PoolClient,
  subjectId: number,
  sourceKey: SourceKey,
  events: readonly TimelineEvent[],
  { before }: { before?: string } = {},
): Promise<number> {
  const keys = events.map((ev) => dedupKey(ev.dedupBasis ?? ev.title));
  const { rowCount } = await client.query(
    `DELETE FROM event_subjects es
       USING events e
      WHERE es.subject_id = $1 AND e.id = es.event_id
        AND e.dedup_key <> ALL ($3::bytea[])
        AND ($4::date IS NULL OR e.occurred_on < $4::date)
        AND EXISTS (SELECT 1 FROM event_attestations a JOIN sources s ON s.id = a.source_id WHERE a.event_id = e.id AND s.key = $2)
        AND NOT EXISTS (SELECT 1 FROM event_attestations a JOIN sources s ON s.id = a.source_id WHERE a.event_id = e.id AND s.key <> $2)`,
    [subjectId, sourceKey, keys, before ?? null],
  );
  return rowCount ?? 0;
}

/**
 * Write a daily price series for a subject.
 *
 * `replace` swaps the whole stored history for this one, in the caller's transaction — what a
 * split needs, since every close before it is re-adjusted (NC-156). `dropBefore` deletes rows
 * older than a date instead, when a full history could not be had: a shorter chart is honest,
 * one that steps at the edge of the old window is not.
 */
export async function writePrices(
  client: PoolClient,
  subjectId: number,
  points: PricePoint[],
  opts: { replace?: boolean; dropBefore?: string } = {}
): Promise<void> {
  if (opts.replace) await client.query(`DELETE FROM prices WHERE subject_id = $1`, [subjectId]);
  else if (opts.dropBefore) {
    await client.query(`DELETE FROM prices WHERE subject_id = $1 AND on_date < $2`, [subjectId, opts.dropBefore]);
  }
  if (!points.length) return;
  await client.query(
    `INSERT INTO prices (subject_id, on_date, close, volume)
     SELECT $1, d, c, v FROM unnest($2::date[], $3::numeric[], $4::bigint[]) AS t(d, c, v)
     ON CONFLICT (subject_id, on_date) DO UPDATE
        SET close = EXCLUDED.close,
            volume = COALESCE(EXCLUDED.volume, prices.volume)`,
    [subjectId, points.map((p) => p.time), points.map((p) => p.value), points.map((p) => p.volume ?? null)]
  );
}

/**
 * Whether this subject's whole daily history has been read — a successful full-history fetch in
 * the log (NC-077). Until it has, ingest asks for every close Yahoo holds; after, ten years keep
 * it current. The log is never purged, so this is read once per subject, not once per run — and
 * a read logged under an older marker (`fullHistoryQuery`) does not count, so changing the marker
 * is how every subject is made to read its history again.
 */
export async function hasFullPriceHistory(client: PoolClient, subjectId: number, symbol: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1
       FROM source_fetches f
       JOIN sources s ON s.id = f.source_id AND s.key = 'yahoo_prices'
      WHERE f.subject_id = $1 AND f.query = $2 AND f.outcome = 'ok'
      LIMIT 1`,
    [subjectId, fullHistoryQuery(symbol)]
  );
  return rows.length > 0;
}

/**
 * Whether a fresh 10-year series would leave older stored closes on a stale adjustment.
 *
 * Yahoo adjusts for splits, but only inside what it returns. A split this series reports and the
 * database has not seen re-adjusts every earlier close — and rows that have aged out of the
 * 10-year window since the subject was first ingested are never overwritten, so the chart would
 * step at that boundary (NC-156). A first ingest has no older rows, so it never triggers.
 */
export async function splitNeedsFullHistory(
  client: PoolClient,
  subjectId: number,
  points: PricePoint[],
  splits: TimelineEvent[]
): Promise<boolean> {
  if (!splits.length || !points.length) return false;
  const { rows } = await client.query<{ older: boolean; known: string }>(
    `SELECT EXISTS (SELECT 1 FROM prices WHERE subject_id = $1 AND on_date < $2) AS older,
            (SELECT count(*) FROM events WHERE dedup_key = ANY($3::bytea[])) AS known`,
    [subjectId, points[0].time, splits.map((e) => dedupKey(e.dedupBasis ?? e.title))]
  );
  return Boolean(rows[0]?.older) && Number(rows[0]?.known ?? 0) < splits.length;
}

/**
 * Move an event from one identity to another.
 *
 * When nothing holds `toKey` yet, the row simply takes it. When something does, the two rows are
 * the same happening stored twice, and they merge into the one already under `toKey`.
 */
export async function rekeyEvent(
  client: PoolClient,
  fromKey: Buffer,
  toKey: Buffer
): Promise<"none" | "rekeyed" | "merged"> {
  if (fromKey.equals(toKey)) return "none";
  const { rows } = await client.query<{ id: string; current: boolean }>(
    `SELECT id, dedup_key = $2 AS current FROM events WHERE dedup_key IN ($1, $2)`,
    [fromKey, toKey]
  );
  const old = rows.find((r) => !r.current);
  if (!old) return "none";
  const survivor = rows.find((r) => r.current);
  if (!survivor) {
    await client.query(`UPDATE events SET dedup_key = $2 WHERE id = $1`, [old.id, toKey]);
    return "rekeyed";
  }
  await mergeEvents(client, Number(survivor.id), Number(old.id));
  return "merged";
}

/**
 * Fold one event into another and delete it.
 *
 * Every attestation moves across as a secondary source (the survivor keeps the primary the page
 * links to); subject links move unless the survivor already has them; a synthesis citing the
 * duplicate now cites the survivor, which is required before the delete, since citations are
 * `ON DELETE RESTRICT` exactly so a cited event cannot vanish. Enrichments of the duplicate go
 * with it — they described the same text.
 */
export async function mergeEvents(client: PoolClient, survivorId: number, loserId: number): Promise<void> {
  await client.query(
    `UPDATE event_attestations a SET event_id = $1, is_primary = false
      WHERE a.event_id = $2
        AND NOT EXISTS (SELECT 1 FROM event_attestations x
                         WHERE x.event_id = $1 AND x.source_id = a.source_id AND x.external_id = a.external_id)`,
    [survivorId, loserId]
  );
  await client.query(
    `INSERT INTO event_subjects (event_id, subject_id, relevance, scored_by, scored_at)
     SELECT $1, subject_id, relevance, scored_by, scored_at FROM event_subjects WHERE event_id = $2
     ON CONFLICT (event_id, subject_id) DO NOTHING`,
    [survivorId, loserId]
  );
  await client.query(
    `UPDATE synthesis_citations c SET event_id = $1
      WHERE c.event_id = $2
        AND NOT EXISTS (SELECT 1 FROM synthesis_citations x WHERE x.synthesis_id = c.synthesis_id AND x.event_id = $1)`,
    [survivorId, loserId]
  );
  await client.query(`DELETE FROM synthesis_citations WHERE event_id = $1`, [loserId]);
  await client.query(`DELETE FROM events WHERE id = $1`, [loserId]);
}

/**
 * Store one fetched item as: the event (deduplicated by content), the attestation
 * (this particular document), and the link to the subject it concerns.
 */
export async function upsertEvent(
  client: PoolClient,
  ev: TimelineEvent,
  subjectId: number,
  stats: UpsertStats,
  scoring?: ScoringContext
): Promise<void> {
  const sourceKey = ev.sourceKey;
  if (!sourceKey) throw new Error(`event ${ev.id} has no sourceKey`);
  const sourceId = SOURCE_ID.get(sourceKey);

  const key = dedupKey(ev.dedupBasis ?? ev.title);
  // A row stored under this source's old identity is moved onto the new one before anything
  // else reads the key, so the change of basis never duplicates an event (NC-154).
  if (ev.legacyDedupBasis) await rekeyEvent(client, dedupKey(ev.legacyDedupBasis), key);
  // Only an http(s) link is ever stored: the read side renders it as an href (NC-163).
  const url = safeHref(ev.url) ?? null;
  // image is part of the content fingerprint, so a newly-found thumbnail counts as a change and
  // the row updates instead of being skipped by the unchanged-hash guard below.
  const hash = contentHash([ev.title, ev.description, url, ev.imageUrl]);

  /**
   * Identity is the dedup_key; content changes only bump the hash and updated_at.
   *
   * `title` is updated as well as `body`, which it was not. `contentHash` has always included
   * the title, so a corrected headline bumped the hash, satisfied the conflict predicate, wrote
   * the new body — and left the old title on the row for ever. That was not theoretical: the
   * DefiLlama unit fix (2026-07-31) corrects figures that live *in the title*
   * ("Aave V3 exploited — $862.00bn"), and without this those rows could never be healed by
   * re-ingesting. A source that corrects itself must be able to correct us.
   *
   * The same holds for WHEN and WHAT: date, precision and kind were fixed at first insert, so a
   * citation refined from a year to a day, a corrected archive date or a reclassified filing never
   * reached the row (NC-141). They update only from the source that owns the event's primary
   * attestation — two sources attesting one event with different dates must not take turns — and
   * a date-only correction is its own reason to update, since it leaves the content hash alone.
   * So is the instant it came out (`occurred_at`, batch 68), which the filings stored before EDGAR's
   * acceptance time was read gain on their next ingest.
   */
  const { rows: owner } = await client.query<{ primary: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM events e
                      JOIN event_attestations a ON a.event_id = e.id AND a.is_primary
                     WHERE e.dedup_key = $1 AND a.source_id = $2) AS primary`,
    [key, sourceId ?? null]
  );
  const ownsEvent = owner[0]?.primary ?? false;
  const upserted = await client.query<{ id: string; inserted: boolean }>(
    `INSERT INTO events (kind, occurred_on, date_precision, title, body, image_url, dedup_key, content_hash, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$10)
     ON CONFLICT (dedup_key) DO UPDATE
        SET title = EXCLUDED.title,
            body = EXCLUDED.body,
            image_url = COALESCE(EXCLUDED.image_url, events.image_url),
            content_hash = EXCLUDED.content_hash,
            occurred_on = CASE WHEN $9 THEN EXCLUDED.occurred_on ELSE events.occurred_on END,
            date_precision = CASE WHEN $9 THEN EXCLUDED.date_precision ELSE events.date_precision END,
            kind = CASE WHEN $9 THEN EXCLUDED.kind ELSE events.kind END,
            occurred_at = CASE WHEN $9 THEN EXCLUDED.occurred_at ELSE events.occurred_at END,
            updated_at = now()
      WHERE events.content_hash IS DISTINCT FROM EXCLUDED.content_hash
         OR ($9 AND (events.occurred_on, events.date_precision, events.kind, events.occurred_at)
                    IS DISTINCT FROM (EXCLUDED.occurred_on, EXCLUDED.date_precision, EXCLUDED.kind, EXCLUDED.occurred_at))
     RETURNING id, (xmax = 0) AS inserted`,
    [
      ev.type,
      ev.date,
      ev.precision ?? "day",
      ev.title,
      ev.description ?? null,
      ev.imageUrl ?? null,
      key,
      hash,
      ownsEvent,
      ev.occurredAt ?? null,
    ]
  );

  let eventId: string;
  if (upserted.rows[0]) {
    eventId = upserted.rows[0].id;
    stats.events++;
    if (upserted.rows[0].inserted) stats.newEvents++;
  } else {
    // conflict predicate failed => content unchanged, so nothing was returned
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM events WHERE dedup_key = $1",
      [key]
    );
    eventId = existing.rows[0].id;
    stats.events++;
  }

  const externalId = ev.externalId ?? ev.url ?? ev.id;
  const attested = await client.query<{ id: string }>(
    `INSERT INTO event_attestations
       (event_id, source_id, external_id, url, source_label, is_primary)
     VALUES ($1,$2,$3,$4,$5,
             NOT EXISTS (SELECT 1 FROM event_attestations x
                          WHERE x.event_id = $1 AND x.is_primary))
     ON CONFLICT (event_id, source_id, external_id) DO UPDATE
        SET url = EXCLUDED.url, retrieved_at = now()
     RETURNING id, (xmax = 0) AS inserted`,
    [eventId, sourceId, externalId, url, ev.source]
  );
  stats.attestations++;
  if ((attested.rows[0] as unknown as { inserted: boolean })?.inserted) stats.newAttestations++;

  /**
   * Score at link time, free. `deterministicScore` is pure and synchronous, and without this
   * a freshly ingested subject sat entirely unranked (NULL) until someone remembered to run
   * `npm run score` — which on a first-visit ingest means the page's whole first paint.
   *
   * Non-strict mode on purpose: almost every non-null verdict there is 0.7–1.0, above the
   * display threshold. The one exception is an Internet Archive item that never names the
   * subject, which scores 0.2 and is hidden — a keyword-search hit with nothing tying it to the
   * subject is exactly what should not reach the page (NC-131). Null verdicts (oblique news,
   * regulation) stay NULL and keep displaying.
   *
   * A row already scored deterministically is re-scored when the rules now say otherwise, so a
   * corrected rule heals the rows it got wrong on their next ingest — the archive items once
   * scored 0.9 as citations. A row a model scored is never overwritten.
   */
  const verdict = scoring
    ? deterministicScore(
        { eventId: 0, kind: ev.type, title: ev.title, sourceKey, byline: ev.source },
        scoring.subject,
        scoring.aliases,
        false
      )
    : null;
  const linked = await client.query<{ inserted: boolean }>(
    `INSERT INTO event_subjects (event_id, subject_id, relevance, scored_by, scored_at)
     VALUES ($1,$2,$3,$4, CASE WHEN $3::real IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (event_id, subject_id) DO UPDATE
        SET relevance = EXCLUDED.relevance, scored_by = EXCLUDED.scored_by, scored_at = EXCLUDED.scored_at
      WHERE $5 AND event_subjects.scored_by = 'deterministic'
        AND event_subjects.relevance IS DISTINCT FROM EXCLUDED.relevance
     RETURNING (xmax = 0) AS inserted`,
    [eventId, subjectId, verdict?.score ?? null, verdict ? "deterministic" : null, Boolean(scoring)]
  );
  stats.links += linked.rows.filter((r) => r.inserted).length;
}
