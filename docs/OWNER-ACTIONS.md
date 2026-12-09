# What needs you

**A view of `docs/MASTER-CHECKLIST.md`, not a second checklist.** Deliberately no checkboxes here
— items are ticked in the master checklist, and two lists that can disagree are worse than one
long one. This exists because that file is ~1,100 lines and mixes work that can be done in a
build container with work only you can do. This is the second kind, in the order I'd do it.

**Last updated:** 2026-11-05 (batch 100)

---

## 1. Verify, before deciding anything (~30 min)

Nothing below this line can be judged until this is done. **No adapter in the last 23 commits has
ever made a live request** — egress is blocked from the build container by policy, so every
payload shape comes from published documentation and is pinned against canned responses. The
checks prove the parsing, not the endpoints.

> **Partly overtaken by events, 2026-08-12.** Egress from the build container is now mostly open,
> and the keyless feeds have been exercised live for the first time: Yahoo **prices**, Wikipedia,
> SEC EDGAR, Federal Register, Internet Archive, Snapshot and DefiLlama all answer, and their
> payloads parse. Still blocked here: Yahoo's **news** RSS host, the Wayback CDX host, and
> Wikidata; GDELT answers but throttles hard. **It found a real defect on the first call** — every
> year-only Internet Archive item was being drawn on a specific 1 January — which is the argument
> for §1 rather than against it. Two things are unchanged and still yours: **the licensing half
> below is untouched by any of this**, and this should still be run **from the production host**,
> because several sources behave differently from datacenter IPs. See the correction table at the
> top of the master checklist.

```bash
npm run check:live -- --strict # pass/fail: each keyless source asked a question with a known answer
npm run check:feeds            # defaults to BABA
npm run check:feeds NVDA       # a second company
npm run check:feeds bicycle    # a topic — different code path
npm run verify:addresses       # the on-chain address book, against the chain
```

`check:live` is the one that can fail (NC-038). It sorts every source into PASS, FAIL (it
answered wrong: a bug or a changed API), UNREACHABLE (no connection or a throttle) or SKIPPED (a
key is not set). `--strict` makes anything but PASS fail the run. On the production host that is
the bar: a source that cannot be reached from where the site runs is a launch problem.
`check:feeds` stays the per-subject report of what each feed returns.

Run from the **production host, not a laptop** — several sources behave differently from
datacenter IPs, and that is a checklist item in its own right.

Each feed reports one of three things, and the distinction is the point: `✓ N articles`,
`⚠ 0 articles` (reachable but empty — key or plan wrong), or `— no KEY set` (deliberately off).

**Three specific things to look at:**

| What | Why it matters |
| --- | --- |
| ~~**Stablecoin + USDT supply**~~ | **Off since batch 186** (your call of 2026-11-25): Etherscan's free plan is for personal and research use only, so no ingest run starts these feeds and there is nothing to verify. They come back only with a commercial Etherscan plan. |
| **BYO feed keys** (NYT/Guardian) | Needs a browser, not `check:feeds`. Settings → News feed keys → paste a real key → load a company page. **A CORS rejection looks identical to a wrong key: no articles, no error.** |
| **Governance + USDT** | `check:feeds` reports per space and per token, so a zero is visible rather than assumed. A wrong Snapshot space id returns an empty list that reads as a quiet month. |

## 2. Turn on the scheduler (blocks everything)

**First, set the build's contact address** (2026-11-05, batch 92): `NEWS_CHARTS_CONTACT=<the address
made for this build>` in `.env.local` on every host that runs ingest. Every request to a public
service sends it in its User-Agent (`lib/contact.ts`). The SEC refuses EDGAR requests that carry no
contact, so without it filings, the SEC's releases and its cases stop arriving. On 2026-11-12 you
asked that your personal address be used for now; on 2026-11-13 you made an address for the project,
and since then that one is set as `NEWS_CHARTS_CONTACT` in the build session's `.env.local`, which git
ignores and nothing commits, in place of the personal one. The same line, with the project's address,
goes in each host's. Neither address is written in the code.

**And install poppler's `pdftotext`** on the same host (batch 102): the SEC News Digest's issues are
scanned PDFs, and the walk reads their text with it. Without it the walk asks nothing and the
Digest's step reports an error each run; every other source runs as before.

`npm run refresh`, hourly. Cron, a GitHub Actions workflow, or the host's scheduler.

**Nothing runs this automatically yet.** Pages read the database — the only fetch on the page path
is one bounded gather the first time a subject is visited — so this is the only thing that
refreshes a chart — and a scheduler that is not running looks exactly like a
quiet news week. Until it runs, the corpus only changes when you run it by hand.

Before the first run on a new deploy, apply the schema: `npm run db:migrate` (db/021–039: the
October ledger batches and the sources of November — the SEC's and the Justice Department's
releases, the Board's and the CFPB's actions, EPA's cases, the CPSC's recalls and the CFTC's
actions each keep their own tables; 031, from batch 63, keeps which past years of a company's
Federal Register documents have been read).

```bash
npm run refresh -- --dry-run   # what it would touch, spending nothing
npm run refresh                # for real
npm run cost-report            # what it actually spent, against each free tier
```

## 3. The licensing decisions (the real blocker)

**Every free tier you are on is non-commercial.** Nine calls, each with three possible answers:
upgrade, drop the key at launch, or — for NYT and the Guardian only — ship BYO-key. Six were
decided on 2026-10-19 (the aggregators, dropped). On **2026-11-25** the published terms were read
again and you made four more calls; the record, with the quoted terms, is
[`docs/decisions/2026-11-25-source-licences.md`](decisions/2026-11-25-source-licences.md). On
**2026-11-26** you chose from
[`docs/proposals/2026-11-26-prices-and-news-licensing.md`](proposals/2026-11-26-prices-and-news-licensing.md):
Tiingo for prices, and for news to drop Yahoo's feed, put each company's own press release on its
8-K row (already there since October, as it turned out; batch 190 measured it and read nine
releases it had missed), and bring Currents back. **Three things are still yours:** send the email to Tiingo and the
email to Currents (both written out below; nothing is bought and Currents stays off until each
replies), and read the NYT's and the Guardian's developer terms in a browser (they could not be
fetched from the build container).

| Source | Options |
| --- | --- |
| Newsdata, GNews, Marketaux, EODHD, Finnhub | **Decided 2026-10-19: drop at launch** — keep their keys out of production |
| **Currents** | **Decided 2026-11-26: "Bring back Currents"** — built in batch 189 and **held until Currents answers your email**. Its pricing page allows commercial use on every plan with attribution and a link; its terms page bars building "databases of such data", and a timeline is a database. The reader keeps only a headline, its day and its link. A yes from Currents switches it on (then set `CURRENTS_API_KEY` on the host); until then it asks nothing |
| **Guardian** | **Decided 2026-11-25: drop at launch** — no server key in production. **2026-12-09: "Remove it"** — its terms register a key to the holder's own website, so the visitor's own-key feature is gone (batch 194) |
| **NYT** | **Decided 2026-11-25: drop at launch** — `NYT_API_KEY` stays out of production. **2026-12-09: "Remove it"** — its terms allow one key per application and no commercial purpose, so the visitor's own-key feature is gone (batch 194) |
| **Yahoo Finance RSS** | **Decided 2026-11-26: "Drop Yahoo's feed"** — done in batch 189. Yahoo's terms (1 November 2026) keep its feeds off a page with advertising. Ingest no longer asks it, and a headline already stored from it is hidden on a public build. Dividend and split markers, which shared its label, moved to the price source and stay: after deploying, apply db/063 (`npm run db:migrate`), which moves the ones already stored |
| **Yahoo Finance chart** (prices) | **Decided 2026-11-25: "Find a licensed provider"; 2026-11-26: "Tiingo"** — the chart endpoint has no licence. Send the email below; when Tiingo confirms, a session wires it in and re-reads every stored series. Intrinio and Twelve Data are the fallbacks. Yahoo stays only while the site is private to you |
| **DefiLlama** (crypto incidents) | **Decided 2026-11-25: off** — its terms are "personal, non-commercial" with no republishing without written consent. Off the feeds, and its stored rows are hidden on a public build |
| **Etherscan** (stablecoin supply) | **Decided 2026-11-25: off** — its free plan is "for Personal & Research use only" and counts advertising as commercial. Do not set `ETHERSCAN_API_KEY` in production |
| **Internet Archive** | **Read 2026-12-09; decided that day: "Keep it on"** — its terms grant access "for scholarship and research purposes only"; an item's title, date and link are read as outside that, and the question is on the lawyer's list (question 7) |
| Snapshot, mempool.space, Blockscout, Blockstream | **Read 2026-12-09: cleared** — the three explorers' terms restrict nothing this site does; Snapshot publishes none ("Keep it cleared") |
| **Every source** | **Decided 2026-12-09: re-read every six months** (first by 2027-05-25), and sooner when a source is added or changes plan, when the site earns or launches, or when a provider changes its terms. `npm run check:commercial-mode` lists the ones due |

**Decided 2026-11-12: a federal agency's own work may be used where its site states no licence.**
The owner's ruling ("Allow federal works"): work of the United States government has no copyright
(17 U.S.C. § 105), so an agency's own releases and data are usable on those terms even when its site
says nothing either way. It reopens the EEOC's press releases (batch 143's cut) and the FDIC's
failed-bank list (cut 2026-11-02 and 2026-11-05) for the next scout. It does not cover what an
agency's site marks as another's (a contractor's or a news photo's terms), nor a site that states
terms of its own; those are still read and quoted.

Two things worth knowing before you spend:

- **`npm run cost-report` prices only what ingest actually calls.** The six aggregators are not
  on the ingest path, so it reports what wiring each *would* cost rather than a bill. On
  2026-08-12 that projection put EODHD at its whole free tier by about five subjects, GNews at
  ~25 and Marketaux at ~16 — subject capacity is the number that turns a quota into a decision.
- **`docs/COVERAGE-MAP.md`: the aggregators add breadth to the present, never depth to the past.**
  The 1963–2017 stretch is the biggest hole in the corpus, and none of these six fill it.

### The email to Tiingo

Send it from the project's address to the sales contact on Tiingo's pricing page, and keep the reply:
it is the licence record. Nothing is bought until it comes.

> **Subject:** Display Redistribution licence for a start-up: four questions
>
> Hello,
>
> I run News Charts, a website in development that shows US-listed stocks, ETFs and mutual funds on a
> timeline: a daily price chart with each security's filings and news marked on it. It is free to
> read and will carry advertising. It has not launched; I am choosing a licensed price source before
> it does.
>
> Your pricing page lists a Display Redistribution licence at $250 a month for start-ups. Before I
> sign up I would like to confirm four things in writing:
>
> 1. **Eligibility.** Does a pre-launch, one-person site with no revenue yet qualify for the start-up
>    price, and for how long does that price hold?
> 2. **Storing and showing.** May we keep your end-of-day series (daily closes, volume, splits and
>    dividends) in our own database, and draw our own chart from it for anonymous visitors on pages
>    that carry advertising? We would show a chart and daily figures. We would not offer the data
>    for download or through an API.
> 3. **The whole price.** Is $250 a month the full cost for that use, or is it added to a base
>    subscription, and if so which? Are there exchange fees or agreements on top for end-of-day data?
> 4. **Coverage.** Does the history include delisted tickers, and mutual fund NAVs back to each
>    fund's start? How far back do daily prices go? About 10,400 stock and ETF tickers and 28,600
>    mutual fund share classes are in scope, each read when its page is first visited, not all at once.
>
> If there is a credit you would like shown beside the charts, tell me its wording and I will add it.
>
> Thank you,
> [your name], News Charts

### The email to Currents

Send it to the support contact on currentsapi.services. Currents stays switched off until the reply;
a yes is recorded in `docs/decisions/` and switches it on, and a no costs nothing.

> **Subject:** Free plan: may a stored headline and link be shown on an ad-supported site?
>
> Hello,
>
> I am building News Charts, a website that shows US-listed companies on a timeline: a price chart
> with each company's filings and news headlines marked on the day they happened. It is free to read
> and will carry advertising. I would like to use the Currents search API, starting on the Free plan.
>
> Your pricing page says every self-service plan, Free included, allows commercial use with
> attribution and a link to the original article. Your Terms of Service also say the data may not be
> used to "create permanent copies of, scrape, build databases of such data". My use sits between
> the two, so I would like your answer in writing before I switch it on:
>
> 1. **What we would keep.** For each article: its headline, its publication date and its link, in
>    our own database, so that the headline stays on the company's timeline on the day it was
>    published. We would not keep or show the description, the article text, the image or the
>    author. Is that within the Free plan's terms? If not, is it within a paid plan's?
> 2. **For how long.** A timeline is useful only if last year's headline is still there. Is there a
>    limit on how long a stored headline and link may stay on a page? If a subscription ended, would
>    they have to be removed?
> 3. **Attribution.** Each headline would link to the original article and name its outlet's domain,
>    and every page's footer would carry the link "Powered by Currents News API" to
>    currentsapi.services. Is that the attribution you ask for, or should it sit beside each headline?
> 4. **Advertising.** The pages carry display advertising. Is there any restriction on showing a
>    headline and link on such a page?
> 5. **Volume.** One search request a company a day, by company name, at most 250 a day on the Free
>    plan. Is that an acceptable pattern?
>
> Thank you,
> [your name], News Charts

## 4. Legal review

The `commercialOk` flags encode my practical reading of published terms. **That is not legal
advice**, and it is load-bearing — it gates what `COMMERCIAL_MODE=true` withholds. Worth a real
review before revenue.

**North Carolina review for the planned referral board** (recorded 2026-08-12; nothing is built,
so this blocks that initiative rather than today's launch). A **North Carolina attorney** needs to
cover: **RPC 7.4** "Intermediary Organizations" — which names an "online marketing platform"
explicitly and caps what a participating lawyer may be required to pay at "a reasonable sum
representing a proportional share of the organization's administrative and advertising costs";
**N.C.G.S. § 58-33-82** on paying unlicensed persons in connection with insurance, together with
the **anti-rebating statutes §§ 58-33-85 and 58-63-15**, which have not been read yet; and the
**NC CPA Board's referral-fee rules**. The same review should confirm the deliberate exclusion of
investment advisers — the registration-per-adviser-solicited requirement is why they are out of
scope, and it is the load-bearing assumption of the whole design.

**The listing-fee cost justification is yours to produce, and it is a document, not a number.**
RPC 7.4 permits only a flat fee proportional to real administrative and advertising costs — no
per-referral, no per-lead, no share of the professional's fees — so the fee schedule needs a
written calculation tying it to actual costs, kept current as those costs change. Without it the
fee is indefensible even if the amount happens to be reasonable. Constraints and the rest of the
design sit under **Planned initiatives — free planner & referral board** in the master checklist.

## 5. Launch mechanics

- **Buy the domain.** The name is settled.
- **Set `COMMERCIAL_MODE=true` before anyone but you loads the site** — any host others can
  reach, a private preview included. Your D22 call, applied here on 2026-10-19: the trigger is
  the first outside page load, not the first dollar, so the feed decisions in §3 have to be
  settled by then too. Built and tested, off by default — right on your own machine only.
- **Beta launch** is blocked on §1 and §3 above, and on nothing else.

- **Before the first ad or affiliate link.** The ad slots are blank placeholders — no ad network
  script loads today. Before one does: switch on `COMMERCIAL_MODE` and settle §3. Visitors' own
  API keys are handled (NC-164, 2026-10-19): set the network's script as `NEXT_PUBLIC_AD_SCRIPT_URL`
  and it loads only in browsers holding no key — never load an ad script any other way. Add the
  frame and connect hosts the network documents to the CSP in `next.config.mjs` with it. The disclosure page the affiliate item calls for
  ("How we make money") is not built, and there are no privacy or terms pages yet; settle what
  is needed with the review in §4.

## 6. One-time steps after deploying the October ledger fixes

```bash
npm run db:migrate                  # db/021–025
npm run explain                     # regenerate AI explanations under prompt version 2
npm run rekey:gdelt -- --dry-run    # GDELT rows to re-key or merge into the same story
npm run rekey:gdelt
```

- **Purge junk topics** created before NC-157 under wording their article does not contain, and
  their aliases.
- **Add a host or WAF rate limit**, and make sure the host overwrites `X-Forwarded-For` — the
  in-app limiter counts per server instance and trusts that header (NC-162).
- **Re-sync the EDGAR ticker index about monthly.** From a host that reaches sec.gov:
  `npm run sync:tickers`, commit `data/edgar-tickers.json`, redeploy. The index is built into the
  site, so this needs a rebuild; `npm run refresh` prints a warning once the file is more than 35
  days old (NC-051). It was last synced on 2026-10-27, so it is due again by the start of December.
- **Re-sync the company alias index after the ticker index.** `npm run sync:aliases` reads
  Wikidata and writes `data/company-aliases.json` ("Google" → Alphabet, "Facebook" → Meta); it
  keeps only names for companies the ticker index lists, so run it second. Read the "overrides" it
  prints — names that will now find a different company — before committing (NC-004).
- **Then re-sync the everyday-word list.** `npm run sync:word-names` rebuilds
  `data/english-word-names.json`, which says whose GDELT name is an everyday word ("Target") and so
  is held back from the news backfill until measured, and which of the names headlines are scored
  by are words, counted only with their capital (batch 59). It also rebuilds
  `data/shared-name-words.json`, how many companies' names share each word (batch 60).
  `check:news-backfill` and `check:relevance` fail until it is rerun after a ticker sync, and a
  company it does not list is held back from the backfill meanwhile (batch 58).
- **Re-score stored headlines once** after deploying batches 59 to 61: `npm run score -- --rescore
  --limit 100000`. It works out the free scores again under the new rules, so "Cost of living rises"
  stops naming Costco, "IMF urges retaining 5 % inflation target" leaves Target's page, and
  "American Depositary Receipts" stops naming American Airlines. Since batch 61 it scores a company
  by the same names ingest does; before, it brought back names batch 58 had removed, so run it on
  batch 61 or later. A `--strict-headline` score is left alone unless the flag is given too. It costs
  nothing; the rows it no longer settles go back to the paid tier, which runs only with
  `ANTHROPIC_API_KEY` set and stops at its cap (`--max-usd`, $1 a subject by default).
- **Run Node 20.9 or later on the host**, and install fresh (`npm ci`) — Next.js 16 refuses
  older Node (NC-166).
- **Rehearse a restore** into a scratch database: `createdb -U postgres news_charts_restore`,
  then `RESTORE_TARGET_URL=… npm run db:verify-restore`. Never against the live database — the
  rehearsal refuses it now (NC-152).

---

## Decisions I can't make for you

Not blocking launch, but they shape what gets built next:

- **How far the request queue is worked per run** (`--requests`, default 10). Too low and demand
  backs up; too high and new subjects crowd out refreshing the ones already on the site. The
  right number depends on real demand, which does not exist yet.
- **Affiliate links** — whether at all, and if so the neutrality rule and per-link disclosure.
  Nothing is built; the checklist records the constraints.
- **Accounts, i18n, geo-access** — each is a product direction rather than a task. **Decided
  2026-11-28:** no accounts, English only, no country blocked
  ([`docs/decisions/2026-11-28-product-choices.md`](decisions/2026-11-28-product-choices.md), with
  your five other product calls of that day).

Raised by the November batches, each recorded in the master checklist:

- ~~**The 2026-11-22 third run's proposals** (`docs/proposals/2026-11-22c-proposals.md`): mark each `APPROVED`,
  `REJECTED` or `DEFERRED`. None needs a key, a paid tier or a recurring charge: #1 is the Supreme Court's own work from
  govinfo, public domain by its stated notice, with the Court's own lists; #2 and #3 are the EU's, reusable with the
  credit "© European Union".~~ **Decided 2026-11-22: all three** ("#1 Supreme Court (Recommended), #2 EU antitrust and
  State aid, #3 EU court rulings", "Use the defaults (Recommended)"), each with its recommended call; the approval of #2
  and #3 also settles NC-074 for regulation: international coverage is in scope. #1 is built in batch 176: after
  deploying, apply db/060 (`npm run db:migrate`), which builds the "Also on" index again with the Supreme Court's
  decisions; its committed file (`data/supreme-court.json.gz`) is read at ingest, and `npm run sync:supreme-court` reads
  govinfo's volume records and the Court's term lists monthly, and each new candidate case's PDF once (needs poppler's
  `pdftotext` on the host). No key. #2 is built in batch 177: after deploying, apply db/061 (`npm run db:migrate`), which
  builds the "Also on" index again with the Commission's competition decisions; its committed file
  (`data/eu-antitrust.json.gz`) is read at ingest, and `npm run sync:eu-antitrust` reads the Publications Office's year
  lists monthly and each new decision's text once from CELLAR (needs `pdftotext`). No key. Batch 178 reads the examples batch 177
  missed (Google Shopping, AstraZeneca, switchgear, Servier) from the same file; nothing more to apply. #3 (the EU
  courts' judgments) is batch 183's, below.
- **The EU courts' judgments (batch 183), your call of 2026-11-22 (proposal #3, call (a)).** Built and committed. After
  deploying, apply db/062 (`npm run db:migrate`), which builds the "Also on" index again with the courts' judgments;
  until then every page's "Also on" lookup cannot use the index and the judgments find no other pages (batch 184 corrected
  this entry, which said there was nothing to apply). To keep it current, run `npm run sync:eu-courts` monthly (it asks publications.europa.eu for 73 yearly lists and
  reads a new matched judgment's text once; needs `pdftotext`). No key; the Court's case-law may be reproduced with the
  source acknowledged, and the footer credits it.
- **Big investors' 13F holdings (batch 179), your call of 2026-11-24.** Built and committed: nothing to apply. To keep
  it current, run `npm run sync:13f` monthly on a host with about 5 GB of free disk for its cache (`.cache/13f`) and 10 GB
  of memory; the first run reads the SEC's 54 data sets (2.9 GB) and takes about two hours, later runs the new zip and
  month. It asks www.sec.gov and data.sec.gov with the contact in `.env.local`. N-PORT (funds and ETFs) and insider
  trades follow in batches 180 and 181.
- **Mutual funds' and ETFs' N-PORT holdings (batch 180), your call of 2026-11-24.** Built and committed: nothing to apply.
  To keep it current, run `npm run sync:nport` each quarter, after `npm run sync:13f` (it reads that sync's CUSIP map and
  share-count frames), on a host with about 5 GB of free disk for its cache (`.cache/nport`) and 8 GB of memory; the
  first run reads the SEC's 28 data sets, 240 to 480 MB each, and takes about two hours, later runs the new zip. It asks
  www.sec.gov with the contact in `.env.local`. Insider trades follow in batch 181.
- **Insider trades (batch 181), your call of 2026-11-24.** Built and committed: nothing to apply. To keep it current, run
  `npm run sync:insiders` each quarter (it reads the SEC's 83 insider transactions data sets once, 2 to 15 MB each, and
  later runs the new zip; 6 GB of memory, the first run about 20 minutes). It asks www.sec.gov with the contact in
  `.env.local`. ~~**Your call, if you want one:** a minimum value a day.~~ Decided 2026-11-24: "Add the $1 million
  minimum" (batch 182). A day's trades must come to $1 million or more together; 141,131 days are kept of 521,851.
  Batch 184 (the audit of 2026-11-25) reads each trade's security title and holdings too, so its cache is a new stage
  (`<zip>.v2.json`): the next `npm run sync:insiders` reads the 83 zips again (about 900 MB, about 20 minutes), and the
  old `.cache/insiders/*.json` files can be deleted. 139,994 days are kept now. Nothing else to apply.
- ~~**The 2026-11-22 second run's proposals** (batch 171, `docs/proposals/2026-11-22b-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection. None needs a key, a paid tier or a recurring
  charge: #1 is openFDA's, CC0, like sources 40 and 47; #2 is the Federal Reserve Board's own work, public domain by
  its stated notice; #3 is EUR-Lex's, reusable "for commercial or non-commercial purposes" with the credit
  "© European Union".~~ **Decided 2026-11-22: all three** ("Approve all three (Recommended)", "Use the defaults
  (Recommended)"), each with its recommended call. #1 is built in batch 172 and needs nothing applied: no table, no
  index, no key; its committed file (`data/fda-clearances.json.gz`) is read at ingest, and `npm run sync:fda-clearances`
  streams openFDA's 510(k) file monthly (about 250 MB, one request). #2 is built in batch 173: after deploying, apply
  db/058 (`npm run db:migrate`), which builds the "Also on" index again with the Fed's H.2 actions; its committed file
  (`data/fed-h2.json.gz`) is read at ingest, and `npm run sync:fed-h2` reads the week's new release (one PDF, needs
  poppler's `pdftotext` on the host), weekly. No key. #3 is built in batch 174: apply db/059 too (`npm run db:migrate`),
  which builds the "Also on" index again with the EU's merger notifications; its committed file (`data/eu-mergers.json.gz`)
  is read at ingest, and `npm run sync:eu-mergers` reads the month's new notices from the EU Publications Office (two
  queries a year listed, a text a new candidate; needs pdftotext), monthly and after `npm run sync:tickers`. No key; the
  credit "© European Union, https://eur-lex.europa.eu" is on the footer and the terms page.
  1. `P1` the FDA's 510(k) device clearances, 1976–2026: each device the company was cleared to sell, about 12,000
     company days from first prices, 3,296 before 1994 measured. Your call inside it: one row a company a month,
     naming each device (recommended), or one a day.
  2. `P1` the Federal Reserve's weekly actions on applications (H.2), 1996–2026: the banks' deals, which the merger
     waiting period's grants hold few of, about 2,100 company days (an estimate, a floor). Your call inside it: the
     Fed's actions alone (recommended), or each application on its Federal Register day too.
  3. `P2` the European Commission's merger reviews, 1990–2026: the company's deals notified in Brussels, 888 company
     days measured on 171 pages, 560 not near a held waiting-period row. Your call inside it: the clearance a line on
     the notification's row (recommended), or a row of its own.

- ~~**The 2026-11-22 proposals** (batch 165, `docs/proposals/2026-11-22-proposals.md`): mark each `APPROVED`,
  `REJECTED` or `DEFERRED`, with a reason for a rejection. None needs a key, a paid tier or a recurring charge: #1 and
  #2 read the Federal Register's notices from govinfo, public domain by its stated notice; #3 is openFDA's, CC0.~~
  **Decided 2026-11-22: all three** ("Approve all three (Recommended)"), each with its recommended call. #1 is built
  in batch 166: after deploying, apply db/056 (`npm run db:migrate`), which builds the "Also on" index again with the
  new source's id. Nothing else: no key, no table; its committed file (`data/hsr-early-terminations.json.gz`) is read
  at ingest, and `npm run sync:hsr` adds the FTC's new grant notices to it, monthly (about one a month since 2025).
  #2 is built in batch 167: apply db/057 too (`npm run db:migrate`), which builds the "Also on" index again with the
  ITC's id; its committed file (`data/itc-337.json.gz`) is read at ingest, and `npm run sync:itc` adds new notices,
  monthly. Nothing else: no key, no table. #3 is built in batch 169 and needs nothing applied: no table, no index,
  no key; its committed file (`data/fda-history.json.gz`) is read at ingest, and `npm run sync:fda-history` rebuilds it
  only after `npm run sync:tickers` (openFDA's file ends in 2014; `check:live` says if it changes).
  1. `P1` the antitrust agencies' early terminations of the merger waiting period, 1995–2026: the day the FTC and the
     Justice Department cleared each of the company's acquisitions, sales and stakes early. About 11,000 company days
     from first prices, about 9,500 before 2017 (an estimate from 10 of 440 notices). Your call inside it: a row for
     every grant naming the company (recommended), or only where it is the one bought or selling, about 40%.
  2. `P1` the ITC's Section 337 investigations, 1995–2026: import-ban cases the company brought or faces. 228 company
     days measured from the complainants, about 500 with the respondents (an estimate). Your call inside it: a
     second row on the day of the final determination (recommended), or the institution row alone.
  3. `P2` the FDA's own press releases and talk papers, 1962–2014: about 370 company days on 40 pages, 112 before 1993,
     every kept row read by hand once. Your call inside it: a release on the day of an approval the page holds joins
     that row (recommended), or takes its own.
- **Nothing to apply for batch 165's Broadcom entry:** old Broadcom's past before 2016-02-01 leaves AVGO's page at
  read time, and the next ingest of AVGO stores none of it.

- ~~**The 2026-11-18 proposals** (batch 158, `docs/proposals/2026-11-18-proposals.md`): mark each `APPROVED`,
  `REJECTED` or `DEFERRED`, with a reason for a rejection. Neither needs a key, a paid tier or a recurring charge;
  both read federal sites, the Labor Department's under its stated public-domain terms and the NLRB's under your
  ruling of 2026-11-12.~~ **Decided 2026-11-18: both** ("Approve both (Recommended)"), each with its recommended
  call. #1 is built in batch 159 and needs nothing applied: no table, no key; its committed file
  (`data/taa-certifications.json.gz`) is read at ingest, and `npm run sync:taa` rebuilds it only if `check:live`
  finds a determination after 2022-06-30. #2 is built in batch 161: after deploying, apply db/054 (`npm run
  db:migrate`), which adds its two tables and builds the "Also on" index again with its rows. Nothing else: no key.
  The first ingest run between 11 pm and 6 am Eastern reads the Board's whole listing once (667 pages, the NLRB's
  bulk-data policy asking for those hours), then each run its newest page; until that night read a company's
  decisions are the newest pages' alone. **Batch 162:** apply db/055 too (`npm run db:migrate`), which lets that
  read go across runs and nights: on 2026-11-21 the site's firewall refused the first night read at page 340 of 667,
  so the whole listing takes two nights or more, at most 300 pages a run, 3 s apart.
  1. `P1` the Labor Department's trade adjustment certifications, 1975–2022: job losses at the company's named
     plant or office ruled tied to imports or a shift abroad. Measured on the whole file: 2,121 certifications,
     1,292 company-days on 179 pages from first prices, 1,063 before 2017 (Ford 210, IBM 180, GE 112, Boeing 85).
     Your call inside it: denials get no row (recommended), or a row each (about 1,330 more).
  2. `P1` the NLRB's Board decisions in the company's own cases, from 1962: a sample of 2,345 decisions gave 36 on
     23 pages, about 650 in all (an estimate), most before EDGAR. Your call inside it: a row from the listing alone
     (recommended), or each kept decision's PDF read for its outcome too.
- **Alcoa and DuPont's old filings (batch 163, your call of 2026-11-21):** nothing to apply. The next ingest of AA and
  of DD reads the old companies' SEC records up to the handover (old Alcoa's to 2016-11-01, its list holding about 2,300 filings of every
  form back to 1994; old du Pont's to 2017-08-31, about 3,800; each page shows the forms it shows for every company), as it reads every mapped predecessor's.

- ~~**The 2026-11-15 proposals** (batch 151, `docs/proposals/2026-11-15-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection. None needs a key, a paid tier or a
  recurring charge; both read federal sites that state no licence, under your ruling of 2026-11-12.~~
  **Decided 2026-11-15: both** ("Approve both (Recommended)"), each with its recommended call. #1 is built
  in batch 152: after deploying, apply db/052 (`npm run db:migrate`); the next ingest reads the EEOC's whole
  newsroom listing once (318 pages, about 15 minutes on 2026-11-15, the site answering slowly), then
  its newest page once a day, and each company's own releases come from what is kept. #2 is built in
  batch 153 and needs nothing applied: no table, no key; the next ingest asks the OCC's count and its whole
  list once a process (two requests, about 2 MB), and each company's orders come from it. Its part (b), the
  thrift regulator's archive of 1989–2011, is built in batch 154 and needs nothing either: a committed file
  (`data/ots-orders.json`), rebuilt only if the OCC ever changes the closed archive (`npm run sync:ots-orders`).
  Batch 155 makes the EEOC an "Also on" source: after deploying, apply db/053 (`npm run db:migrate`), which builds
  that index again with the EEOC's rows; it takes a moment and needs nothing else.
  1. `P1` the EEOC's press releases since 1996, its suits and settlements against the company: about 500
     releases on pages, up to about 770 with its own title shapes and a list of units, an estimate from a
     sample of 326 titles (Morgan Stanley 2001, Dillard's 2008, AT&T and AutoZone 2012). Your call inside
     it: read each undated release of 1996–2006 for its day (recommended), or leave those off.
  2. `P1` the OCC's enforcement actions against the company's national bank, 1989–2026, all 2,655 in one
     keyless answer: 103 company-days on 21 pages measured (JPMorgan Chase Bank's $300,000,000 penalty of
     2013, HSBC Bank USA's $500,000,000 of 2012), about 150 on 39 with about 20 bank names added by hand;
     part (b), the thrift regulator's spreadsheet of 1989–2011, approvable alone. Your call inside it: an
     order's termination as a line on its row (recommended), or a row of its own.
- ~~**The second 2026-11-11 proposals** (batch 143, `docs/proposals/2026-11-11b-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection. None needs a key, a paid tier or a
  recurring charge.~~ **Decided 2026-11-12: both** ("Approve (Recommended)"), with the ruling on federal
  works below (§3). #1 is built in batch 144: after deploying, apply db/051 (`npm run db:migrate`); the
  next ingest of a mapped company asks openFDA for its older device recalls and reads their classes from
  the FDA's recall database, at most 200 pages a process, about 2,600 in all, so the big device makers'
  older rows fill in over a dozen runs. #2 is built in batch 145, with no new table and no new source:
  each company's next ingest asks the stored EPA cases and CPSC recalls by its new units' keys, and the
  SEC, CFTC and Justice rules read the new names.
  1. `P1` the FDA's device recalls of 2002 to mid-2012, a new dataset (openFDA's device recall file, CC0)
     read through the FDA recall map the pages already use: 2,228 recalls on 20 pages from first prices,
     all before 2017 (Stryker 281, Abbott 269, GE 254, Philips 241, Medtronic 212, J&J 210), and up to
     372 more on 18 companies whose first price is not yet read. The file gives no recall class, so each
     recall's FDA page is read once for it (about 7,900 pages, spread over runs).
  2. `P2` a fifth round of units named after their owners, in the three hand lists that exist (EPA's, the
     CPSC's and the release map): 51 units, 299 cases, recalls and SEC releases on 47 companies, 114 on
     26 pages from first prices, 81 before 2017 (Invesco Funds Group, RBC Capital Markets, National Fuel
     Gas Supply, Walmart written "WALMART STORES").
- ~~**The 2026-11-11 proposals** (batch 138, `docs/proposals/2026-11-11-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection. None needs a key, a paid tier or a
  recurring charge.~~ **Decided 2026-11-11: all three**, #1 on the death's row ("On the death's row
  (Recommended)"). #1 is built in batch 139: after deploying, apply db/048 (`npm run db:migrate`); the
  next ingest of a mapped company reads MSHA's two findings files once, and every page's next ingest
  gives its rows the finding. #2 is built in batch 140: after deploying, apply db/049 (`npm run
  db:migrate`); the next ingest of any company reads the FDA's warning-letter list once (eight requests),
  and every page's next ingest gives it its letters. #3 is built in batch 141: apply db/050 (`npm run
  db:migrate`) too; the next ingest reads EPA's file again whole, keeping each settlement's supplemental
  environmental projects and EPA's text of them. All three of the 2026-11-11 proposals are now built.
  1. `P2` MSHA's own finding on the deaths pages already hold: the violations its investigation cited and
     the penalty it proposed, on 168 rows on 45 pages, 114 before 2017. **One call inside:** on the
     accident's row (recommended), or a row of its own on the penalty's day.
  2. `P2` the FDA's warning letters, 2021 on, a new source (public domain): 78 letters on 56 pages, none
     before 2017.
  3. `P2` EPA's supplemental environmental projects on the settlement rows pages already hold: 168 rows
     on 70 pages, 142 before 2017, $181.8 million.
- ~~**The second 2026-11-09 proposals** (batch 131, `docs/proposals/2026-11-09b-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection.~~ **Decided 2026-11-10: all
  four**, #1 on the filing lists' evidence ("Use the filing lists (Recommended)"), #2 with its licence
  read first ("Read it first, then build (Recommended)"), #4 both parts ("Both parts (Recommended)").
  #1 is built in batch 132 for the 17 pages, and its rest of the population in batch 133 (30 pages
  more, from a scan of every listed company's filing list; nothing to run; the four handovers that waited
  for a filing's text were read in batch 149: RGC Resources and Digimarc's of 2008 are mapped, Biogen needs
  nothing, and Community West Bancshares' old past is another company's; nothing to run; batch 150, the
  audit of batches 143–149, leaves RGC's two empty 1999 reports off its page, a stored copy too, nothing
  to run); then #2,
  #3 and #4 in batches 134, 135 and 136. Nothing to run after deploying batch 132: each of the 17
  pages' next ingest reads its older records (3,277 filings of 1994–2016), and its SEC News Digest
  entries from the issues already stored. The notices' own text can be read once `NEWS_CHARTS_CONTACT`
  is set (§2); nothing waits on it.
  1. `P1` the older SEC records of 17 companies that moved to a new parent (Comcast, Oracle, Duke,
     Trane, Regions, Vulcan, Ashland, Berkshire, Northrop…): 3,093 filings, all before 2017. **One call
     inside:** accept the filing lists' evidence (each succession notice's form and number, the names
     swapping on the day), or wait for `NEWS_CHARTS_CONTACT` to read the notices' text.
  2. `P2` fatal mine accidents from MSHA, a new source: 221 accidents on 51 pages, 139 before 2017. Its
     licence wording (the Labor Department's notice) answered 403 here and is to be read first.
     **Built in batch 134:** the notice was read through a browser and allows free reuse (public
     domain, no endorsement implied); 224 accidents, 237 dead, on 51 pages, 144 before 2017. Nothing to
     run after deploying: apply db/046 (`npm run db:migrate`), and each mapped company's next ingest
     reads MSHA's two files once for all of them. Arcosa's two accidents wait for its Yahoo chart, which
     begins 2026-07-17. **Decided 2026-11-12**, on your instruction to use best judgment (batch 146): they wait. Every page counts from its chart's first price,
     and Yahoo's ACA chart still begins 2026-07-17 (read 2026-11-12); a chart that short for a company
     listed in 2018 goes to the ledger review.
  3. `P2` EPA cases under a fourth round of units (Ashland Chemical, Akzo Nobel Chemicals, Gerdau
     Ameristeel, Seaboard Farms…): 153 cases on 13 pages, 134 before 2017. **Built in batch 135:** 144
     court or penalty cases more on the 13 pages, 123 before 2017, each day read from a filing. Nothing to
     run after deploying: each page's next ingest reads the cases already kept.
  4. `P2` the regulator's own account on rows already held: (a) the CPSC's injury statement, (b) the
     railroad's narrative and the dead by kind. Each part approvable alone. **Built in batch 136,
     both parts:** after deploying, apply db/047 (`npm run db:migrate`); the next run reads the CPSC's
     service again for the statements, and each railroad page's next ingest rewrites its rows.

- ~~**The 2026-11-09 proposals** (batch 125, `docs/proposals/2026-11-09-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`, with a reason for a rejection.~~ **Decided 2026-11-09: all
  four**, with the rail floor as drafted ("Draft cut-off (Recommended)") and the Microsoft notices
  grouped a row a month ("Group a row a month (Recommended)"). #1 is built in batch 126; #2, #3 and #4
  follow in batches 127, 128 and 129.
  Nothing to run after deploying batch 126: each company's next ingest reads its new units' recalls
  from the CPSC recalls already kept. The four that waited for a filing's text are mapped since batch
  148, their days read with `NEWS_CHARTS_CONTACT` set (§2): Fisher-Price on Mattel, Hasbro's Playskool,
  Milton Bradley, Kenner, Parker Brothers and Tonka, Carrier on RTX before 2020 and Lawn-Boy on Toro;
  nothing to run, each company's next ingest reads them from the recalls already kept.
  #2 is built in batch 127, with the floor you chose, and its counts corrected in batch 130 to the
  accident's own; nothing to run for the correction, since each row updates in place at the next ingest. Nothing to run after deploying it: the next ingest
  registers the source (id 37) and asks the dataset once for each of the six railroad companies. The
  two railroads that waited for a filing's text are mapped since batch 148: Missouri Pacific on Union
  Pacific from 1982-12-22 (10 accidents of 1983–1985) and the Delaware & Hudson on CPKC from 1991-01-18
  (2); nothing to run, the next ingest asks for them.
  #3 is built in batch 128, with Microsoft's notices a row a month as you chose. Nothing to run after
  deploying it: the archive walk reads the 56 new months of 1996–2000 over the next three ingest runs
  (24 a run), and each company's next Justice Department run picks up its own, with the drug makers'
  units. Alcoa's five of 1997–2000 land on AA, as its 2003 release does (the call below, decided 2026-11-12: keep).
  #4 is built in batch 129. After deploying it, run `npm run db:migrate` (db/045): the next ingest reads
  EPA's file again whole, keeping each case's cost recovery and each settlement's. All four of the
  2026-11-09 proposals are now built.
  1. the CPSC's recalls under about 90 units listed companies own (494 recalls on 48 pages, 321 before
     2017; American Honda on Honda, Fisher-Price on Mattel, Kidde on RTX);
  2. railroad accidents from the Federal Railroad Administration, a new source (461 on 6 pages, 388
     before 2017), with two calls inside it: the source, and the floor of what counts;
  3. more of the Justice Department's releases: its archive's 1996–2000 and the drug makers' own
     companies (97 releases on 49 pages), with one call inside it: the 9 routine Microsoft notices;
  4. EPA's cost-recovery figure on 3,126 rows pages already hold (no new events).
- ~~**The 2026-11-08 proposals** (batch 119, `docs/proposals/2026-11-08-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`.~~ **Decided 2026-11-08: "All three"; on #1's two calls, "Yes,
  both as drafted"** (Pharmacia LLC on Pfizer's page from 2003; MidAmerican Energy Berkshire's from
  2006-02-09). #1's parts (a) and (b) are built in batch 120, its part (c) in batch 121, #2 in batch
  122 and #3 in batch 123.
  Nothing to run after deploying batch 120: each company's next ingest reads its new units' cases from
  the EPA cases already kept.
  After deploying batch 121, nothing to run either: each company's next Justice Department run asks
  the API by the filter it reads, `title`. Since the API stopped reading `parameters[title]`, no page
  found a release from 2009 on; the next runs fill them in.
  #2 is built in batch 122. After deploying it, run `npm run db:migrate` (db/044): the next ingest reads
  EPA's file again whole, keeping each court case's filing day and each settlement's own day. One
  threshold in it is the owner's to widen: a suit's row is kept only where the page's own are every
  defendant, or at least half of fewer than 10 (`MANY_PARTIES`); counting any of them among fewer than
  10 would give 380 cases on 144 pages instead of 254 on 106 (the committed slice, before first prices).
  #3 is built in batch 123 for 16 makers; nothing to run after deploying it. The six that waited for a
  filing's text are mapped since batch 148, their days read with `NEWS_CHARTS_CONTACT` set (§2): Hino
  on Toyota, Kelly-Springfield on Goodyear, Buell on Harley-Davidson, Fisher-Price on Mattel, and Thor
  California and Thor America on Thor; nothing to run.
  The audit of batches 117–123 (batch 124) added two more for the same text, read in batch 149: Southern
  Natural Gas became a joint venture on 2016-09-01, so it ends on Kinder Morgan's page that day, and
  Babcock & Wilcox's 2015 Superfund row stays on Babcock & Wilcox Enterprises; nothing to run.
  1. EPA's cases under 28 more companies' operating units (BNSF on Berkshire, Pratt & Whitney on RTX);
     three parts, each approvable alone, and two calls inside it: Pharmacia LLC on Pfizer, and the
     day MidAmerican Energy becomes Berkshire's;
  2. EPA's own days: the day a suit was filed, and each settlement of a case that is all the
     company's;
  3. NHTSA recalls under about 20 makers the map lacks (Graco on Newell, Hino on Toyota).
- ~~**The 2026-11-07 proposals** (batch 112, `docs/proposals/2026-11-07-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`.~~ **Decided 2026-11-07: all three approved, titles from the
  FDA's data.** #1 is built in batch 113, #3 in batch 114 and #2 in batch 115. After deploying
  batch 113, run `npm run db:migrate` (db/043): the next ingest reads EPA's file again whole. After
  deploying batch 115, run `npm run sync:fda-supplements` monthly, and after each yearly
  `npm run sync:fda-approvals`; it reads one file from openFDA, with no key.
  1. EPA's own penalty and work-ordered figures on the EPA rows pages already hold (1,079 rows gain
     the penalty EPA's settlement record gives, 755 before 2017; AEP's 2007 decree among them);
  2. new indications and other efficacy supplements from Drugs@FDA, only for drugs whose holder never
     changed (973 on 27 pages, 352 before 2017), with one call inside it: titles from the data, or
     each approval letter read once;
  3. EPA's cases against the utilities' operating companies (442 cases on 31 utilities; PSEG 0→44,
     Exelon 0→22), each ownership day to be read from filings at build time.

- ~~**DuPont's past on DD's page**~~ **Decided 2026-11-12**, on your instruction to use best judgment (batch 146): **1, keep.** Yahoo's DD chart before
  2017 is old DuPont's (its splits of 1973, 1976, 1989 and 2000), so old DuPont's rows explain it, as
  old Merck's do MRK's. Its filings are not added: old DuPont's record still lists two preferred
  stocks (CTA-PA, CTA-PB), and the predecessor map maps no record with a ticker of its own. Nothing
  changes on the page. The question as it stood (the 2026-11-07 audit of batches 108–115): DD's
  EDGAR record is DowDuPont's of 2015, which took DuPont's name and ticker in 2017. E. I. du Pont's own
  record went with Corteva. Yahoo's DD prices start in 1972, so the chart before 2017 is old DuPont's,
  and 29 of DD's EPA rows before 2017-08-31 are old E. I. du Pont's ("DuPont Mt Clemens EPCRA 313",
  2012). Batch 105 already keeps DuPont's drug approvals of 1986–2001 off DD. This is a call like Merck's
  was:
  1. keep old DuPont's rows on DD, as its chart is DuPont's (as old Merck's history is MRK's);
  2. take them off before the merger, as with old Waste Management and AT&T Corp. (one entry in
     batch 117's table of taken names, `lib/takenNames.ts`, would do it for every source);
  3. keep them, labelled as E. I. du Pont's (as Schering-Plough's are on MRK).

- ~~**Johnson Controls' past on JCI's page**~~ (batch 85's set-aside, the open JCI call since).
  **Decided 2026-11-12**, on your instruction to use best judgment (batch 146): **off before the merger.** Tyco's record took Johnson Controls' name at their
  merger of 2016-09-02 (its 8-K filed 2016-09-06), and Yahoo's JCI chart before is Tyco's (its 1:4
  reverse split of 2007, the ADT spin-off of 2012, the 0.955 of 2016), so old Johnson Controls, Inc.'s
  rows before the day are another company's, as AT&T Corp.'s are on T: one entry in the table of
  taken names. JCI's EPA rows go from 46 to 9: 39 of old Johnson Controls' come off, and its battery
  company's two orders of 2017 come on, JCI's from the merger to the sale of Power Solutions on
  2019-04-30. Its SEC order of 2016-07-11 comes off, and so do old Johnson Controls' news and Federal
  Register rows before the day. Nothing to run: each source's next run of JCI drops the old rows, and
  the page hides any already stored.

- **A death only a railroad's own report gives** (the 2026-11-09 audit of batches 125–129, batch 130).
  FRA's dataset gives two counts of the dead: each report's Form 54 count, and the accident's Form 55a
  count, which it calls the official one. Batch 130 shows the accident's count, or the report's where
  that is larger, so no death a railroad reported is dropped. On 6 of 2,957 records the two disagree:
  Form 54 gives a death and Form 55a none. Two are on pages: CSX at La Grange, Georgia (2016-09-06) and
  Illinois Central at Yazoo City, Mississippi (2022-08-25), each "1 killed" in a collision with an
  obstruction; the other four are crossing collisions, off the pages under your floor either way. Your
  choice:
  1. keep the larger count, as built (the two rows say "1 killed");
  2. use only FRA's official per-accident count (the two rows leave the pages: their damage is under
     $5,000,000 and no one was evacuated).

  **Decided 2026-11-12**, on your instruction to use best judgment (batch 146): **1, keep the larger count**, and the row now says whose it is: "The 1 killed is
  the railroad's own report's count; FRA's count for the accident gives none." A death a railroad
  reported is not dropped, and the reader sees the official count beside it. Nothing to run: each
  railroad page's next ingest rewrites its rows.

- **Alcoa's past on AA's page** (noticed by the 2026-11-09 scout run, batch 125). AA's EDGAR record is
  Alcoa Corp.'s of 2016; old Alcoa Inc.'s record went with Howmet (as Arconic). AA's page takes old
  Alcoa Inc.'s Justice Department release of 2003 (a Clean Air Act settlement), and the 1997–2000
  archive months, read since batch 128, add five more (DuPont's toxic-cloud suit of 1997 is one more on
  DD under the call above). It is the same call as
  DuPont's above, with the same three choices. **Decided 2026-11-12**, on your instruction to use best judgment (batch 146): **1, keep**, as DuPont's. Yahoo's AA
  chart before the separation of 2016-11-01 is old Alcoa Inc.'s (its splits of 1981, 1995, 1999 and
  2000, and its 1:3 reverse split of 2016-10-06), so old Alcoa's rows explain it. Its filings are not
  added: old Alcoa's record is Howmet's (HWM), which lists its own ticker. Nothing changes on the page.

- **Drugs whose holder changed** (batch 115): 553 of the FDA's efficacy supplements (374 before
  2017) were filed by a company on its page that day, but the drug has since moved and Drugs@FDA
  does not say when. They stay off every page, as the proposal said. Two hand lists could bring
  some back; each is yours to approve or leave:
  1. **the moves inside one company**, no sale at all. These would be joined by hand:
     - Pfizer's drugs held by PF Prism and CPPI (54);
     - J&J's by Janssen (53);
     - Merck's by "MSD" (42);
     - old Merck's and Schering's under "MERCK SHARP DOHME" (16).
  2. **the sales**, dated by each sale's close in the seller's or buyer's filings, so that each
     supplement before the sale counts for the seller:
     - Abbott's drugs to AbbVie on 2013-01-01 (43);
     - Merck's to Organon in 2021 (48);
     - GSK's oncology drugs to Novartis in 2015 (40);
     - Pfizer's to Viatris in 2020 (26);
     - BMS's diabetes drugs to AstraZeneca in 2014 (15).

- ~~**Merck's history** (batch 108).~~ **Decided 2026-11-07: "Add Schering-Plough, labelled", built
  in batch 110.** MRK's SEC record was Schering-Plough's until the 2009 merger, when it took Merck's
  name and ticker. Merck's page carries old Merck's history to the merger, as batch 108 built, and
  Schering-Plough's past beside it, each of those rows labelled "Schering-Plough, before its 2009
  merger with Merck".

- ~~**The 2026-11-06 proposals** (batch 103, `docs/proposals/2026-11-06-proposals.md`): mark each
  `APPROVED`, `REJECTED` or `DEFERRED`.~~ **Decided 2026-11-06: all three approved, Shell from
  2005-07-20.** All three are built: #2 in batch 104, #1 in batch 105, #3 in batch 106. Once a year, in the spring
  when the FDA adds the year before, run `npm run sync:fda-approvals` and commit the file it
  writes.
  1. the FDA's new-drug approvals since 1985 on the company that applied (a new source: 461
     approvals on 82 companies, 279 before 2017);
  2. EPA's cases filed under the companies' own operating units (Chevron 20→258 rows, BP 4→238,
     Shell 15→208), with one call inside it: Shell's units from Shell's first price, or from
     2005-07-20;
  3. "Also on" links from a case's row to the other listed companies it names.
- ~~**The SEC News Digest, step 2** (batch 87).~~ **Decided 2026-11-06 ("Go ahead with the Digest
  step 2") and built in batch 102.** Three things on the host that runs ingest start the walk of
  ~9,500 issues (about a week of hourly runs): set `NEWS_CHARTS_CONTACT`, which www.sec.gov needs
  (it answers 403 without one); install poppler's `pdftotext` (`apt-get install poppler-utils`, or
  the poppler package for Windows, on the PATH); and run `npm run db:migrate` for db/040. Until
  then no page carries a Digest row. Two defaults kept, each yours to change: the first-price floor
  (it removes 147 of 1985's 509 rows), and names older than EDGAR's (Caterpillar Tractor) left
  out without a hand map.
- ~~**A unit's cases on its owner's page** (batch 100).~~ **Decided 2026-11-06 and done in batch
  101:** Sunoco, Inc.'s EPA cases are on Energy Transfer's page from 2012-10-05, and Graco Children's
  Products' recalls on Newell's from 1999-03-24, when Newell merged with Rubbermaid, Graco's owner
  (batch 100 said "1998" by mistake).

Raised by the October ledger batches, each recorded in the master checklist:

- **Soft 404s (NC-160).** Company and topic miss pages answer HTTP 200 because the loading
  screen starts the response first. The Next.js 16 upgrade (NC-166) did not change that, for
  browsers or for search-engine crawlers; sector misses now answer 404. A real 404 on company and
  topic pages means dropping their loading skeleton (a first search then waits up to ~8s on a
  blank screen).
- **Wikipedia attribution (NC-047).** Confirm the credit beside the topic summary meets CC BY-SA.
- **Visitor Federal Register terms (NC-162).** Kept and rate-limited; the alternative is
  server-chosen term lists only.
- **Companies without prices (NC-103).** They now show their timeline with a "no price data"
  note instead of "not on News Charts yet". Say if the old behaviour should come back.

## What I can keep building without you

On-chain `P2` work (Tally governance, DefiLlama TVL, paginated backfill), NYT keyword tags, and
AI summary nodes. **I'd hold off**: each is another adapter shipped against an unverified payload,
and six are already waiting on §1. Validating those beats adding to the pile.

**Your calls of 2026-11-28 settle these:** on-chain governance is parked, AI summary nodes are on
hold until after launch, and DefiLlama's TVL events are not to be built (DefiLlama is off). The two
comparisons you asked for that day are written:
[`docs/proposals/2026-11-28-news-archive-and-web-search.md`](proposals/2026-11-28-news-archive-and-web-search.md).
**Decided 2026-11-28:** for the 1963–2017 news gap, "Count Wikipedia first" and "Leave the gap";
for web search, "No search layer". The count is made (about 1,450 usable entries in sixteen years,
with half of the matches on twenty names: too thin to build on), no archive is licensed and no search
engine is added. Nothing here is waiting on you; say so to reopen any of it.

One was genuinely blocked, not deferred, and is now moot with DefiLlama off: **confirming exploits on-chain** needs a transaction
reference DefiLlama may not carry. (The macro-event overlay, blocked here before for want of
verifiable FOMC/CPI dates, was built and verified against both live sites on 2026-10-20 — batch 21.)
