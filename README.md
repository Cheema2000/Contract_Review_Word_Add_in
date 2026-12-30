# Contract Review: an AI add-in for Microsoft Word

A Word add-in that reviews contract clauses against a company's **playbook** (its rules for acceptable contract terms), flags the risks, and writes fixes back into the document as **real tracked changes with comments** that a lawyer can accept or reject.

Select a clause → **Analyze** → risk flags, each citing a playbook rule and real-contract precedent → **Redline + comment** → a minimal tracked change and a Word comment that cites the rule. Or **Review whole contract** → a ranked, clickable issue list for every paragraph.

> Built step by step as a learning project, in phases. Each phase ends with something that works. Phases 0–3 and A are done; Phase B (evals + deploy) is next.

---

## Contents

- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [How a review works](#how-a-review-works)
- [Phase by phase](#phase-by-phase)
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
  Pane -- "tRPC over HTTPS<br/>(dev: webpack proxy)" --> API["Node + Express + tRPC<br/>zod-validated procedures"]
  API -- "structured JSON output" --> LLM["Claude<br/>claude-opus-5-5"]
  API --> DB[("MongoDB Atlas<br/>playbooks · reviews · precedents")]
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
│   └── scripts/smoke-claude.ts          one real Claude call, no DB or Word
├── samples/sample-saas-agreement.txt a test contract that breaks most rules: paste into Word
└── apps/addin/                      Word task pane (yo office, React + TS)
    ├── manifest.xml                     tells Word what to load and from where
    ├── src/taskpane/word.ts             ALL Office.js code lives here
    ├── src/taskpane/api.ts              typed tRPC client
    ├── src/taskpane/issues.ts           whole-document issue ranking (pure, tested)
    └── src/taskpane/components/         React UI
```

## Getting started

### Prerequisites

- Node.js (developed on 25; the Office generator itself needs an LTS version, see [Troubleshooting](#troubleshooting))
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

---

## How a review works

### 1. Analyze a clause

1. **Word → pane.** `readSelection()` reads the selected text and puts a hidden bookmark (`_CR_…`) on it, so the clause can be found again after it is edited.
2. **Pane → server.** `api.review.analyzeClause.mutate({ text, playbookId })`. tRPC validates the input with zod before any of our code runs.
3. **Server → Claude.** The system prompt contains the whole playbook and is cached between calls. The clause goes in `<clause>` tags and is treated as data, because it was drafted by the other side and could contain prompt injection. The reply is **structured output**: JSON constrained to a schema whose `ruleId` is an `enum` of the playbook's real rule IDs, so the model cannot invent a rule.
4. **Server checks the answer.** Severity and titles come from the playbook, not the model. Duplicate flags are removed. Each quote is checked against the clause text, ignoring curly quotes and spacing, and returned in the **document's exact characters**, or `null` if it isn't there.
5. **Retrieve precedent.** For each flag, a MongoDB **text index** search finds the 2 CUAD clauses that best match this clause, within the CUAD categories mapped to the flag's rule. Every flag cites its rule (ID + preferred language) and those precedents.
6. **Save and return.** The review is stored in MongoDB with the playbook version, a hash of the clause and token usage. The pane shows the flags sorted by severity.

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

---

## Engineering decisions and tradeoffs

| Decision | Why | Tradeoff |
|---|---|---|
| Backend proxy for all LLM calls | Keeps the API key off the client | One more service to run and deploy |
| tRPC instead of REST + OpenAPI | End-to-end types with no codegen | TypeScript clients only |
| Structured outputs with a playbook-derived enum | Makes invalid rule IDs impossible | The schema changes when the playbook changes (cached for 24 h per schema) |
| Severity from the playbook, not the model | Deterministic and auditable | The model can't escalate an unusually bad breach |
| One call classifies **and** applies rules (Phase 2) | The playbook is small (about 2k tokens): simpler and faster | Phase 4 splits it for whole documents |
| `claude-opus-5-5` at `effort: "high"` | Legal judgement benefits from thinking | Slower and costlier; Phase 6 evals will test lower effort |
| Minimal edits instead of rewriting the clause | Clean tracked changes | The model must quote exactly; the server drops edits it can't place |
| Track Changes left **on** after a redline | In a negotiation, later edits should be tracked too | Changes the user's setting |
| One paragraph = one clause | Simple and good enough for a demo | Clauses split across paragraphs, or several clauses in one paragraph, are reviewed as found |
| Keyword (text index) retrieval instead of embeddings | No embedding model, no vector index, cheap | Misses paraphrases with no shared words |
| 5 concurrent calls from the add-in | Live progress, no new server code | The client must stay open during the review |
| Repositories + in-memory fakes | Fast, free, deterministic tests | MongoDB code is exercised only when running against Atlas |
| Dev proxy for `/trpc` | Same origin: no CORS, no API certificate | Production needs the same routing (CloudFront in Phase 7) |

## Testing

```bash
npm test
```

- **shared (29 tests):** playbook schema (valid playbook, rejected mutations), text matching, Word search planning, escaping, comment fallback candidates, edit minimization and the concurrency limiter.
- **add-in (3 tests):** whole-document issue ranking and failure counting; CUAD name formatting.
- **server (27 tests):** both procedures through the real tRPC router, plus over real HTTP, with an in-memory database and a fake LLM:
  - severity and sorting, quote verification (curly quotes), deduplication, rule and precedent citations;
  - playbook versioning, input validation, error mapping;
  - safe-edit rules: uniqueness, minimization, insert conversion, overlaps.
- **Not yet automated:** the Office.js code in `word.ts` (it needs a running Word) and real model quality. Phase 6 adds evals for the latter.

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

## Roadmap

- [x] **Phase 0:** domain and playbook
- [x] **Phase 1:** hello-world Word add-in
- [x] **Phase 2:** backend, first AI call, MongoDB
- [x] **Phase 3:** tracked-change redlines and comments
- [x] **Phase A:** whole-document review with citations (merged phases 4–5)
- [ ] **Phase B:** prove it and ship (merged phases 6–7)
  - a 30-clause hand-labelled CUAD eval: `npm run eval` prints clause-type accuracy and flag precision/recall, with the table in this README
  - one reliability wrapper around the LLM call: timeout, 2 retries with backoff, and a Mongo cache keyed on `hash(clause + playbookVersion)`
  - deploy: the add-in on a static HTTPS host, the API on Render, Railway or a single AWS service
  - a 2-minute demo video, an architecture diagram, and a tradeoffs and next steps section

### Next steps (deliberately cut)

- Auth and per-user data isolation
- Fallback to a second LLM provider
- Infrastructure as code (AWS CDK)
- Running the evals in CI
- Embeddings and Atlas Vector Search for precedent retrieval
- Splitting clauses by headings and numbering instead of by paragraph
