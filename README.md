# Contract Review: an AI add-in for Microsoft Word

A Word add-in that reviews contract clauses against a company's **playbook** (its rules for acceptable contract terms), flags the risks, and writes fixes back into the document as **real tracked changes with comments** that a lawyer can accept or reject.

Select a clause → **Analyze** → risk flags, each citing a playbook rule and real-contract precedent → **Redline + comment** → a minimal tracked change and a Word comment that cites the rule. Or **Review whole contract** → a ranked, clickable issue list for every paragraph.

> Built step by step as a learning project, in phases. Each phase ends with something that works. Phases 0–3, A and B are done: the add-in is evaluated, cached, and deployable.

---

## Contents

- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [How a review works](#how-a-review-works)
- [Phase by phase](#phase-by-phase)
- [Evaluation](#evaluation)
- [Deploy](#deploy)
- [Demo script](#demo-script)
- [Engineering decisions and tradeoffs](#engineering-decisions-and-tradeoffs)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)

---

## Architecture

```mermaid
flowchart LR
  subgraph Word["Microsoft Word"]
    Pane["Task pane<br/>React + TypeScript + Office.js"]
  end
  Static["GitHub Pages<br/>static HTTPS host"] -. "serves the pane" .-> Pane
  Pane -- "tRPC over HTTPS + CORS<br/>(dev: webpack proxy)" --> API["Render: Node + Express + tRPC<br/>zod-validated procedures"]
  API --> Cache{"analysis cache<br/>hit?"}
  Cache -- "miss: timeout 90 s, 2 retries" --> LLM["Claude<br/>claude-opus-5-5"]
  API --> DB[("MongoDB Atlas<br/>playbooks · reviews · precedents · analysis_cache")]
```

- The add-in is a web page that Word runs in a sandboxed browser frame. It **never calls the LLM directly**, because that would expose the API key to anyone who opens the browser dev tools. Everything goes through the backend.
- `packages/shared` holds the zod schemas that **both** sides import, so the client and server cannot disagree about the shape of the data.
- The add-in imports only the server's router **type** (`import type { AppRouter }`), which gives a fully typed API client with no server code in the browser bundle.

## Repository layout

```
contract-review/                     npm workspaces monorepo
├── packages/shared/                 used by server AND add-in
│   ├── playbooks/vendor-saas-v1.json    the playbook: 14 rules, 8 clause types
│   ├── data/cuad-precedents.json        96 real CUAD clauses used as precedent (CC BY 4.0)
│   ├── scripts/build-precedents.ts      rebuilds that file from CUAD's CUADv1.json
│   ├── src/playbook.ts                  zod schema for playbooks
│   ├── src/review.ts                    API contract: inputs, flags, redlines
│   ├── src/text.ts                      text matching + Word search planning
│   ├── src/concurrency.ts               mapWithConcurrency (a tiny p-limit)
│   └── src/cuad.ts                      the 41 CUAD clause categories
├── apps/server/                     Node + Express + tRPC API
│   ├── src/router.ts                    tRPC procedures (exports type AppRouter)
│   ├── src/review/                      business logic: analyzeClause, suggestRedline
│   ├── src/llm/                         prompts, output schemas, Claude client
│   ├── src/db/                          repositories: MongoDB + in-memory
│   ├── src/main.ts                      composition root (wires real dependencies)
│   ├── src/llm/cached.ts                analysis cache wrapper (CachedAnalyzer)
│   ├── evals/gold.json                  30 labelled CUAD clauses
│   ├── evals/run-eval.ts                `npm run eval`
│   └── scripts/smoke-claude.ts          one real Claude call, no DB or Word
├── samples/sample-saas-agreement.txt a test contract that breaks most rules: paste into Word
├── render.yaml                      API deploy (Render blueprint)
├── .github/workflows/deploy-addin.yml   add-in deploy (GitHub Pages)
└── apps/addin/                      Word task pane (yo office, React + TS)
    ├── manifest.xml                     tells Word what to load and from where
    ├── src/taskpane/word.ts             ALL Office.js code lives here
    ├── src/taskpane/api.ts              typed tRPC client
    ├── src/taskpane/issues.ts           whole-document issue ranking (pure, tested)
    └── src/taskpane/components/         React UI
```

## Getting started

### Prerequisites

- Node.js 22+ (developed on 25; the Office generator itself needs an LTS version, see [Troubleshooting](#troubleshooting))
- Microsoft Word: desktop (Mac or Windows) or Word on the web
- A MongoDB Atlas cluster (the free M0 tier is enough)
- Claude API access: `ant auth login`, or an API key from console.anthropic.com

### Setup

```bash
npm install
cp apps/server/.env.example apps/server/.env    # then fill in MONGODB_URI (and ANTHROPIC_API_KEY if not using ant)
```

### Run

```bash
npm run smoke -w @contract-review/server   # optional: check the Claude call on its own
npm run server:dev                         # terminal 1: API on http://localhost:4000
npm run addin:start                        # terminal 2: dev server on https://localhost:3000, sideloads into Word
```

The first `addin:start` installs a local HTTPS development certificate and asks for your password: Office add-ins must be served over HTTPS. In Word, open **Home → Review Contract**. Run `npm run addin:stop` to unload the add-in.

### Useful commands

| Command | What it does |
|---|---|
| `npm test` | All unit tests (shared, add-in, server) |
| `npm run typecheck` | Type-check every package |
| `npm run validate:playbook` | Validate the playbook JSON and print its rules |
| `npm run eval` | Run the 30-clause eval against real Claude (costs money, see [Evaluation](#evaluation)) |
| `npm run server:start` | Start the API without file watching (what Render runs) |

---

## How a review works

### 1. Analyze a clause

1. **Word → pane.** `readSelection()` reads the selected text and puts a hidden bookmark (`_CR_…`) on it, so the clause can be found again after it is edited.
2. **Pane → server.** `api.review.analyzeClause.mutate({ text, playbookId })`. tRPC validates the input with zod before any of our code runs.
3. **Server → Claude.** The system prompt contains the whole playbook and is cached between calls. The clause goes in `<clause>` tags and is treated as data, because it was drafted by the other side and could contain prompt injection. The reply is **structured output**: JSON constrained to a schema whose `ruleId` is an `enum` of the playbook's real rule IDs, so the model cannot invent a rule.
4. **Server checks the answer.** Severity and titles come from the playbook, not the model. Duplicate flags are removed. Each quote is checked against the clause text, ignoring curly quotes and spacing, and returned in the **document's exact characters**, or `null` if it isn't there.
5. **Retrieve precedent.** For each flag, a MongoDB **text index** search finds the 2 CUAD clauses that best match this clause, within the CUAD categories mapped to the flag's rule. Every flag cites its rule (ID + preferred language) and those precedents.
6. **Cache.** Before step 3, the server looks up `sha256(prompt version, model, playbook id + version, normalized clause)` in `analysis_cache`. A hit skips the model call entirely and the pane shows "from cache". Only successful analyses are cached, for 30 days.
7. **Save and return.** The review is stored in MongoDB with the playbook version, a hash of the clause and token usage. The pane shows the flags sorted by severity.

### 2. Whole-contract review

1. **Word → pane.** `readDocumentClauses()` reads every paragraph; those of 40+ characters are clauses (one paragraph = one clause). Each gets a hidden bookmark in a single `context.sync()`.
2. **Pane → server, 5 at a time.** Each clause goes to the **same** `review.analyzeClause` procedure through `mapWithConcurrency(clauses, 5, …)`, which updates a progress bar as each finishes. A failed paragraph is counted and reported, not fatal.
3. **Rank.** `buildDocumentReview` flattens all flags into one list: high severity first, then document order.
4. **Jump.** Clicking an issue selects its paragraph through the bookmark (`range.select()`). Redline and Comment work on every issue exactly as for a single clause.

### 3. Redline + comment

1. **Pane → server.** `review.suggestRedline` with the clause's current text, the rule and the flag's explanation.
2. **Claude drafts minimal edits.** Not a rewritten clause, but small edits of two kinds:
   - `replace { find, replace }`: strike some words, insert others;
   - `insert_after { anchor, text }`: add a missing protection after existing text.
3. **Server makes the edits safe to apply.** Each `find`/`anchor` must occur in the clause **exactly once**. It is swapped for the document's own characters, shrunk to the words that actually change (`minimizeReplacement`), and dropped if it overlaps another edit.
4. **Pane → Word.** Turn on Track Changes, find the clause by its **hidden bookmark**, find each edit **inside** the clause, apply all edits, attach a comment citing the rule and playbook version, then a single `context.sync()`.

Before step 1, the pane reads the clause's **current** text through the bookmark, so a second redline is drafted from the clause as it is after the first one.

---

## Phase by phase

### Phase 0: domain and playbook

**What changed**
- Set up the npm workspaces monorepo and the `shared` package.
- Wrote the playbook as JSON: 14 rules across 8 clause types (limitation of liability, indemnification, termination for convenience, auto-renewal, assignment / change of control, governing law, IP ownership, non-compete), written from the **SaaS vendor's** side.
- Each rule has an `id` (`LOL-02`), `clauseType`, `rule` (a test the LLM can check), `rationale` (plain English), `severity`, `preferredLanguage` and `fallbackPosition`.
- A zod schema validates the playbook, including cross-field checks (unique IDs, every rule's type defined, every type has rules) and the CUAD category names. Includes a CLI validator and tests.

**How it works.** `Playbook.parse(json)` either returns a typed playbook or throws with the exact path of the problem. `z.infer<typeof Playbook>` turns the schema into the TypeScript type, so one definition gives both the runtime check and the static type.

**What I learned**
- **zod = types that exist at runtime.** TypeScript types disappear at compile time and can't check a JSON file or an LLM reply; zod can. This pattern runs through the whole project.
- Cross-field rules go in `.superRefine()`, which only runs once every field is individually valid.
- **Perspective is part of the data.** The same clause is good for the vendor and bad for the customer.
- **Stable rule IDs** connect everything: the prompt, the Word comments and, later, the evals.
- **CUAD has no "Indemnification" category**, so those rules will need hand-labelled examples for evaluation.
- TypeScript 7 no longer loads `@types/*` automatically: list them in `"types"`.

### Phase 1: hello-world add-in

**What changed**
- Generated the add-in with `yo office` (React + TypeScript task pane) and sideloaded it into Word for Mac.
- Replaced the template UI with an **Analyze selection** button that shows the selected text.
- Gave the manifest its own ID and names, and enabled strict TypeScript.

**How it works.** Word reads `manifest.xml`, loads `https://localhost:3000/taskpane.html` into a sandboxed frame, and `Office.onReady` signals that `office.js` is connected. `readSelection()` uses the **proxy-object model**: `getSelection()` returns a placeholder, `load("text")` queues a read, and `await context.sync()` sends the queue to Word in one round trip.

**What I learned**
- **An add-in is just a website**, and the manifest is all Word installs. That's why it must be HTTPS, and why production is static files on a CDN.
- **Batching `context.sync()` calls** is the main Office.js performance skill: every sync crosses from the browser frame into Word.
- `range.text` is exactly what was highlighted; `range.paragraphs` is every *whole* paragraph the selection touches.
- **Discriminated unions model UI state** (`idle | reading | done | error`), so impossible states can't be represented.
- Tooling problems are part of the job:
  - Yeoman can't find generators run through `npx`;
  - `generator-office` refuses non-LTS Node;
  - **TypeScript 7 (the native Go compiler) has no JavaScript API**, which breaks webpack's `ts-loader`, so the repo pins one TypeScript 6 at the root;
  - in a monorepo, hoisting means tools use whatever version sits at the root.

### Phase 2: backend and the first AI call

**What changed**
- Added `apps/server`: Express + tRPC, with a `review.analyzeClause` mutation.
- Added a shared API contract (`AnalyzeClauseInput`, `RiskFlag`, `ClauseAnalysis`) and a typed tRPC client in the add-in.
- Claude is called with **structured outputs** (`client.beta.messages.parse` + `betaZodOutputFormat`), a cached system prompt, adaptive thinking at `effort: "high"`, and server-side refusal fallbacks.
- Added MongoDB storage behind repository interfaces (`PlaybookRepository`, `ReviewRepository`), with an in-memory version for tests.
- Configuration is validated at startup. Added a webpack dev proxy for `/trpc`, a smoke-test script, and 16 tests using a fake LLM.

**How it works.** The procedure validates the input, loads the latest playbook, builds a prompt and a JSON schema **from the playbook**, calls Claude, checks the answer, saves a review document, and validates its own output before returning it.

**What I learned**
- **tRPC gives end-to-end types without code generation.** Rename a field on the server and the add-in stops compiling. Because the import is `import type`, no server code reaches the browser (verified by inspecting the bundle).
- **Validate at every boundary:** client input, our own output, the model's JSON, and data read back from the database.
- **A schema built from the data beats a prompt instruction.** With `ruleId` as an enum of real IDs, the API makes an invented rule ID impossible.
- **Use the model for judgement, not bookkeeping.** We look up severity ourselves and verify every quote it returns.
- **Prompt caching** needs a prompt that is identical on every call; **prompt injection** is a real risk when the input was drafted by the other side.
- Use a **mutation, not a query**, for anything with side effects or cost.
- **Repository pattern and dependency injection** make tests fast (about 400 ms), free and deterministic.
- **MongoDB design:**
  - one document per playbook *version*, never overwritten, so every review is traceable;
  - reviews *reference* the playbook but *embed* what they display;
  - indexes planned for the Phase 7 cache.
- **Mixed content:** an HTTPS page can't call an HTTP API. A same-origin dev proxy avoids both certificates and CORS.

### Phase 3: writing back to Word, the "wow" moment

**What changed**
- A new `review.suggestRedline` procedure: Claude proposes **minimal edits** (`replace` / `insert_after`) to fix one rule, using the rule's preferred language and fallback position. The redline is saved on the review (`$push`).
- `toSafeEdits()` on the server keeps only unique, findable, non-overlapping edits, in the document's own characters, shrunk to the words that change.
- New shared text utilities (pure and unit-tested):
  - `locateInOriginal`, `countOccurrences`: normalized matching, mapped back to the original text;
  - `planWordSearch`: works around the 255-character search limit;
  - `escapeWordSearch`, `minimizeReplacement`.
- In Word: turn on Track Changes, apply edits with `insertText(..., "Replace" | "After")` or `delete()`, and add a comment citing the rule and playbook version with `insertComment`. **Comment only** adds just the comment.
- Each flag card has **Redline + comment** and **Comment only** buttons with their own progress and result state. The pane checks for Word API 1.4 support, and the duplicate pane title is gone.
- **Bug found while testing in Word:** after a redline, **Comment only** on another flag of the same clause failed. Its quote contained text that was now a tracked deletion, so neither the quote nor the clause matched Word's search any more. Fixes:
  - the clause is anchored with a **hidden bookmark** when it is analyzed (`range.insertBookmark`), and found again with `getBookmarkRangeOrNullObject`;
  - redlines are drafted from the clause's **current** text, read through the bookmark;
  - comments fall back to the quote's leading words (12, then 8, 5, 3) and then to the whole clause. **Edits never fall back**: they match exactly or fail with a clear message.

**How it works: finding the exact span in Word**

Word's `search()` has two limits: it rejects strings longer than **255 characters**, and it **cannot match across paragraph marks**. Meanwhile, model-written text differs from the document in curly quotes, dashes and spacing. The solution has four layers:

1. **Normalize to compare, act on the original.** `locateInOriginal` compares normalized text but returns the document's exact characters, because Word searches for exact characters.
2. **Uniqueness.** The server only returns edits whose text appears in the clause exactly once.
3. **Scope.** The pane finds the clause first (by bookmark, with text search as the fallback), then searches *inside* it, so "this Agreement" changes here and not in section 14.
4. **Long or multi-paragraph text** is found by its ends: search for the first ~200 characters (cut at a word boundary), then for the last ~200 characters *after* that match, and join them with `expandTo`. Carets, tabs and non-breaking spaces are escaped (`^^`, `^t`, `^s`).

**What I learned**
- **Minimal edits matter to lawyers.** Replacing a whole paragraph produces one giant strike-through and insertion. Changing only the words that differ produces a redline that someone can actually review.
- **Find every target before editing anything:** applying one edit can move text that a later edit needs to find.
- **Ranges are the core of Word's API**: search results, insertion points and comment anchors are all ranges, and `expandTo` joins two of them.
- **The type checker as a design reviewer:**
  - adding a method to the `ClauseAnalyzer` interface made every fake that didn't implement it fail to compile;
  - TypeScript rejected `insertComment` on `Body`, which exposed a real bug in a fallback path.
- **Text is a fragile address; anchors are not.** After a tracked edit, searching for the original sentence fails. A bookmark is a stable handle that moves with the text, and adding one isn't a tracked change.
- **Approximate is fine for comments, never for edits.** A comment near the right words is still useful. An edit in the wrong place changes a contract.
- **Invisible characters are real bugs:** a literal U+2028 line-separator character inside a regex literal ends the line in JavaScript. Write the escape ` ` instead.
- `rootDir` only matters when TypeScript emits files, so `tsc --noEmit` passed while webpack's `ts-loader` failed, once the add-in started importing runtime code from another package.

### Phase A: whole-document review with citations

*The original phases 4–7 were merged into two: Phase A (this one) and Phase B (evals and deploy), reusing existing code and cutting extras.*

**What changed**
- **Review whole contract** button: every paragraph of 40+ characters is a clause, analyzed by the existing `analyzeClause` procedure (no new pipeline; the same call already returns the clause type, so there is no separate classifier).
- At most **5 calls in flight** via `mapWithConcurrency` (a 30-line p-limit with ordered, settled results), with a progress bar.
- A ranked issue list: severity first, then document order. Clicking an issue selects its paragraph via a per-paragraph hidden bookmark. Old `_CR_` bookmarks are cleaned up on each new review.
- **Citations on every flag:** the rule ID and its `preferredLanguage`, plus up to 2 **precedents**: real clauses from CUAD.
- **Keyword retrieval (RAG without embeddings):** `scripts/build-precedents.ts` deterministically samples 8 clauses for each of the 12 CUAD categories the playbook maps to (96 clauses, 48 KB, committed). The server seeds them into a `precedents` collection with a MongoDB **text index**, and `attachPrecedents` runs one `$text` search per clause type, sorted by `textScore`. Indemnification has no CUAD category, so it searches all of them.
- The tRPC client moved from `httpBatchLink` to `httpLink`.

**How it works.** See [Whole-contract review](#2-whole-contract-review) above.

**What I learned**
- **Reuse beats new pipelines.** A whole-document review is the single-clause review in a loop with a concurrency limit. Nothing on the server changed except retrieval.
- **Concurrency limits are about the provider, not the CPU.** Five parallel Claude calls keep latency reasonable without tripping rate limits; `Promise.allSettled` semantics make one failure visible instead of losing the whole review.
- **Request batching can hurt.** tRPC's batch link sends calls made in the same tick as one HTTP request that answers when *all* of them finish, which made progress jump in steps of 5. Unbatched requests report each clause as it lands.
- **Keyword retrieval is real retrieval.** A text index (tokenized, stemmed, ranked by `textScore`) is cheap, needs no embedding model, and is good enough to find "how other contracts word a liability cap". Restricting the search to the rule's CUAD categories matters more than the ranking algorithm.
- **MongoDB text index gotcha:** a compound text index with a field in front of the text field only accepts an *exact* match on that field, not `$in`. A plain text index plus a separate category filter is simpler.
- **Data provenance:** the precedent file is built by a committed, deterministic script, so anyone can regenerate it from CUAD and the license (CC BY 4.0) is clear.
- **Cost awareness:** each paragraph is one model call. A 40-paragraph contract is 40 Opus calls; the Phase B cache keyed on `hash(clause + playbook version)` makes re-reviews free.

### Phase B: prove it and ship

**What changed**
- **Eval:** `apps/server/evals/gold.json` holds 30 real CUAD clauses, each labelled with the expected clause type and the playbook rules that should fire, plus a one-line rationale. `npm run eval` sends each one to Claude (5 at a time, bypassing the cache), scores the answers with the pure `evals/metrics.ts`, prints a markdown table, lists every mistake next to the model's own explanation, estimates the cost, and saves the raw results to `evals/results/`.
- **Reliability wrapper:**
  - *Timeout and retries:* the Anthropic client is built with `timeout: 90_000, maxRetries: 2`. The SDK already retries connection errors, 408/409/429 and 5xx with exponential backoff and honours `retry-after`, so there is no second retry loop on top.
  - *Cache:* `CachedAnalyzer` wraps any `ClauseAnalyzer` (decorator pattern). The key is `sha256(PROMPT_VERSION, model, playbook id, playbook version, whitespace-normalized clause)`; the value lives in a Mongo `analysis_cache` collection with a 30-day TTL index. Cache errors are logged and ignored: a broken cache must never break a review. Redline suggestions are not cached (they depend on the clause's current state and the user wants a fresh draft).
  - The API response now includes `cached`, shown in the pane as "from cache" and in the whole-document summary as "(N from cache)".
- **Deploy:**
  - The add-in build takes `ADDIN_URL` (where it is hosted; the manifest's localhost URLs are rewritten to it) and `API_URL` (baked in with webpack's `DefinePlugin`). A production build without them fails loudly.
  - The API allows cross-origin calls from the origins in `CORS_ORIGINS` only (a 20-line middleware; preflight `OPTIONS` gets 204 or 403).
  - `render.yaml` describes the API service; `.github/workflows/deploy-addin.yml` type-checks, tests, builds and publishes the add-in to GitHub Pages on every push to `main`.

**How it works.** See [Evaluation](#evaluation) and [Deploy](#deploy).

**What I learned**
- **An eval is a dataset plus a scoring function, and the dataset is the hard part.** Labelling needs a written convention (here: a rule fires when the clause covers the rule's topic but misses a required protection) or the labels disagree with themselves. Clauses whose answer depends on *which party is the vendor* were left out, because a one-clause excerpt can't tell.
- **Precision and recall answer different questions.** Precision: when it flags, is it right? Recall: does it catch what it should? A reviewer tool can live with some false positives (a lawyer dismisses them) but a missed uncapped liability is expensive, so recall matters more here. Clean clauses that should produce *no* flags are part of the set, so over-flagging shows up.
- **Keep scoring pure and tested.** `metrics.ts` has no I/O, so its edge cases (0/0, duplicates, clean clauses) are unit tested without spending money; only `run-eval.ts` touches the API.
- **Don't stack retries.** A retry loop around an SDK that already retries turns "2 retries" into 3 × 3 = 9 attempts and multiplies the latency of an outage. Configure the one retry layer explicitly instead.
- **A cache key must include everything that changes the answer.** `hash(clause + playbookVersion)` would serve stale answers after a prompt or model change, so the key also contains the model name and a hand-bumped `PROMPT_VERSION`.
- **Decorators keep features independent.** The cache wraps the analyzer behind the same interface, so the review logic, the tests and the eval didn't change; the eval simply uses the unwrapped analyzer.
- **Build-time configuration for static sites.** A static bundle has no server-side environment, so the API URL is substituted at build time. Different URL means a different build, which the workflow handles.
- **CORS is the server's decision.** The browser asks with a preflight `OPTIONS`; the server answers with an allow-list. In development the webpack proxy made everything same-origin, which is why CORS only appeared at deploy time.

---

## Evaluation

```bash
npm run eval                 # all 30 clauses (about 30 Opus calls)
npm run eval -- --limit 5    # a quick subset
```

**Dataset.** 30 clauses from [CUAD](https://www.atticusprojectai.org/cuad) (CC BY 4.0), quoted exactly: governing law 5, limitation of liability 6, termination for convenience 3, auto-renewal 4, assignment / change of control 4, IP ownership 3, non-compete 2, other 3. 23 expected flags in total; 11 clauses should produce none. Labels were drafted with AI help, each with a written rationale in `gold.json`; two were corrected after the first run (see below and the `changelog` in `gold.json`).

**Metrics.**
- *Clause-type accuracy:* share of clauses given the expected type.
- *Flag precision / recall / F1:* micro-averaged over (clause, rule) pairs.
- *Clean clauses correct:* clauses expected to have no flags that got none.

**Results**

*Current labels:*

| Metric | Result |
|---|---|
| Clause-type accuracy | 100% (30/30) |
| Flag precision | 100% (23/23) |
| Flag recall | 100% (23/23) |
| Flag F1 | 100% |
| Clean clauses with no false flags | 11/11 |

<sub>30 hand-labelled CUAD clauses · claude-opus-5-5, effort high · vendor-saas v1 · 2026-12-30 · 26 s, about $0.26 for the run</sub>

**Read 100% with care.** The two corrected labels were found *because* the model disagreed with them, so the second run is not independent of the model. And 30 clauses that each break at most one or two rules are easier than a real contract. The honest claim is: on clear-cut clauses the model applies the playbook reliably, and the eval is now a regression test for prompt, model or effort changes.


*First run, with the original labels:*

| Metric | Result |
|---|---|
| Clause-type accuracy | 100% (30/30) |
| Flag precision | 96% (22/23) |
| Flag recall | 96% (22/23) |
| Flag F1 | 96% |
| Clean clauses with no false flags | 10/10 |

<sub>30 hand-labelled CUAD clauses · claude-opus-5-5, effort high · vendor-saas v1 · 2026-12-30 · 29 s, about $0.25 for the run</sub>

**The two disagreements, both on LOL-03 (excluding indirect damages), turned out to be label errors rather than model errors, and the labels were corrected:**
- *g08 (scored as a miss):* the clause only says liability is "as set forth in the License Agreement". There is nothing to judge in this excerpt, and the model returned no flags. The label's rationale described a different clause.
- *g10 (scored as a false flag):* the exclusion covers lost profits and revenue but not lost **data**, which LOL-03 explicitly requires. The model's flag is correct under the rule as written.

Reading the mistakes next to the model's explanations is the most useful part of an eval: here it found bugs in the dataset, not in the model.

**Limits.** 30 clauses is a smoke test, not a benchmark: one mistake moves a metric by 3–5 points. A score at the ceiling can't show improvements, so the next step is harder clauses (multi-rule, ambiguous, long). Indemnification, IP-02, REN-02 and TFC-01 have no positive examples, and the labels come from one reviewer.

## Deploy

Two pieces, on two hosts:

| Piece | Host | Config |
|---|---|---|
| Add-in (static HTML/JS + manifest) | GitHub Pages | `.github/workflows/deploy-addin.yml` |
| API (Node) | Render | `render.yaml` |

1. **API on Render.** New → Blueprint → this repo. Enter `MONGODB_URI`, `ANTHROPIC_API_KEY` and `CORS_ORIGINS` (e.g. `https://<user>.github.io`, no path). In MongoDB Atlas → Network Access, allow Render's outbound IPs (or `0.0.0.0/0` for a demo). Check `https://<service>.onrender.com/health`.
2. **Add-in on GitHub Pages.** Settings → Pages → Source: *GitHub Actions*. Settings → Secrets and variables → Actions → *Variables* → `API_URL` = `https://<service>.onrender.com/trpc`. Push to `main` (or run the workflow by hand).
3. **Install in Word.** Download `https://<user>.github.io/<repo>/manifest.xml` and sideload it: on Mac, copy it to `~/Library/Containers/com.microsoft.Word/Data/Documents/wef/` and restart Word; on Word on the web, *Add-ins → More settings → Upload my add-in*.

To build locally the way CI does:

```bash
ADDIN_URL=https://<user>.github.io/<repo>/ API_URL=https://<service>.onrender.com/trpc npm run build -w @contract-review/addin
```

Render's free plan sleeps after 15 minutes idle, so the first request after a pause takes up to a minute.

## Demo script

About 2 minutes, recorded against the deployed add-in with `samples/sample-saas-agreement.txt` pasted into Word.

1. **(0:00) The problem.** "Lawyers check every contract against their company's playbook by hand. This add-in does the first pass inside Word."
2. **(0:15) One clause.** Select the limitation-of-liability clause → **Analyze**. Point at the high-severity flag, the cited rule, its preferred language and the CUAD precedents.
3. **(0:45) Redline.** Click **Redline + comment**. Show the minimal tracked change and the comment citing the rule; accept it in Word's Review tab.
4. **(1:10) Whole contract.** **Review whole contract**: the progress bar, then the ranked list. Click an issue to jump to its paragraph.
5. **(1:35) Run it again** to show "(N from cache)" and the instant result.
6. **(1:45) How I know it works.** Show the eval table in this README and the architecture diagram.

---

## Engineering decisions and tradeoffs

| Decision | Why | Tradeoff |
|---|---|---|
| Backend proxy for all LLM calls | Keeps the API key off the client | One more service to run and deploy |
| tRPC instead of REST + OpenAPI | End-to-end types with no codegen | TypeScript clients only |
| Structured outputs with a playbook-derived enum | Makes invalid rule IDs impossible | The schema changes when the playbook changes (cached for 24 h per schema) |
| Severity from the playbook, not the model | Deterministic and auditable | The model can't escalate an unusually bad breach |
| One call classifies **and** applies rules | The playbook is small (about 2k tokens): simpler and faster | A whole document is one call per paragraph |
| `claude-opus-5-5` at `effort: "high"` | Legal judgement benefits from thinking | Slower and costlier; the eval makes lower effort testable |
| Minimal edits instead of rewriting the clause | Clean tracked changes | The model must quote exactly; the server drops edits it can't place |
| Track Changes left **on** after a redline | In a negotiation, later edits should be tracked too | Changes the user's setting |
| One paragraph = one clause | Simple and good enough for a demo | Clauses split across paragraphs, or several clauses in one paragraph, are reviewed as found |
| Keyword (text index) retrieval instead of embeddings | No embedding model, no vector index, cheap | Misses paraphrases with no shared words |
| 5 concurrent calls from the add-in | Live progress, no new server code | The client must stay open during the review |
| Repositories + in-memory fakes | Fast, free, deterministic tests | MongoDB code is exercised only when running against Atlas |
| Dev proxy for `/trpc` | Same origin: no CORS, no API certificate | Production uses CORS with an allow-list instead |
| SDK retries (`maxRetries: 2`, 90 s timeout) instead of a custom loop | One retry layer, backoff and `retry-after` handled | Less control over which errors retry |
| Cache keyed on prompt version + model + playbook version + clause | Re-reviews are free and instant; never stale after a change | A prompt edit needs a manual `PROMPT_VERSION` bump |
| GitHub Pages + Render instead of AWS | Free, minutes to set up, config in the repo | Cold starts on the free plan; two vendors |
| API URL fixed at build time | Static hosting, no runtime config fetch | One build per environment |

## Testing

```bash
npm test
```

71 tests in total.

- **shared (29 tests):** playbook schema (valid playbook, rejected mutations), text matching, Word search planning, escaping, comment fallback candidates, edit minimization and the concurrency limiter.
- **add-in (3 tests):** whole-document issue ranking and failure counting; CUAD name formatting.
- **server (39 tests):** both procedures through the real tRPC router, plus over real HTTP, with an in-memory database and a fake LLM:
  - severity and sorting, quote verification (curly quotes), deduplication, rule and precedent citations;
  - playbook versioning, input validation, error mapping;
  - safe-edit rules: uniqueness, minimization, insert conversion, overlaps;
  - the analysis cache (hit, miss, key changes, errors ignored) and CORS (allowed and refused origins);
  - eval scoring, and a check that every gold label uses a real clause type and rule.
- **Not automated:** the Office.js code in `word.ts` (it needs a running Word). Real model quality is measured by `npm run eval`, which is run by hand because it costs money.

## Troubleshooting

| Problem | Fix |
|---|---|
| `generator-office does not support your version of Node` | It needs an LTS Node. Run it once with `npx -p node@24 ...`; the generated project runs on newer Node. |
| `ts-loader`: `Cannot read properties of undefined (reading 'fileExists')` | TypeScript 7 has no JS API. Use TypeScript 6 (pinned at the repo root). |
| `Cannot find name 'Office'` / `'process'` | TypeScript 6+ doesn't auto-load `@types`. Add them to `"types"` in tsconfig. |
| Red overlay in the pane with `TS6059 ... not under 'rootDir'` | The add-in dev server was started with an old `tsconfig.json`; ts-loader reads it only at startup. Stop and rerun `npm run addin:start`. |
| Pane says it can't reach the review server | Start the API: `npm run server:dev`. |
| `MONGODB_URI is not set` | Copy `apps/server/.env.example` to `.env` and fill it in. |
| `The server has no Claude credentials configured` | Run `ant auth login`, or set `ANTHROPIC_API_KEY` in `.env`. |
| `Production build needs ADDIN_URL and API_URL` | Set both when running `npm run build` (the dev build doesn't need them). |
| Deployed pane: "can't reach the review server" | Check `/health` on the API (Render may be waking up), that `CORS_ORIGINS` is exactly the add-in's origin, and that Atlas allows Render's IPs. |

## Roadmap

- [x] **Phase 0:** domain and playbook
- [x] **Phase 1:** hello-world Word add-in
- [x] **Phase 2:** backend, first AI call, MongoDB
- [x] **Phase 3:** tracked-change redlines and comments
- [x] **Phase A:** whole-document review with citations (merged phases 4–5)
- [x] **Phase B:** prove it and ship (merged phases 6–7): eval, timeout + retries + cache, deploy to GitHub Pages and Render
  - [ ] record the 2-minute demo video (see [Demo script](#demo-script))

### Next steps (deliberately cut)

- Auth and per-user data isolation
- Fallback to a second LLM provider
- Infrastructure as code (AWS CDK)
- Running the evals in CI
- Embeddings and Atlas Vector Search for precedent retrieval
- Splitting clauses by headings and numbering instead of by paragraph
- A larger eval set with a second labeller, and an effort-level sweep (`high` vs `medium`) on it
- Moving the whole-document loop to the server (a background job), so the pane can close mid-review
