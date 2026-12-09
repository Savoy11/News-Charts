import { config } from "dotenv";
config({ path: ".env.local" });

import type { PoolClient } from "pg";
import { getPool, closePool, configProblem } from "../lib/db";
import {
  SOURCES,
  INGESTABLE_SOURCES,
  licensedKey,
  ensureSources,
  assertCommercialOk,
  shouldBackOff,
  logFetch,
  upsertEvent,
  upsertSubject,
  upsertTopicSubject,
  linkToIndustry,
  linkToSector,
  writePrices,
  hasFullPriceHistory,
  splitNeedsFullHistory,
  emptyStats,
  loadLastFetched,
  unlinkGone,
  type UpsertStats,
  type ScoringContext,
} from "../lib/ingest/store";
import { ARCHIVE_LAST_YEAR } from "../lib/dojArchive";
import { aliasesFor } from "../lib/enrich/relevance";
import { selectStaleSources, ttlFor } from "../lib/ingest/refresh";
import { collapseNearDuplicates } from "../lib/newsQuality";
import type { FetchResult, SourceKey, TimelineEvent } from "../lib/types";
import { getTopicTimeline, articleAnswersSlug, companyLede, articleCoversSlug, topicSlugFromTitle, WikipediaUnavailable, wikiOutcome } from "../lib/wiki";
import { fetchPressMentions, dropImplausiblePress, ABSOLUTE_FLOOR } from "../lib/loc";
import { companyScoringAliases, fetchNews, gdeltNames, gdeltNewsPlan } from "../lib/news";
import { fetchArchiveItems } from "../lib/archive";
import { fetchCurrentsNews } from "../lib/newsExtra";
import { QUOTAS, dailyBudgetLeft } from "../lib/ingest/quota";
import { resolveCompany, getFilingsDeep, getIndustry, commonName, formerNameAliases, fundSeriesId, newsNamesFor, possessiveNameFor, type Rename } from "../lib/sec";
import { OWN_SERIES_SCORER, fetchSeriesFilings, ownSeriesFilings, withoutJudgedSiblings, type JudgedBefore, type OwnSeriesSplit } from "../lib/fundSeries";
import { withSecHeadlines } from "../lib/ingest/headlines";
import { backfillNews } from "../lib/ingest/newsBackfill";
import { fetchDailyPrices, fullHistoryQuery, splitsIn } from "../lib/prices";
import { getOfficialDomain } from "../lib/wikidata";
import { fetchRegulations, regulationQueryFor } from "../lib/federalregister";
import { companyNames, fetchCompanyRegulations, frDailySince, frSearchTerm } from "../lib/frCompany";
import { backfillRegulations } from "../lib/ingest/frBackfill";
import { FUND_SERIES, NO_PRICES, firstPriceDay, secPressFor, walkSecPress } from "../lib/ingest/secPressWalk";
import { secCasesFor, walkSecCases } from "../lib/ingest/secCasesWalk";
import { cfpbFor, walkCfpb } from "../lib/ingest/cfpbWalk";
import { dojArchiveFor, walkDojArchive, withArchive } from "../lib/ingest/dojArchiveWalk";
import { epaCasesFor, walkEpaCases } from "../lib/ingest/epaWalk";
import { cpscFor, walkCpsc } from "../lib/ingest/cpscWalk";
import { cftcFor, walkCftc } from "../lib/ingest/cftcWalk";
import { eeocFor, walkEeoc } from "../lib/ingest/eeocWalk";
import { digestFor, walkDigest } from "../lib/ingest/secDigestWalk";
import { fdaApprovalsFor } from "../lib/ingest/fdaApprovalsFor";
import { taaFor } from "../lib/ingest/taaFor";
import { hsrFor } from "../lib/ingest/hsrFor";
import { fdaClearancesFor } from "../lib/ingest/fdaClearancesFor";
import { fedH2For } from "../lib/ingest/fedH2For";
import { euMergersFor } from "../lib/ingest/euMergersFor";
import { supremeCourtFor } from "../lib/ingest/supremeCourtFor";
import { euAntitrustFor } from "../lib/ingest/euAntitrustFor";
import { euCourtsFor } from "../lib/ingest/euCourtsFor";
import { instHoldingsFor } from "../lib/ingest/instHoldingsFor";
import { fundHoldingsFor } from "../lib/ingest/fundHoldingsFor";
import { insiderTradesFor } from "../lib/ingest/insiderTradesFor";
import { fdaHistoryFor } from "../lib/ingest/fdaHistoryFor";
import { itcFor } from "../lib/ingest/itcFor";
import { nlrbFor, walkNlrbOnce } from "../lib/ingest/nlrbWalk";
import { fdaSupplementsFor } from "../lib/ingest/fdaSupplementsFor";
import { fedPressFor } from "../lib/ingest/fedPressFor";
import { occFor } from "../lib/ingest/occFor";
import { RECALL_FLOOR, fetchRecalls, recallMakersFor } from "../lib/recalls";
import { fetchInvestigations } from "../lib/investigations";
import { DAMAGE_FLOOR, fetchRailAccidents, railRoadsFor } from "../lib/railAccidents";
import { mineControllersFor } from "../lib/mineAccidents";
import { mineAccidentsFor, walkMineAccidents } from "../lib/ingest/mineWalk";
import { walkWarningLetters, warningLettersFor } from "../lib/ingest/fdaWarningWalk";
import { fdaFirmsFor, fetchFdaRecalls } from "../lib/fdaRecalls";
import { deviceRecallsFor } from "../lib/ingest/fdaDeviceRecallsFor";
import { FED_BANKS, fedBanksFor, fetchFedActions } from "../lib/fedActions";
import { dojPossessive, fetchJusticeReleases, justiceQueryNames } from "../lib/doj";
import { isNotesRecord, releaseNamesAsked } from "../lib/releaseNames";
import { withoutTakenNames } from "../lib/takenNames";
import { CRYPTO_SUBJECTS, fetchOnchainFor } from "../lib/onchain";
import { sectorsFor } from "../lib/onchain/sectors";
import { MACRO_SUBJECT, fetchCpiReleases, fetchFomcStatements } from "../lib/macro";

const BACKOFF_MINUTES = 10;

/**
 * Every source a topic draws from, and every source a company draws from.
 *
 * Declared as lists rather than left implicit in the call order below, because these are what
 * the per-source refresh windows are computed over and what `scripts/check-wiring.ts` asserts
 * against the registry — a source added to `SOURCES` and never added here would otherwise be a
 * feed that reports healthy in `check:feeds` and contributes nothing to a page.
 *
 * The non-commercial keyed aggregators (NYT, Guardian, Newsdata, GNews, Currents, Marketaux,
 * EODHD, Finnhub) and, since batch 189, Yahoo's headline feed are deliberately absent. Ingesting
 * is republishing, and their terms bar it; `assertCommercialOk` refuses them outright. (NYT and the
 * Guardian were read under the visitor's own key until batch 194, when their terms showed a key
 * belongs to its holder's own site.)
 */
export const TOPIC_SOURCES = [
  "wikipedia",
  "loc_chronam",
  "gdelt",
  "internet_archive",
] as const satisfies readonly SourceKey[];

export const COMPANY_SOURCES = [
  "wikipedia",
  "sec_edgar",
  // documents whose title names the company — not the sector's keyword rules (2026-10-17 proposal 4)
  "federal_register",
  // safety recalls, asked only for the vehicle makers lib/recalls.ts maps (batch 30)
  "nhtsa_recalls",
  // …and the defect investigations NHTSA opened into the same makers, shown with them (batch 66)
  "nhtsa_investigations",
  // drug, device and food recalls, asked only for the firms lib/fdaRecalls.ts maps (batch 40)
  "fda_enforcement",
  // …and the device recalls before those reports, 2000 to mid-2012, for the same firms (batch 144)
  "fda_device_recalls",
  // the Federal Reserve's actions, asked only for the banks lib/fedActions.ts maps (batch 69)
  "fed_enforcement",
  // releases whose title makes the company a party: it pays, pleads, is sued (batch 32)
  "doj_press",
  // …and the SEC's own releases by the same test: it is charged, sued or settles (batch 73)
  "sec_press",
  // …and the SEC's record of its cases, where a caption names the company as a party (batch 83)
  "sec_cases",
  // …and the Federal Reserve Board's releases: the bank applies, or the Board acts on it (batch 84)
  "fed_press",
  // …and the CFPB's actions, where the respondents named are the company or a bank it owns (batch 89)
  "cfpb",
  // …and the EPA's civil enforcement cases, where a defendant is the company (batch 95)
  "epa_cases",
  // …and the CPSC's product recalls, where the company made, imported, distributed or sold it (batch 96)
  "cpsc_recalls",
  // …and the CFTC's enforcement actions, where the title makes the company the party (batch 97)
  "cftc",
  // …and the EEOC's suits and settlements, where the title makes the company the party (batch 152)
  "eeoc_press",
  // …and the OCC's orders against the company's national banks (batch 153)
  "occ_actions",
  // …and the NLRB's decisions in the company's own cases (batch 161)
  "nlrb_decisions",
  // …and the SEC News Digest of 1956–1993, where an entry's party is the company under the name its
  // record had that day (batch 102)
  "sec_digest",
  // …and the FDA's new-drug approvals since 1985, where the applicant is the company (batch 105)
  "fda_approvals",
  // …and the Labor Department's trade adjustment certifications of 1975–2022, where the firm is the company (batch 159)
  "dol_taa",
  // …and the antitrust agencies' early terminations of the merger waiting period, 1994 on, where a party is the company (batch 166)
  "hsr_early",
  // …and the ITC's Section 337 investigations, 1995 on, where the company is a complainant or a respondent (batch 167)
  "itc_337",
  // …and the FDA's own press releases and talk papers of 1962–2014, where one names the company (batch 169)
  "fda_history",
  // …and the FDA's 510(k) clearances and De Novo grants, 1976 on, where the applicant is the company (batch 172)
  "fda_clearances",
  // …and the Federal Reserve's actions on the company's deals, 1996 on, from its weekly H.2 release (batch 173)
  "fed_h2",
  // …and the European Commission's merger notifications, 1990 on, where the notice names the company in full (batch 174)
  "eu_mergers",
  // …and the Supreme Court's decisions, 1962 on, in the cases naming the company as a party (batch 176)
  "supreme_court",
  // …and the European Commission's antitrust decisions addressed to the company, and its State aid naming it (batch 177)
  "eu_antitrust",
  // …and the EU courts' judgments naming it, the appeals of those decisions among them (batch 183)
  "eu_courts",
  // …and big investors' 13F holdings changes in its own stock, 2013 on (batch 179)
  "inst_13f",
  // …and mutual funds' and ETFs' N-PORT holdings changes: a fund's own reports, a company's funds' 1% changes (batch 180)
  "fund_nport",
  // …and its officers', directors' and 10% owners' open-market purchases and sales, 2006 on (batch 181)
  "insider_trades",
  // …and their later efficacy supplements, where the drug never left the company (batch 115)
  "fda_supplements",
  // …and the FDA's warning letters since 2021, where the addressee is the company (batch 140)
  "fda_warning_letters",
  // railroad accidents, asked only for the railroads lib/railAccidents.ts maps (batch 127)
  "fra_accidents",
  // deaths at mines, kept only for the controllers lib/mineAccidents.ts maps (batch 134)
  "msha_accidents",
  "gdelt",
  // Currents' present-day headlines (batch 189), on the list only once the registry clears it: its
  // terms bar building a database of its data, and until it answers in writing the source is held
  // (`commercialOk: false`). Yahoo's headline feed left the list in the same batch.
  ...(INGESTABLE_SOURCES.has("currents") ? (["currents"] as const) : []),
  "yahoo_prices",
  "loc_chronam",
  "internet_archive",
] as const satisfies readonly SourceKey[];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function line(label: string, detail: string) {
  console.log(`  ${label.padEnd(12)} ${detail}`);
}

function report(source: string, outcome: string, s: UpsertStats) {
  line(
    source,
    `${outcome.padEnd(9)} events ${s.events} (${s.newEvents} new)  ` +
      `attestations ${s.attestations} (${s.newAttestations} new)  links +${s.links}` +
      (s.unlinked ? `  unlinked ${s.unlinked} its rules no longer give` : "")
  );
}

/**
 * Which of these sources are outside their refresh window for this subject.
 *
 * The windows in `lib/ingest/refresh.ts` were written for the page path and went with it: the
 * only caller left after the scheduler cut-over was their own test, so an hourly run re-asked
 * Wikipedia and 1800s newspaper scans every hour — sources whose declared windows are a day and
 * a week. This is what puts `selectStaleSources` back on the path it was written for.
 *
 * Fails open, deliberately: if the bookkeeping query itself fails, everything counts as stale.
 * A subject must never lose a feed because a freshness lookup had a bad day.
 */
async function dueSources(
  client: PoolClient,
  subjectId: number | null,
  keys: readonly SourceKey[]
): Promise<Set<SourceKey>> {
  if (subjectId === null) return new Set(keys); // never ingested — nothing is fresh
  try {
    return new Set(selectStaleSources(keys, await loadLastFetched(client, subjectId)));
  } catch {
    return new Set(keys);
  }
}

/** What we already hold for a slug, so a refresh can skip what is still inside its window. */
async function storedSubject(
  client: PoolClient,
  slug: string
): Promise<{ id: number; displayName: string; firstEventOn: string | null } | null> {
  const { rows } = await client.query<{ id: string; display_name: string; first_event_on: Date | string | null }>(
    `SELECT s.id, s.display_name, s.first_event_on
       FROM subjects s
       LEFT JOIN subject_aliases a ON a.subject_id = s.id
      WHERE s.slug = $1 OR lower(a.alias) = $1
      ORDER BY (s.slug = $1) DESC
      LIMIT 1`,
    [slug.toLowerCase()]
  );
  if (!rows[0]) return null;
  const on = rows[0].first_event_on;
  return {
    id: Number(rows[0].id),
    displayName: rows[0].display_name,
    firstEventOn: on instanceof Date ? on.toISOString().slice(0, 10) : on ? String(on).slice(0, 10) : null,
  };
}

/**
 * Record that this subject was worked, without changing anything about it.
 *
 * `upsertSubject` stamps `refreshed_at`, and every path used to call it because every path
 * re-fetched Wikipedia. A run that finds every source inside its window now writes nothing — and
 * `scripts/refresh.ts` orders by `refreshed_at NULLS FIRST`, so a subject that is never stamped
 * stays at the head of the queue for ever and, under `--limit`, starves everything behind it.
 */
async function touchSubject(client: PoolClient, subjectId: number): Promise<void> {
  await client.query("UPDATE subjects SET refreshed_at = now() WHERE id = $1", [subjectId]);
}

/**
 * What a run did for one subject, so the request queue closes only what was really served.
 *
 * Every ingester used to return normally for "no Wikipedia article", "not minting" and "ticker not
 * found", and `refresh.ts` marked the request fulfilled on any normal return — so `npm run demand`
 * reported subjects as served that were never created (NC-144).
 */
export type IngestOutcome = { ingested: true } | { ingested: false; reason: string };

/** Fetch → store → log, with a back-off check so we don't hammer a throttled source. */
async function runSource(
  client: PoolClient,
  sourceKey: SourceKey,
  subjectId: number,
  query: string,
  fetcher: () => Promise<FetchResult>,
  transform: (events: TimelineEvent[]) => TimelineEvent[] = (e) => e,
  scoring?: ScoringContext
): Promise<TimelineEvent[]> {
  await assertCommercialOk(client, sourceKey);

  const backoff = await shouldBackOff(client, sourceKey, subjectId, BACKOFF_MINUTES);
  if (backoff) {
    line(sourceKey, `skipped   last attempt ${backoff}, within ${BACKOFF_MINUTES} min backoff`);
    return [];
  }

  let result: FetchResult;
  try {
    result = await fetcher();
  } catch (err) {
    // A source that throws costs its own events and nothing else. Before, the rejection travelled
    // out of the whole ingest and took every source after it with it — one unreachable host and
    // the subject lost its filings too.
    await logFetch(client, sourceKey, subjectId, query, "error", 0, undefined, String(err).slice(0, 200));
    line(sourceKey, `FAILED    ${(err as Error).message}`);
    return [];
  }
  // a row of another company's from before the record took its name is not the record's, from any
  // source that finds a company by name (lib/takenNames.ts, batch 117): part of the answer, so a
  // complete answer still takes the subject off a stored one
  result = { ...result, events: withoutTakenNames(result.events, scoring?.cik, sourceKey) };
  const events = transform(result.events);
  const stats = emptyStats();

  await client.query("BEGIN");
  try {
    for (const ev of events) await upsertEvent(client, ev, subjectId, stats, scoring);
    // a complete answer takes the subject off the stored rows it no longer holds (batch 108); a
    // transform could drop rows, so only an answer stored as it came is complete
    if (result.complete && events.length === result.events.length) {
      stats.unlinked = await unlinkGone(client, subjectId, sourceKey, events, result.complete);
    }
    await logFetch(
      client,
      sourceKey,
      subjectId,
      query,
      result.outcome,
      events.length,
      result.httpStatus,
      result.detail
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    // still record the attempt, outside the failed transaction
    await logFetch(client, sourceKey, subjectId, query, "error", 0, undefined, String(err).slice(0, 200));
    line(sourceKey, `FAILED    ${(err as Error).message}`);
    return [];
  }
  report(sourceKey, result.outcome, stats);
  return events;
}

/**
 * A `runSource` bound to one subject and one due-set: sources still inside their window are
 * reported and skipped rather than asked.
 */
/** What earlier runs' series lists settled for a fund (`withoutJudgedSiblings`), or null if none read one. */
async function judgedBefore(client: PoolClient, subjectId: number): Promise<JudgedBefore | null> {
  const { rows } = await client.query<{ from: string | null; to: string | null }>(
    `SELECT min(e.occurred_on)::text AS from, max(e.occurred_on)::text AS to
       FROM event_subjects es JOIN events e ON e.id = es.event_id
      WHERE es.subject_id = $1 AND es.scored_by = $2`,
    [subjectId, OWN_SERIES_SCORER]
  );
  if (!rows[0]?.from || !rows[0].to) return null;
  const linked = await client.query<{ external_id: string }>(
    `SELECT a.external_id
       FROM event_subjects es
       JOIN event_attestations a ON a.event_id = es.event_id
       JOIN sources s ON s.id = a.source_id AND s.key = 'sec_edgar'
      WHERE es.subject_id = $1`,
    [subjectId]
  );
  return { from: rows[0].from, to: rows[0].to, linked: new Set(linked.rows.map((r) => r.external_id)) };
}

/** Takes filings off this subject's page only, by accession; the rows stay for whoever they concern. */
async function unlinkFilings(client: PoolClient, subjectId: number, accessions: string[]): Promise<number> {
  if (!accessions.length) return 0;
  const { rowCount } = await client.query(
    `DELETE FROM event_subjects es
       USING event_attestations a, sources s
      WHERE es.subject_id = $1 AND a.event_id = es.event_id
        AND s.id = a.source_id AND s.key = 'sec_edgar' AND a.external_id = ANY($2::text[])`,
    [subjectId, accessions]
  );
  return rowCount ?? 0;
}

function runnerFor(
  client: PoolClient,
  subjectId: number,
  due: ReadonlySet<SourceKey>,
  scoring?: ScoringContext
) {
  return async (
    sourceKey: SourceKey,
    query: string,
    fetcher: () => Promise<FetchResult>,
    transform?: (events: TimelineEvent[]) => TimelineEvent[]
  ): Promise<TimelineEvent[]> => {
    if (!due.has(sourceKey)) {
      line(sourceKey, `fresh     inside its ${ttlFor(sourceKey)} min window`);
      return [];
    }
    return runSource(client, sourceKey, subjectId, query, fetcher, transform, scoring);
  };
}

export async function ingestTopic(client: PoolClient, topic: string): Promise<IngestOutcome> {
  console.log(`\ntopic: ${topic}`);

  // What we already have decides which sources are worth asking. A subject we have never seen
  // has nothing fresh, so everything is due — including Wikipedia, which is what establishes
  // that the subject exists at all.
  const existing = await storedSubject(client, topic);
  const due = await dueSources(client, existing?.id ?? null, TOPIC_SOURCES);

  let subjectId: number;
  let title: string;
  let firstEventOn: string | null;

  // Wikipedia establishes that the subject exists, so it is asked whenever it is due — and a
  // Wikipedia that could not answer is told apart from one that had no article (NC-146).
  let wiki: Awaited<ReturnType<typeof getTopicTimeline>> = null;
  let wikiDown: WikipediaUnavailable | null = null;
  if (!existing || due.has("wikipedia")) {
    try {
      wiki = await getTopicTimeline(topic);
    } catch (err) {
      if (!(err instanceof WikipediaUnavailable)) throw err;
      wikiDown = err;
    }
  }

  if (existing && (!due.has("wikipedia") || wikiDown)) {
    ({ id: subjectId, displayName: title, firstEventOn } = existing);
    line("subject", `#${subjectId} ${title}`);
    if (wikiDown) {
      // A subject we already hold keeps its stored article, and the other sources still run:
      // one throttled host is no reason to skip three that may well answer.
      await logFetch(client, "wikipedia", subjectId, topic, wikiOutcome(wikiDown), 0, wikiDown.status, wikiDown.message);
      line("wikipedia", `${wikiOutcome(wikiDown).padEnd(9)} ${wikiDown.message} — keeping the stored article`);
    } else {
      line("wikipedia", `fresh     inside its ${ttlFor("wikipedia")} min window`);
    }
    await touchSubject(client, subjectId);
  } else {
    if (wikiDown) {
      console.log(`  ${wikiDown.message} — nothing to mint until it answers`);
      return { ingested: false, reason: wikiDown.message };
    }
    if (!wiki) {
      console.log("  no Wikipedia article found — nothing to ingest");
      return { ingested: false, reason: "no Wikipedia article found" };
    }
    /**
     * The same guard the first pass applies, for the same reason: Wikipedia's search always
     * answers, so "found an article" is not "found the right article". Asked for
     * `best buy earnings q3` it returns TaxAct with 21 events.
     *
     * This path is the scheduler's, so a junk slug that reached the request queue would be
     * minted here on a timer rather than by a visitor — quieter, and no less wrong. Minting holds
     * the requested words to the stricter test, since they become an address (NC-157); a subject
     * already held keeps the looser one, so the change cannot stop it refreshing.
     */
    if (!(existing ? articleAnswersSlug : articleCoversSlug)(topic, wiki.title)) {
      console.log(`  Wikipedia returned "${wiki.title}", which is not about "${topic}" — not minting`);
      return { ingested: false, reason: `Wikipedia returned "${wiki.title}", which is not about "${topic}"` };
    }
    title = wiki.title;
    firstEventOn = wiki.events[0]?.date ?? null;
    // Keyed on the Wikipedia article, exactly as the first pass keys it: keyed on the typed
    // slug, a request under another phrasing ("electric car" after "electric cars") minted a
    // second subject with identical events — the shape db/005 exists to clean up (NC-099).
    subjectId = await upsertTopicSubject(client, {
      searchTerm: topic,
      // a requested slug is a visitor's words — the subject is named for its article (NC-157)
      canonicalSlug: topicSlugFromTitle(wiki.title),
      wikipediaTitle: wiki.title,
      displayName: wiki.title,
      summary: wiki.summary,
      firstEventOn,
    });
    line("subject", `#${subjectId} ${wiki.title}  (articles: ${wiki.articles.join(", ")})`);

    // Wikipedia is already fetched; store it without a second round trip.
    const stats = emptyStats();
    const wikiCtx = { kind: "topic" as const, displayName: wiki.title };
    const wikiScoring: ScoringContext = { subject: wikiCtx, aliases: aliasesFor(wikiCtx, [topic]) };
    await client.query("BEGIN");
    try {
      for (const ev of wiki.events) await upsertEvent(client, ev, subjectId, stats, wikiScoring);
      await logFetch(client, "wikipedia", subjectId, topic, wiki.events.length ? "ok" : "empty", wiki.events.length, 200);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
    report("wikipedia", wiki.events.length ? "ok" : "empty", stats);
  }

  // A floor of 0 filters nothing, which is what this was for any subject Wikipedia gave no dated
  // first event for — every archive cataloguing error shipped. `ABSOLUTE_FLOOR.topic` is the
  // honest fallback: weak on purpose, because a topic can legitimately be ancient.
  const floor = firstEventOn ? Number(firstEventOn.slice(0, 4)) : ABSOLUTE_FLOOR.topic;
  // Score at link time: the typed phrasing rides along as an alias, so "EV" news for a
  // subject titled "Electric vehicle" still settles deterministically where it can.
  const topicCtx = { kind: "topic" as const, displayName: title };
  const scoring: ScoringContext = { subject: topicCtx, aliases: aliasesFor(topicCtx, [topic]) };
  const run = runnerFor(client, subjectId, due, scoring);

  await run("loc_chronam", topic, () => fetchPressMentions(topic), (evts) =>
    dropImplausiblePress(evts, floor)
  );
  // collapseNearDuplicates before storing: one wire story carried by several outlets is one
  // happening, and the richest copy is the one worth keeping — collapsed BEFORE the cap, so
  // syndication doesn't spend cap slots on copies of a story we already hold.
  await run("gdelt", topic, () => fetchNews(topic), (e) => collapseNearDuplicates(e).slice(0, 75));
  // Keyless, and the only historical source not exposed to a key expiry or a licence change.
  // Same plausibility floor as the newspaper scans: an archive item predating the subject is a
  // keyword collision, not early coverage.
  await run("internet_archive", topic, () => fetchArchiveItems(topic), (evts) =>
    dropImplausiblePress(evts, floor)
  );
  return { ingested: true };
}

export async function ingestCompany(client: PoolClient, ticker: string): Promise<IngestOutcome> {
  console.log(`\ncompany: ${ticker}`);
  const company = await resolveCompany(ticker);
  if (!company) {
    console.log("  ticker not found in the SEC ticker index");
    return { ingested: false, reason: "ticker not found in the SEC ticker index" };
  }

  const [siteDomain, industry] = await Promise.all([
    getOfficialDomain(company.name),
    getIndustry(company),
  ]);
  const subjectId = await upsertSubject(client, {
    kind: "company",
    slug: company.ticker.toLowerCase(),
    displayName: company.name,
    ticker: company.ticker,
    cik: company.cik,
    sic: industry?.sic ?? null,
    siteDomain,
  });
  line("subject", `#${subjectId} ${company.name} (${company.ticker}, CIK ${company.cik})`);
  line("site", siteDomain ?? "not resolved");

  const due = await dueSources(client, subjectId, COMPANY_SOURCES);
  // Headlines say "Ford", not "Ford Motor Company" — every keyword-searched feed gets the
  // common name, and only EDGAR and the price endpoint get the ticker.
  const name = commonName(company.name);
  // Its other names that news may use — "Google" for Alphabet, "Facebook" for Meta — never an
  // acquired company's (`newsNamesFor`, batch 25). Headlines use them, so the feed is asked for
  // them and a headline naming one counts as naming the company.
  const alsoKnownAs = newsNamesFor(company.cik);
  // "McDonald's" where the SEC writes MCDONALDS: GDELT holds a possessive without its "'s" (batch 36)
  const possessive = possessiveNameFor(company.cik);
  // Score at link time, by the names every path scores a company's headlines with: the common
  // name the feeds were queried under is the name their headlines will use.
  const companyCtx = { kind: "company" as const, displayName: company.name, ticker: company.ticker };
  const scoring: ScoringContext = { subject: companyCtx, aliases: companyScoringAliases(company), cik: company.cik };
  const run = runnerFor(client, subjectId, due, scoring);

  if (industry) {
    const { industryId, slug } = await linkToIndustry(client, subjectId, industry);
    const { rows } = await client.query<{ n: string }>(
      "SELECT count(*) AS n FROM subject_members WHERE industry_id = $1",
      [industryId]
    );
    line("industry", `SIC ${industry.sic} ${industry.description} → /${slug} (${rows[0].n} members)`);
  } else {
    line("industry", "no SIC code from EDGAR");
  }

  // first: the Federal Register's years, the SEC's releases and GDELT's months begin at the first price
  await companyPrices(client, subjectId, company, due, scoring);

  const renames: Rename[] = [];
  const othersStakes: string[] = [];
  // set inside the run below, which TypeScript does not follow into
  let fundSplit = null as OwnSeriesSplit | null;
  await run("sec_edgar", company.ticker, async () => {
    /**
     * The scheduler takes the WHOLE history, not just EDGAR's recent block.
     *
     * `filings.recent` stops at roughly a thousand filings, which for an active filer is only
     * the last few years — measured, Ford's recent block reaches 2019 and Apple's 2015, while
     * the older shards carry both back to 1994. That is 209 -> 937 filings for Ford and
     * 161 -> 393 for Apple, and it is exactly the "depth of coverage for listed securities"
     * this project's scope is about.
     *
     * Deep here and shallow in the first pass, deliberately: this path has no deadline and runs
     * on a refresh window, while the first pass runs with a visitor waiting on an 8s budget.
     */
    let filings = await getFilingsDeep(company, true, renames, othersStakes);
    /**
     * A fund's own filings, by the series EDGAR tags them with (batch 67): the trust files for
     * every fund it sells, and the series' own list says which are this one's. Not read, it leaves
     * every filing as before, titled with the trust and hedged.
     */
    const seriesId = fundSeriesId(company.ticker);
    if (seriesId) {
      const series = await fetchSeriesFilings(seriesId);
      if (series) {
        fundSplit = ownSeriesFilings(filings, series);
        filings = fundSplit.events;
        line(
          "sec_edgar",
          `series ${seriesId}: ${series.accessions.size} listed in ${series.pages} page(s), ` +
            `${series.complete ? "from" : "read back to"} ${series.oldest}; ` +
            `${fundSplit.own.length} of the trust's fund filings are this fund's, ${fundSplit.siblings.length} a sibling's`
        );
      } else {
        line("sec_edgar", `series ${seriesId}: its filing list could not be read; filings no earlier list settled keep their hedge`);
      }
      // …and a day it did not reach keeps what an earlier run's list said of it
      const before = series?.complete ? null : await judgedBefore(client, subjectId);
      if (before) {
        const kept = withoutJudgedSiblings(filings, series, before);
        filings = kept.events;
        if (kept.left) line("sec_edgar", `${kept.left} sibling filings an earlier list read kept off this fund's page`);
      }
    }
    /**
     * Each 8-K's and 6-K's press-release headline as its title (batches 42, 43): those already
     * read come from `sec_headlines`, and a run's worth more are read from EDGAR. An enrichment, so
     * it can only add: if it fails, the filings go out with their item titles, as before.
     */
    let events = filings;
    try {
      const titled = await withSecHeadlines(client, company.cik, filings);
      events = titled.events;
      const s = titled.stats;
      if (s.eligible) {
        line(
          "sec_edgar",
          `headlines ${s.read} read (${s.found} found${s.failed ? `, ${s.failed} failed` : ""}); ` +
            `${s.titled} of ${s.eligible} 8-Ks and 6-Ks titled, ${s.left} left to read`
        );
      }
    } catch (err) {
      line("sec_edgar", `headlines skipped: ${(err as Error).message}`);
    }
    return { events, outcome: events.length ? "ok" : "empty", httpStatus: 200 };
  });

  /**
   * The company's own stakes in other issuers are left out of its filings (`filingsFromBlock`),
   * but an ingest before 2026-10-21 linked them here, as stakes *in* it. Unlink those from this
   * company only: the same filing is, correctly, a stake in the issuer it names.
   */
  const stakes = await unlinkFilings(client, subjectId, othersStakes);
  if (stakes) line("sec_edgar", `unlinked ${stakes} of its own stakes in other issuers`);


  /**
   * A fund's siblings' filings, linked here by every ingest before batch 67, are unlinked from it
   * alone: the same row stays on the page of the sibling it is about. Its own are linked as
   * certain, under a scorer the registrant rule's 0.7 does not overwrite (`OWN_SERIES_SCORER`).
   */
  if (fundSplit) {
    const siblings = await unlinkFilings(client, subjectId, fundSplit.siblings);
    const { rowCount } = await client.query(
      `UPDATE event_subjects es SET relevance = 1, scored_by = $3, scored_at = now()
         FROM event_attestations a, sources s
        WHERE es.subject_id = $1 AND a.event_id = es.event_id
          AND s.id = a.source_id AND s.key = 'sec_edgar' AND a.external_id = ANY($2::text[])
          AND es.scored_by IS DISTINCT FROM $3`,
      [subjectId, fundSplit.own, OWN_SERIES_SCORER]
    );
    if (siblings || rowCount) line("sec_edgar", `unlinked ${siblings} of its siblings' filings; ${rowCount} of its own marked certain`);
  }

  /**
   * The names the company used to file under, as search aliases — so "Facebook" finds a held
   * Meta Platforms (2026-10-17 proposal 9). They come from the record the filings step just read,
   * and only on a run that read it; the rename itself is already on the timeline from that step.
   */
  for (const alias of formerNameAliases(renames, company.name)) {
    await client.query(
      `INSERT INTO subject_aliases (subject_id, alias) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [subjectId, alias]
    );
  }

  /**
   * Federal Register documents that name the company in their title — an FTC order, an NHTSA
   * petition, a trade-zone or export notice — and never airworthiness directives (the owner's rule
   * from the 2026-10-18 count). A sector's keyword rules stay the industry's; these are the
   * company's own. Scored at link time: the title names the subject, so no model is needed.
   *
   * The daily ask reads the current year; each year since 1994 is read once, in full, under the
   * names the company had then (batch 63). An enrichment: if the walk fails, the company keeps
   * what it has.
   */
  await run("federal_register", frSearchTerm(company.name, alsoKnownAs), () =>
    fetchCompanyRegulations(company.name, frDailySince(), alsoKnownAs)
  );
  try {
    const older = await backfillRegulations(client, subjectId, { edgarName: company.name, alsoKnownAs, scoring });
    if (older.unlinked) line("federal_register", `unlinked  ${older.unlinked} documents from before its first price`);
    if (older.due) {
      line("federal_register", `older     ${older.read} of ${older.due} years asked, ${older.documents} documents kept, ${older.left} left` +
        (older.stopped ? ` (${older.stopped})` : ""));
    }
  } catch (err) {
    line("federal_register", `older     skipped: ${(err as Error).message}`);
  }

  /**
   * Vehicle safety recalls the company filed with NHTSA, back to 1966 — the one source that reaches
   * into the years between the old newspapers and GDELT (batch 30). Only for the makers
   * lib/recalls.ts maps by hand: the dataset names a maker, never a listed company, and a name
   * match would hand Chrysler's 1970s recalls to Stellantis.
   */
  const makers = recallMakersFor(company.cik);
  if (makers) {
    await run("nhtsa_recalls", `${makers.map((m) => m.name).join(" | ")} ≥${RECALL_FLOOR} vehicles`, () => fetchRecalls(company.cik));
    // …and the defect investigations NHTSA opened into the same makers, shown with them (batch 66)
    await run("nhtsa_investigations", makers.map((m) => m.name).join(" | "), () => fetchInvestigations(company.cik));
  }

  /**
   * Railroad accidents the company's railroads reported to the FRA, from 1975 (batch 127): a
   * collision, derailment or other train accident with a death, an evacuation or $5,000,000 of
   * damage, a highway-rail crossing collision only with the last two, from the company's first
   * price. Only for the railroads lib/railAccidents.ts maps by hand, each between the days its
   * owner held it: the dataset names a railroad, never a listed company.
   */
  const roads = railRoadsFor(company.cik);
  if (roads) {
    const floor = Number(DAMAGE_FLOOR).toLocaleString("en-US");
    await run("fra_accidents", `${roads.map((r) => r.code).join(" | ")}: a death, an evacuation or ${floor} dollars of damage`, async () => {
      const listed = await firstPriceDay(client, subjectId);
      if (listed === null) return NO_PRICES();
      return fetchRailAccidents(company.cik, { from: listed });
    });
  }

  /**
   * Deaths at mines the company controlled, from 2000 (batch 134): MSHA's Accidents and Mines files,
   * read once a week for every company and the deaths kept (`walkMineAccidents`), then every kept
   * accident under a controller lib/mineAccidents.ts maps to the company by hand, between its days,
   * from its first price. MSHA names a controller, never a listed company.
   */
  const mineControllers = mineControllersFor(company.cik);
  if (mineControllers) {
    await run("msha_accidents", `MSHA controllers ${mineControllers.map((c) => c.id).join(" | ")}: deaths at their mines`, async () => {
      const walked = await walkMineAccidents(client);
      if (walked.due) line("msha_accidents", `files     ${walked.read ?? "not read"}${walked.read === "stored" ? `, ${walked.accidents} fatal accidents` : ""}${walked.stopped ? ` (${walked.stopped})` : ""}`);
      return mineAccidentsFor(client, subjectId, company.cik, walked);
    });
  }

  /**
   * Drug, medical-device and food recalls of Class I and II from the FDA's enforcement report,
   * mid-2012 on (batch 40). Only for the firms lib/fdaRecalls.ts maps by hand, as vehicle makers
   * are: the report names a firm, never a listed company, and a name match would give Hospira's
   * recalls to Pfizer before Pfizer bought it, or Hershey Creamery's to Hershey.
   */
  const fdaFirms = fdaFirmsFor(company.cik);
  if (fdaFirms) {
    await run("fda_enforcement", `${fdaFirms.map((f) => f.search).join(" | ")} (Class I and II)`, () => fetchFdaRecalls(company.cik));
    /**
     * …and the device recalls before the reports begin, 2000 to mid-2012 (batch 144): openFDA's device
     * recall file for the same firms, less the reports' own events, each recall's class read once from
     * the FDA's recall database and kept, a few hundred a run; from the company's first price.
     */
    await run("fda_device_recalls", `${fdaFirms.map((f) => f.search).join(" | ")}: device recalls before 2012-06-20 (Class I and II)`, () =>
      deviceRecallsFor(client, subjectId, company.cik),
    );
  }

  /**
   * The Federal Reserve Board's enforcement actions against the company or a bank it owned:
   * cease-and-desist orders, written agreements, civil money penalties, back to 1989 (batch 69).
   * Only for the banks lib/fedActions.ts maps by hand: the Board names an organisation and its
   * city, never a listed company, and a name match would give a Texas bank's order to Huntington.
   */
  if (fedBanksFor(company.cik)) {
    await run("fed_enforcement", `Federal Reserve actions against ${FED_BANKS[Number(company.cik)].ticker}`, () => fetchFedActions(company.cik));
  }

  /**
   * Justice Department press releases in which the company is a party — a settlement, a plea, a
   * suit against it, an antitrust case over its merger — back to 2009 (batch 32). The API matches
   * a name anywhere in a title, so most hits are about someone else ("Wells Fargo Personal Banker
   * Indicted for Money Laundering"); `releaseNamesParty` keeps a release only when the title makes the company the one
   * acting or acted against. Scored without the model, as a filing is. As for the SEC's releases
   * below, the securities units the company owned count, each between its days, and a bank's notes
   * record is asked nothing (lib/releaseNames.ts, batch 82).
   */
  // a fund's series is no party to any of these: its page knows only the series name, "GROWTH
  // FUND", which names some other firm's case (batch 85, `FUND_SERIES`)
  const fundSeries = fundSeriesId(company.ticker) !== null;
  await run("doj_press", `${justiceQueryNames(company.name, alsoKnownAs, possessive, company.cik).join(" | ")} + the 1996–2008 archive`, async () => {
    if (fundSeries) return FUND_SERIES();
    // from the company's first price on, as the other release rules read (batch 90); a notes
    // record is asked nothing, and a company with no prices yet is asked again on the next run
    const listed = isNotesRecord(company.cik) ? "" : await firstPriceDay(client, subjectId);
    if (listed === null) return NO_PRICES();
    const api = await fetchJusticeReleases(company.name, alsoKnownAs, possessive, company.cik, { from: listed });
    if (isNotesRecord(company.cik)) return api;
    // the releases of 2001–2008, from the Department's archive (batch 94): the months not kept
    // yet, then every kept release naming the company under the names it had that year
    const walked = await walkDojArchive(client);
    const archive = await dojArchiveFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik });
    const answer = withArchive(api, archive ?? [], walked);
    // the archive's years are read whole from the kept months, the API's capped (batch 108)
    return archive ? { ...answer, complete: { before: `${ARCHIVE_LAST_YEAR + 1}-01-01` } } : answer;
  });

  /**
   * The SEC's own press releases in which the company is the party — it is charged, sued or
   * sanctioned, it settles — back to 1997 (batch 73). The newsroom lists releases by year for
   * every company at once, so each past year is read once and kept, and the current year a day
   * after it was last read (`walkSecPress`); the company keeps the kept releases whose headline
   * makes it the party under the names it had that year. Scored without the model, as a Justice
   * Department release is.
   */
  await run("sec_press", `SEC releases naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as the party`, async () => {
    const walked = await walkSecPress(client);
    if (walked.due) {
      line("sec_press", `years     ${walked.read} of ${walked.due} read, ${walked.pages} pages, ${walked.releases} releases stored` +
        (walked.short ? `, ${walked.short} the listing counts but never showed` : "") + (walked.stopped ? ` (${walked.stopped})` : ""));
    }
    return secPressFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The SEC's record of the cases it brings — a litigation release for each step of a suit in
   * court, an administrative proceeding for each order — back to 1995 (batch 83). Like the press
   * releases, both listings are read by year for every company at once (`walkSecCases`), and the
   * company keeps the rows whose caption names it, by its legal name, as a defendant or a
   * respondent, one event a day. Scored without the model.
   */
  await run("sec_cases", `SEC cases naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as a party`, async () => {
    const walked = await walkSecCases(client);
    if (walked.due) {
      line("sec_cases", `years     ${walked.read} of ${walked.due} read, ${walked.pages} pages, ${walked.cases} cases stored` +
        (walked.short ? `, ${walked.short} the listings count but never showed` : "") + (walked.stopped ? ` (${walked.stopped})` : ""));
    }
    return secCasesFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The Federal Reserve Board's own announcements since 2006 (batch 84): an order on an
   * application the company made or that buys it, and a policy release that acts on it — a rescue,
   * a capital plan objected to. One file of every release, read once a process for every company;
   * the company keeps the releases that make it a party by the names it had that year, its legal
   * ones among them. Scored without the model.
   */
  await run("fed_press", `Federal Reserve Board releases naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as a party`, () =>
    fedPressFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }));

  /**
   * The OCC's enforcement actions against the company's banks since 1987 (batch 153, the 2026-11-15
   * proposal 2): the national banks' own regulator's orders, penalties and agreements, where the
   * Board's actions are the holding company's. The OCC's whole list, read once a process for every
   * company; the company keeps the actions against a bank that is it by the caption rule, a bank the
   * release map gives it, or one the OCC names its own way (`OCC_BANKS`, by charter), from its first
   * price, one event a day. Scored without the model.
   */
  await run("occ_actions", `OCC actions against ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} and the banks it owned`, () =>
    occFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }));

  /**
   * The Consumer Financial Protection Bureau's enforcement actions since 2012 (batch 89): its
   * orders and suits against the banks, card issuers, lenders and debt buyers whose consumer
   * business it regulates. The list is read for every company at once (`walkCfpb`), and the company
   * keeps the actions whose respondents are it or a bank it then owned, by the caption rule, one
   * event a day. Scored without the model.
   */
  await run("cfpb", `CFPB actions naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as a respondent`, async () => {
    const walked = await walkCfpb(client);
    if (walked.due) {
      line("cfpb", `list      ${walked.due === "list" ? "read whole" : "newest read"}, ${walked.pages} pages, ${walked.actions} actions stored` +
        (walked.short ? `, ${walked.short} the list counts but never showed` : "") + (walked.stopped ? ` (${walked.stopped})` : ""));
    }
    return cfpbFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The EPA's civil enforcement cases in which the company is a defendant, from the 1970s on
   * (batch 95): EPA's whole case file, read once a month for every company and kept
   * (`walkEpaCases`), then every kept case one of whose defendants is the company by the caption
   * rule, under the names it had that year, from its first price. Every listed defendant gets the
   * case, the owner's rule of 2026-11-05; the orders with no penalty are grouped a row a month.
   */
  await run("epa_cases", `EPA cases naming ${companyNames(company.name, alsoKnownAs).join(" | ")} as a defendant`, async () => {
    const walked = await walkEpaCases(client);
    if (walked.due) line("epa_cases", `file      ${walked.read ?? "not read"}${walked.read === "stored" ? `, ${walked.cases} cases` : ""}${walked.stopped ? ` (${walked.stopped})` : ""}`);
    return epaCasesFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The CPSC's consumer-product recalls naming the company, from 1973 (batch 96): the Commission's
   * whole recall set, read once a week for every company and kept (`walkCpsc`), then every kept
   * recall naming it as maker, importer or distributor, or as a store that sold the product, under
   * the names it had that year, from its first price. Every listed company a recall names gets it,
   * the owner's rule of 2026-11-05; a store's recalls of other makers' products are grouped a row a
   * month.
   */
  await run("cpsc_recalls", `CPSC recalls naming ${companyNames(company.name, alsoKnownAs).join(" | ")}`, async () => {
    const walked = await walkCpsc(client);
    if (walked.due) line("cpsc_recalls", `service   ${walked.stopped ? `not read (${walked.stopped})` : `read, ${walked.recalls} recalls`}`);
    return cpscFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The CFTC's enforcement actions in which the company is the party, from 1995 (batch 97): the
   * Commission's list, read whole once a year and its newest page once a day for every company
   * (`walkCftc`), then every kept action whose title makes the company the party by the Justice
   * Department's rule, under its names that year and the units it then owned, from its first price.
   */
  await run("cftc", `CFTC actions naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as the party`, async () => {
    const walked = await walkCftc(client);
    if (walked.due) line("cftc", `list      ${walked.due === "list" ? "read whole" : "newest read"}, ${walked.pages} pages, ${walked.actions} actions stored${walked.stopped ? ` (${walked.stopped})` : ""}`);
    return cftcFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The EEOC's suits and settlements (batch 152, the 2026-11-15 proposal 1): the Commission's newsroom
   * listing, read whole once a year and its newest page once a day for every company (`walkEeoc`), then
   * every kept release whose title makes the company the party by the Justice Department's rule or the
   * Commission's own title shapes, under its names that year and the units it then owned, from its
   * first price. An undated release its names keep has its own page read once for its day.
   */
  await run("eeoc_press", `EEOC releases naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")} as the party`, async () => {
    const walked = await walkEeoc(client);
    if (walked.due) line("eeoc_press", `list      ${walked.due === "list" ? "read whole" : "newest read"}, ${walked.pages} pages, ${walked.releases} releases stored${walked.stopped ? ` (${walked.stopped})` : ""}`);
    return eeocFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The NLRB's Board decisions in the company's own cases (batch 161, the 2026-11-18 proposal 2): the
   * Board's decision listing, read whole once a year in the NLRB's night window and its newest page once a
   * day for every company, asked once a process (`walkNlrbOnce`, batch 164), then every kept decision whose caption names the company, under its
   * names that year and the units it then owned, from its first price; a case against a union makes no row.
   */
  await run("nlrb_decisions", `NLRB decisions in cases of ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, async () => {
    const walked = await walkNlrbOnce(client);
    if (walked.due || walked.stopped) line("nlrb_decisions", `list      ${walked.due === "list" ? "read whole" : walked.due === "newest" ? "newest read" : "not read"}, ${walked.pages} pages, ${walked.decisions} decisions stored${walked.stopped ? ` (${walked.stopped})` : ""}`);
    return nlrbFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  /**
   * The SEC News Digest's entries on the company, 1956–1993 (batch 102): the Digest's archive, each
   * year's page and each issue's PDF read once for every company, a run's share at a time, and kept
   * (`walkDigest`), then every kept entry whose party is the company under the names its EDGAR record
   * (or a predecessor's) had on the issue's day, and no other company's name that day, from its
   * first price. The 8-K reports listed are grouped a row a month.
   */
  await run("sec_digest", `SEC News Digest entries naming ${company.name} under its names of 1956–1993`, async () => {
    const walked = await walkDigest(client);
    if (walked.years || walked.issues || walked.missing || walked.stopped) {
      line("sec_digest", `archive   ${walked.years} year pages, ${walked.issues} issues read (${walked.entries} entries)` + (walked.missing ? `, ${walked.missing} missing` : "") +
        (walked.left !== undefined ? `, ${walked.left} left` : "") + (walked.stopped ? ` (${walked.stopped})` : ""));
    }
    return digestFor(client, subjectId, { edgarName: company.name, alsoKnownAs, cik: company.cik, fundSeries }, walked);
  });

  /**
   * The FDA's new-drug approvals naming the company as the applicant, from 1985 (batch 105): the
   * committed compilation, read once a year, matched under the names it had that year, the FDA
   * recall map's firms and the units it then owned, from its first price. No request.
   */
  await run("fda_approvals", `FDA new-drug approvals whose applicant is ${company.name}`, () =>
    fdaApprovalsFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The Labor Department's trade adjustment certifications, 1975–2022 (batch 159, the 2026-11-18
   * proposal 1): its rulings that a named plant's or office's job losses came from foreign trade. The
   * committed file, closed since 2022, matched by the caption rule under the names the company had that
   * year, the release map's units of the day and its own units (`TAA_UNITS`), from its first price, one
   * event a day. No request.
   */
  await run("dol_taa", `Labor Department trade adjustment certifications of ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    taaFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The antitrust agencies' early terminations of the merger waiting period, 1994 on (batch 166, the
   * 2026-11-22 proposal 1): every grant naming the company as the acquiring person, the acquired person or
   * an acquired entity, from the committed file read monthly, matched by the caption rule under the names
   * the company had that year and the release map's units of the day, from its first price, one event a
   * day. No request.
   */
  await run("hsr_early", `early terminations of the merger waiting period naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    hsrFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The ITC's Section 337 investigations, 1995 on (batch 167, the 2026-11-22 proposal 2): every
   * investigation naming the company as a complainant or a respondent, from the committed file read
   * monthly, by the merger notices' rule, from its first price; a row a day for those instituted and one for
   * those decided on the merits, a settlement or a withdrawal a line on the institution's row. No request.
   */
  await run("itc_337", `ITC Section 337 investigations naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    itcFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The FDA's own press releases and talk papers, 1962–2014 (batch 169, the 2026-11-22 proposal 3): every
   * document in the committed file naming the company and at most one other listed company, each read by hand
   * once, from its first price, one event a day; a release of a day the page holds one of its approvals joins
   * that approval's row instead (`fda_approvals` above). No request.
   */
  await run("fda_history", `FDA press releases and talk papers naming ${company.name}`, () =>
    fdaHistoryFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The FDA's 510(k) clearances and De Novo grants, 1976 on (batch 172, the 2026-11-22b proposal 1): every decision
   * in the committed file whose applicant is the company on its day by the approvals' rule, less the names read by
   * hand, from its first price; one row a company a month, a De Novo grant its own (the owner's call). No request.
   */
  await run("fda_clearances", `FDA 510(k) clearances whose applicant is ${company.name}`, () =>
    fdaClearancesFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The Federal Reserve's actions on the company's deals, 1996 on (batch 173, the 2026-11-22b proposal 2): every
   * action of the Board's weekly H.2 release in the committed file on an acquisition, a merger, a change in control, a
   * new holding company, an activity or a financial holding company election naming the company as the applicant or
   * the company acquired, by the merger notices' rule, its namesakes refused by city, from its first price; one row a
   * day, a Board action of a day the page holds the Board's own release a line on that row (`fed_press` above). No
   * request.
   */
  await run("fed_h2", `Federal Reserve actions on applications naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    fedH2For(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The European Commission's merger notifications, 1990 on (batch 174, the 2026-11-22b proposal 3): every notification
   * in the committed file whose first paragraph names the company in full, by the merger notices' rule, from its first
   * price; one row a day, the day the Commission received it, its first-phase clearance a line on that row (the owner's
   * call). No request.
   */
  await run("eu_mergers", `EU merger notifications naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    euMergersFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The Supreme Court's decisions, 1962 on (batch 176, the 2026-11-22c proposal 1): every case of the U.S. Reports and the
   * Court's slip lists in the committed file whose name gives the company as a party, by the merger notices' rule with a
   * legal word or a name of two words or more, from its first price; one row a day, the Court's disposition and the
   * company's side on it. No request.
   */
  await run("supreme_court", `Supreme Court decisions naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    supremeCourtFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The European Commission's competition decisions, 1973 on (batch 177, the 2026-11-22c proposal 2): every antitrust and
   * cartel decision in the committed file addressed to the company by name, with the fines its text states, and every
   * State aid notice and decision naming it as the beneficiary, by the merger notices' rule, from its first price; one
   * row a day. No request.
   */
  await run("eu_antitrust", `EU competition decisions naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    euAntitrustFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The EU courts' judgments, 1954 on (batch 183, the 2026-11-22c proposal 3, call (a)): every judgment in the committed
   * file naming the company as a party, by the merger notices' rule, from its first price, trade mark cases against the
   * EU's IP office and staff cases left out; one row a day with the operative part. No request.
   */
  await run("eu_courts", `EU court judgments naming ${[...companyNames(company.name, alsoKnownAs), ...releaseNamesAsked(company.cik)].join(" | ")}`, () =>
    euCourtsFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * Big investors' 13F holdings changes in the page's own security, 2013 on (batch 179, the owner's call of 2026-11-24):
   * a summary row each quarter naming the biggest buyers and sellers, on the reports' deadline, and a row for each
   * manager whose change equals 1% or more of the company's shares, on its report's day; by the ticker its CUSIP has,
   * from the first price. No request.
   */
  await run("inst_13f", `13F holdings changes in ${company.ticker}`, () =>
    instHoldingsFor(client, subjectId, { edgarName: company.name, alsoKnownAs, cik: company.cik, ticker: company.ticker, fundSeries }),
  );

  /**
   * Mutual funds' and ETFs' N-PORT holdings changes, 2019 on (batch 180, with 13F's call): on a fund's page its own
   * reports naming its biggest purchases and sales, on a company's each fund whose change equals 1% or more of the
   * company's shares, each on the report's filing day; from the first price. No request.
   */
  await run("fund_nport", `N-PORT fund holdings changes for ${company.ticker}`, () =>
    fundHoldingsFor(client, subjectId, { edgarName: company.name, alsoKnownAs, cik: company.cik, ticker: company.ticker, fundSeries }),
  );

  /**
   * Insiders' open-market purchases and sales of the company's shares, 2006 on (batch 181, the owner's call of 2026-11-24
   * reversing 2026-10-18's): one row a filing day naming each officer, director and 10% owner who bought or sold, by its
   * CIK and its predecessors' records to their handover days, from the first price. No request.
   */
  await run("insider_trades", `insider trades in ${company.ticker}`, () =>
    insiderTradesFor(client, subjectId, { edgarName: company.name, alsoKnownAs, cik: company.cik, ticker: company.ticker, fundSeries }),
  );

  /**
   * The FDA's later approvals of those drugs, each efficacy supplement on its day (batch 115): the
   * committed Drugs@FDA file, read monthly, where the drug never left the company and the applicant
   * was the company, its firm or its unit that day, from its first price. No request.
   */
  await run("fda_supplements", `FDA efficacy supplements to drugs ${company.name} held`, () =>
    fdaSupplementsFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }),
  );

  /**
   * The FDA's warning letters addressed to the company, from 2021 (batch 140): the whole list read
   * once a week for every company and kept (`walkWarningLetters`), then every kept letter whose
   * addressee is the company on its issue day by the approvals' rule, or by the letters' hand list,
   * from its first price. One row a day.
   */
  await run("fda_warning_letters", `FDA warning letters addressed to ${company.name}`, async () => {
    const walked = await walkWarningLetters(client);
    if (walked.due) line("fda_warning_letters", `list      ${walked.read ?? "not read"}${walked.read === "stored" ? `, ${walked.letters} letters in ${walked.pages} pages` : ""}${walked.stopped ? ` (${walked.stopped})` : ""}`);
    return warningLettersFor(client, subjectId, { edgarName: company.name, alsoKnownAs, possessive: dojPossessive(company.name, possessive), cik: company.cik, fundSeries }, walked);
  });

  // GDELT phrase-quotes the query, so the full SEC legal title ("Ford Motor Co") matches no
  // headline that says "Ford" — the common name is the query, exactly as the comment above
  // promised and the historical sources below already do.
  if (alsoKnownAs.length) line("names", `headlines also scored by ${alsoKnownAs.map((n) => `"${n}"`).join(", ")}`);
  // a name GDELT refuses as too short ("Visa", "CSX") is asked with its legal form ("Visa Inc"), a
  // possessive in the form GDELT holds ("DOMINO PIZZA"), and one that drowns newest-first by
  // relevance ("MCDONALD")
  const { query: newsQuery, byRelevance } = gdeltNewsPlan(company.name, possessive, alsoKnownAs);
  const asked = gdeltNames(newsQuery, alsoKnownAs, byRelevance).join(" | ") + (byRelevance ? " (by relevance)" : "");
  await run("gdelt", asked, () => fetchNews(newsQuery, alsoKnownAs, { byRelevance }), (e) =>
    // dedupe BEFORE capping: syndicated copies of one wire story must not burn cap slots
    collapseNearDuplicates(e).slice(0, 75)
  );
  // …and the months before its newest hundred, by relevance, a run's worth at a time (batch 57).
  // An enrichment: if it fails, the company keeps what the hourly ask found.
  try {
    const older = await backfillNews(client, subjectId, { query: newsQuery, alsoKnownAs, byRelevance, scoring });
    if (older.due) {
      line("gdelt", `older     ${older.read} of ${older.due} months asked, ${older.stories} stories kept, ${older.left} left` +
        (older.stopped ? ` (${older.stopped})` : ""));
    }
  } catch (err) {
    line("gdelt", `older     skipped: ${(err as Error).message}`);
  }

  /**
   * The company's story predates its ticker.
   *
   * Wikipedia history and its cited articles cover the run-up to going public, which filings and
   * news feeds cannot reach — it is what fills the "Before the chart" section. The page path
   * fetched this on every company render and the scheduler cut-over dropped it, so a company
   * ingested since has had no history at all.
   *
   * It doubles as the plausibility floor for the two historical sources below: "Apple" in an
   * 1890 newspaper is the fruit, and without a founding year there is no way to tell.
   */
  let story: Awaited<ReturnType<typeof getTopicTimeline>> = null;
  let storyDown: WikipediaUnavailable | null = null;
  if (due.has("wikipedia")) {
    try {
      story = await getTopicTimeline(name);
    } catch (err) {
      // An unanswered Wikipedia is logged and backed off like any throttled source (NC-146);
      // anything else stays what it always was here — an enrichment that did not arrive.
      if (err instanceof WikipediaUnavailable) storyDown = err;
    }
  }
  if (!due.has("wikipedia")) {
    line("wikipedia", `fresh     inside its ${ttlFor("wikipedia")} min window`);
  } else if (storyDown) {
    const down = storyDown;
    await run("wikipedia", name, async () => ({
      events: [],
      outcome: wikiOutcome(down),
      httpStatus: down.status,
      detail: down.message,
    }));
  } else if (story) {
    const found = story;
    line("wikipedia", `resolved  “${found.title}” (${found.events.length} events)`);
    await run("wikipedia", name, async () => ({
      events: found.events,
      outcome: found.events.length ? "ok" : "empty",
      httpStatus: 200,
    }));
    // The lede was fetched with the story and thrown away (2026-10-17 proposal 5).
    const lede = companyLede(name, found);
    if (lede) {
      await client.query("UPDATE subjects SET summary = $2, wikipedia_title = $3 WHERE id = $1", [
        subjectId,
        lede.summary,
        lede.title,
      ]);
    }
    line(
      "lede",
      lede
        ? `kept from “${lede.title}”`
        : found.summary.trim()
          ? `not kept — “${found.title}” does not answer “${name}”`
          : "none in the article"
    );
  } else {
    line("wikipedia", "no article resolved for this company");
  }

  /**
   * The two historical sources, both floored on the company's first recorded year.
   *
   * No founding year means no floor, and without one the newspaper scans are OCR noise — "Apple"
   * in an 1890 paper is the fruit. The floor rides on the Wikipedia story, so these run in the
   * same pass it does; their own windows (a week, a day) are longer than Wikipedia's, so a run
   * that finds Wikipedia fresh would have found these fresh too.
   */
  const firstStoryYear = story?.events[0]?.date ? Number(story.events[0].date.slice(0, 4)) : null;
  if (firstStoryYear) {
    await run("loc_chronam", name, () => fetchPressMentions(name), (evts) =>
      dropImplausiblePress(evts, firstStoryYear)
    );
    // Archived material about the company itself — annual reports, catalogues, advertising.
    await run("internet_archive", name, () => fetchArchiveItems(name), (evts) =>
      dropImplausiblePress(evts, firstStoryYear)
    );
  } else if (story) {
    /**
     * No founding year, so no subject-derived floor — but "no floor" is not the answer either.
     *
     * This branch used to pass the items straight through with only a cap, on the stated grounds
     * that "archive metadata is catalogued rather than OCR-guessed, so a wrong date is a rarity
     * there". Measured against the live archive on 2026-08-12, it is not a rarity: 12 of 48
     * `"Ford Motor"` items were pre-1900 for a company founded in 1903, five of them stamped
     * 1770. The same `dropImplausiblePress` the branch above uses now applies here, against the
     * weakest floor that is still true of every company.
     */
    await run("internet_archive", name, () => fetchArchiveItems(name), (evts) =>
      dropImplausiblePress(evts, ABSOLUTE_FLOOR.company)
    );
  }

  /**
   * Currents' present-day headlines under the company's names (batch 189, the owner's call of
   * 2026-11-26), in the place Yahoo's per-ticker feed held until that day. Asked only while the
   * registry clears the source, which it does not yet (see its row), and only with a key on the
   * host. One request a company a day, and none once the day's 250 are spent or Currents has
   * refused one today: its quota is the account's, not a company's, so the count is every
   * company's requests since 00:00 UTC, when it resets.
   */
  if (INGESTABLE_SOURCES.has("currents")) {
    const asked = [name, ...alsoKnownAs];
    const keyed = licensedKey("CURRENTS_API_KEY", "currents") !== null;
    // counted only when a request would follow: inside its window the runner says so and asks nothing
    const left = keyed && due.has("currents") ? await dailyBudgetLeft(client, "currents") : null;
    if (!keyed) line("currents", "skipped   no CURRENTS_API_KEY set");
    else if (left !== null && left <= 0) line("currents", `skipped   the day's ${QUOTAS.currents.perDay} requests are spent; they reset at 00:00 UTC`);
    else await run("currents", asked.join(" | "), () => fetchCurrentsNews(asked, scoring.aliases), (e) => collapseNearDuplicates(e));
  }

  return { ingested: true };
}

/**
 * The company's daily closes (NC-103, NC-077), read before the sources that begin at its first
 * price: the Federal Register's years, the SEC's releases and GDELT's months each start there,
 * and on a company's first ingest, read last, they found none, and the SEC's releases were
 * marked read for a day (the 2026-10-30 audit's finding 4).
 */
async function companyPrices(
  client: PoolClient,
  subjectId: number,
  company: { ticker: string },
  due: Set<SourceKey>,
  scoring: ScoringContext
): Promise<void> {
  /**
   * Prices under a key of their own (NC-103). They shared the RSS feed's window and were never
   * logged, so a refused or empty chart fetch left no trace: the Sources panel showed Yahoo as
   * fine, nothing backed off, and the company page — which leads with the chart — had nothing to
   * draw. Now the fetch is windowed, backed off and logged like every other source.
   */
  if (!due.has("yahoo_prices")) {
    line("yahoo_prices", `fresh     inside its ${ttlFor("yahoo_prices")} min window`);
    return;
  }
  await assertCommercialOk(client, "yahoo_prices");
  const priceBackoff = await shouldBackOff(client, "yahoo_prices", subjectId, BACKOFF_MINUTES);
  if (priceBackoff) {
    line("yahoo_prices", `skipped   last attempt ${priceBackoff}, within ${BACKOFF_MINUTES} min backoff`);
    return;
  }

  /**
   * Every daily close Yahoo holds, read once; routine refreshes then read ten years, which is
   * all a new close needs (NC-077). Yahoo's daily data begins in 1962, so for an older company
   * that is where the chart starts, not its listing. A chart used to begin ten years before the company's first
   * ingest and never earlier, so a 2001 filing or a 1994 Fed decision had no price under it.
   * Read whole, the history replaces what was stored, so every close carries one adjustment.
   */
  const complete = await hasFullPriceHistory(client, subjectId, company.ticker);
  let daily = await fetchDailyPrices(company.ticker, complete ? "10y" : "full");
  let replace = !complete && daily.outcome === "ok";
  let dropBefore: string | undefined;
  // A split we have not seen re-adjusts every earlier close; re-read the whole history so rows
  // older than the 10-year window do not keep the old adjustment (NC-156).
  if (complete && (await splitNeedsFullHistory(client, subjectId, daily.points, splitsIn(daily.actions)))) {
    const full = await fetchDailyPrices(company.ticker, "full");
    if (full.outcome === "ok") {
      daily = { ...full, actions: daily.actions };
      replace = true;
      line("yahoo_prices", `new split — re-read the full history (${full.points.length} closes)`);
    } else {
      dropBefore = daily.points[0].time;
      line("yahoo_prices", `new split — full history unavailable (${full.outcome}); dropping closes before ${dropBefore}`);
    }
  }

  const stats = emptyStats();
  await client.query("BEGIN");
  try {
    await writePrices(client, subjectId, daily.points, { replace, dropBefore });
    // Dividends and splits ride the same chart response, so they cost no extra request.
    for (const ev of daily.actions) await upsertEvent(client, ev, subjectId, stats, scoring);
    await logFetch(
      client,
      "yahoo_prices",
      subjectId,
      // a whole history is logged as one, which is how the next run knows it need not ask again
      replace ? fullHistoryQuery(company.ticker) : company.ticker,
      daily.outcome,
      daily.points.length,
      daily.httpStatus,
      daily.detail
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
  const withVolume = daily.points.filter((p) => p.volume != null).length;
  line(
    "yahoo_prices",
    daily.outcome === "ok"
      ? `ok        ${daily.points.length} daily closes (${withVolume} with volume), ${daily.actions.length} corporate actions`
      : `${daily.outcome.padEnd(9)} ${daily.detail ?? "no closes"}`
  );
}

/**
 * Regulatory events for a whole sector. These link to the industry subject, not to any
 * member company — an export-control rule is a semiconductor event that happens to
 * matter to Nvidia, not an Nvidia event.
 *
 * Inside its window the Federal Register is not re-asked, as on every other path — this runs on
 * the hourly schedule now, and the source's window is a day. Either way the subject is stamped as
 * worked, or `refresh.ts`'s oldest-first order would keep every sector at the head of the queue.
 */
export async function ingestIndustry(client: PoolClient, slug: string): Promise<IngestOutcome> {
  console.log(`\nindustry: ${slug}`);
  const { rows } = await client.query(
    `SELECT id, display_name, sic FROM subjects WHERE slug = $1 AND kind = 'industry'`,
    [slug.toLowerCase()]
  );
  if (!rows[0]) {
    console.log("  no such industry — ingest a member company first to create it");
    return { ingested: false, reason: "no such industry" };
  }
  const subjectId = Number(rows[0].id);
  if (!(await dueSources(client, subjectId, ["federal_register"])).has("federal_register")) {
    line("federal_register", `fresh     inside its ${ttlFor("federal_register")} min window`);
    await touchSubject(client, subjectId);
    return { ingested: true };
  }
  const { rows: aliasRows } = await client.query(
    "SELECT alias FROM subject_aliases WHERE subject_id = $1",
    [subjectId]
  );
  const query = regulationQueryFor(
    rows[0].display_name,
    aliasRows.map((a) => a.alias)
  );

  const { rows: memberRows } = await client.query(
    `SELECT count(*) AS n FROM subject_members WHERE industry_id = $1`,
    [subjectId]
  );
  line("subject", `#${subjectId} ${rows[0].display_name} (SIC ${rows[0].sic}, ${memberRows[0].n} members)`);
  line("query", `"${query}"`);

  await runSource(client, "federal_register", subjectId, query, () => fetchRegulations(query));
  await touchSubject(client, subjectId);
  return { ingested: true };
}

/**
 * On-chain ingest. Crypto assets are `topic` subjects (they have no CIK or ticker, so the
 * company kind is barred by the schema and would be a lie anyway) that happen to carry a price
 * series — which is what lets a halving be read against the BTC chart.
 */
/**
 * Record which sectors a crypto subject belongs to.
 *
 * Runs after the subject exists, because membership needs its id — and silently does nothing for
 * a subject no sector claims, which is most of them.
 */
async function linkCryptoSectors(client: PoolClient, slug: string): Promise<void> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM subjects WHERE slug = $1`,
    [slug]
  );
  if (!rows[0]) return;
  for (const sector of sectorsFor(slug)) {
    await linkToSector(client, Number(rows[0].id), {
      slug: sector.slug,
      displayName: sector.displayName,
      summary: sector.summary,
    });
  }
}

/**
 * Every source an on-chain subject draws from, prices included. DefiLlama's incident list is not
 * one since batch 186: its terms are personal and non-commercial (lib/onchain/index.ts,
 * `WITHHELD_ONCHAIN_FEEDS`).
 */
const ONCHAIN_SOURCES: readonly SourceKey[] = ["onchain", "snapshot", "yahoo_prices"];

export async function ingestOnchain(client: PoolClient, which: string): Promise<IngestOutcome> {
  const targets = which === "all" ? CRYPTO_SUBJECTS : CRYPTO_SUBJECTS.filter((c) => c.slug === which);
  if (!targets.length) {
    console.error(`unknown on-chain subject "${which}"`);
    process.exit(2);
  }

  for (const asset of targets) {
    console.log(`\n${asset.displayName} (${asset.slug})`);
    const subjectId = await upsertSubject(client, {
      kind: "topic",
      slug: asset.slug,
      displayName: asset.displayName,
      summary: asset.summary,
      firstEventOn: asset.firstEventOn,
    });
    for (const alias of asset.aliases) {
      await client.query(
        `INSERT INTO subject_aliases (subject_id, alias) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [subjectId, alias.toLowerCase()]
      );
    }

    const assetCtx = { kind: "topic" as const, displayName: asset.displayName };
    const assetScoring: ScoringContext = {
      subject: assetCtx,
      aliases: aliasesFor(assetCtx, asset.aliases),
    };
    /**
     * Windows and back-off, as every other path has them. This path called neither, so every
     * crypto subject re-fetched mempool.space, Etherscan, Snapshot, the whole DefiLlama hacks file
     * and its Yahoo prices on every hourly run — about 24x the windows the quota report assumes
     * (NC-147). A feed is asked only when it is due and not backing off.
     */
    const due = await dueSources(client, subjectId, ONCHAIN_SOURCES);
    for (const key of ONCHAIN_SOURCES) {
      if (!due.has(key)) {
        line(key, `fresh     inside its ${ttlFor(key)} min window`);
        continue;
      }
      const backoff = await shouldBackOff(client, key, subjectId, BACKOFF_MINUTES);
      if (backoff) {
        due.delete(key);
        line(key, `skipped   last attempt ${backoff}, within ${BACKOFF_MINUTES} min backoff`);
      }
    }

    /**
     * Each feed under its own source key: licence-checked as the key its rows are stored under
     * (governance is `snapshot`, incidents `defillama` — only `onchain` was ever checked, NC-148),
     * and logged with its real outcome, so an explorer outage is an error rather than an empty
     * fetch (NC-142).
     */
    for (const { sourceKey, result } of await fetchOnchainFor(asset.slug, due)) {
      await assertCommercialOk(client, sourceKey);
      const stats = emptyStats();
      await client.query("BEGIN");
      try {
        for (const ev of result.events) await upsertEvent(client, ev, subjectId, stats, assetScoring);
        await logFetch(
          client,
          sourceKey,
          subjectId,
          asset.slug,
          result.outcome,
          result.events.length,
          result.httpStatus,
          result.detail
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
      report(sourceKey, result.outcome, stats);
    }

    // Sector membership, so /industry/sector-stablecoins aggregates every issuer's supply moves.
    await linkCryptoSectors(client, asset.slug);

    // Yahoo quotes crypto under `BTC-USD` — the same chart endpoint companies use, so the
    // price series and its overlays come for free. Windowed like a company's prices, and logged
    // so the window has something to read.
    if (asset.yahooSymbol && due.has("yahoo_prices")) {
      // the whole series once, then ten years — as companies do (NC-077); Bitcoin's starts in 2014
      const complete = await hasFullPriceHistory(client, subjectId, asset.yahooSymbol);
      const daily = await fetchDailyPrices(asset.yahooSymbol, complete ? "10y" : "full");
      const whole = !complete && daily.outcome === "ok";
      await client.query("BEGIN");
      try {
        await writePrices(client, subjectId, daily.points, { replace: whole });
        await logFetch(
          client,
          "yahoo_prices",
          subjectId,
          whole ? fullHistoryQuery(asset.yahooSymbol) : asset.yahooSymbol,
          daily.outcome,
          daily.points.length,
          daily.httpStatus,
          daily.detail
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
      line(
        "yahoo_prices",
        daily.outcome === "ok"
          ? `ok        ${daily.points.length} daily closes for ${asset.yahooSymbol}`
          : `${daily.outcome.padEnd(9)} ${daily.detail ?? "no closes"}`
      );
    }
  }
  return { ingested: true };
}

/** Both economy feeds, onto the one subject that holds them (lib/macro.ts). */
const MACRO_SOURCES: readonly SourceKey[] = ["fed_fomc", "bls_cpi"];

/**
 * Fed policy statements and CPI releases (NC-080). A scheduled run reads the current calendar and
 * the CPI archive inside their daily windows. The FOMC years before the calendar's — back to
 * 1994 — are read once: when the subject holds no statement from before 1995, or when asked
 * (`--macro history`), in which case the window is not waited on.
 */
export async function ingestMacro(client: PoolClient, opts: { history?: boolean } = {}): Promise<IngestOutcome> {
  console.log(`\n${MACRO_SUBJECT.displayName} (${MACRO_SUBJECT.slug})`);
  const subjectId = await upsertSubject(client, {
    kind: "topic",
    slug: MACRO_SUBJECT.slug,
    displayName: MACRO_SUBJECT.displayName,
    summary: MACRO_SUBJECT.summary,
  });
  const ctx = { kind: "topic" as const, displayName: MACRO_SUBJECT.displayName };
  const scoring: ScoringContext = { subject: ctx, aliases: aliasesFor(ctx, []) };

  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*) AS n
       FROM events e
       JOIN event_subjects es ON es.event_id = e.id AND es.subject_id = $1
       JOIN event_attestations a ON a.event_id = e.id
       JOIN sources s ON s.id = a.source_id AND s.key = 'fed_fomc'
      WHERE e.occurred_on < '1995-01-01'`,
    [subjectId]
  );
  const history = Boolean(opts.history) || Number(rows[0]?.n ?? 0) === 0;

  const due = await dueSources(client, subjectId, MACRO_SOURCES);
  const run = runnerFor(client, subjectId, due, scoring);
  if (opts.history) {
    await runSource(client, "fed_fomc", subjectId, "FOMC calendar + history", () => fetchFomcStatements({ history: true }), undefined, scoring);
  } else {
    await run("fed_fomc", history ? "FOMC calendar + history" : "FOMC calendar", () => fetchFomcStatements({ history }));
  }
  await run("bls_cpi", "CPI release archive", fetchCpiReleases);
  await touchSubject(client, subjectId);
  return { ingested: true };
}

async function main() {
  const topic = arg("topic");
  const ticker = arg("ticker");
  const industry = arg("industry");
  const onchain = arg("onchain");
  // `--macro` alone reads what is due; `--macro history` re-reads every FOMC year since 1994
  const macroAt = process.argv.indexOf("--macro");
  const macro = macroAt >= 0 ? { history: process.argv[macroAt + 1] === "history" } : null;
  if (!topic && !ticker && !industry && !onchain && !macro) {
    console.error(
      "usage: npm run ingest -- --topic <name> | --ticker <SYMBOL> | --industry <sic-slug>\n" +
        `                       | --onchain <${CRYPTO_SUBJECTS.map((c) => c.slug).join("|")}|all>\n` +
        "                       | --macro [history]"
    );
    process.exit(2);
  }

  const client = await getPool().connect();
  try {
    await ensureSources(client);
    if (topic) await ingestTopic(client, topic);
    if (ticker) await ingestCompany(client, ticker.toUpperCase());
    if (industry) await ingestIndustry(client, industry);
    if (onchain) await ingestOnchain(client, onchain.toLowerCase());
    if (macro) await ingestMacro(client, macro);
  } finally {
    client.release();
    await closePool();
  }
  console.log("\ndone.");
}

// Guarded so `scripts/refresh.ts` can import the per-subject ingesters without the CLI running
// as a side effect of the import.
if (require.main === module) {
  main().catch((err) => {
    // A configuration problem is a sentence, not a stack; anything else keeps its stack,
  // because hiding a real fault to look tidy is how it becomes hard to diagnose.
  const known = configProblem(err);
  console.error(known ? `
ingest failed: ${known}` : err);
    process.exit(1);
  });
}
