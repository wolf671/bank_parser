# bank_parser: privacy-first PDF statement extractor

Upload a bank or financial statement PDF. The app returns the header fields and transaction rows as JSON. You review and edit the result, and then save it to Postgres.

**The LLM never sees your document's data.** The model gets a *masked skeleton* of the layout and returns *instructions*: a declarative layout spec. The server then applies those instructions to the real text, on your machine.

> ⚠️ **Don't deploy this without adding authentication.** The app has no auth. Run it on localhost only. Both `npm run dev` and `npm start` bind to `127.0.0.1`.

---

## How it works

```
PDF ──► read lines with x/y (pdfjs; local OCR for scanned pages)
         │
         ├─► mask ──► buildLlmPayload ──► OpenAI ──► ExtractionSpec (layout only, zod-validated)
         │                                                │
         └──────────────── real lines ◄── applySpec ◄─────┘   (on the server)
                              │
                              ├─► problems? masked report ──► AI review (max 2 rounds) ──► better spec
                              ▼
                     { header, rows, warnings } ──► you review / edit ──► Save (Postgres)
```

1. **Validate.** The upload must be multipart and `application/pdf`, start with the `%PDF-` magic bytes, and stay within `MAX_UPLOAD_MB` and `MAX_PAGES`. Encrypted PDFs are rejected. The file is hashed with SHA-256, and a file that was already processed returns its stored result. The PDF is never stored; it is processed in memory.
2. **Read.** pdfjs text items are grouped into lines by page and y position (±2 pt), each line sorted by x. Pages with **no text layer** (scans) are rendered and OCR'd **locally** with tesseract.js, using English data that ships in `node_modules`, so nothing is downloaded.
3. **Mask** (`src/lib/privacy/mask.ts`). Digits become `9`, uppercase letters `A`, every other letter `a`, and accent marks are dropped. Punctuation, currency symbols and x positions are kept. A token passes unchanged only if it is a generic label word from `src/lib/privacy/allowlist.ts` (`date`, `balance`, `withdrawal`, …). Month names are deliberately not on that list.
   For example, `15 JAN 2025` becomes `99 AAA 9999`, and `1,234.50-` becomes `9,999.99-`.
4. **Match a template.** The masked first-page skeleton is embedded and compared by cosine similarity against stored layouts. A stored layout is reused only if its similarity is at least `TEMPLATE_MATCH_THRESHOLD` **and** it applies without problems.
5. **Ask the AI.** The masked lines (at most 400, sampled across pages), the page width and the spec's JSON schema are sent with strict structured outputs. The reply is validated with zod and then checked against the real document: line ids exist, column bands don't overlap, and so on.
6. **Apply the spec locally** (`src/lib/extract/applySpec.ts`):
   - Money is kept as decimal strings (`"-1234.50"`), never floats. `(x)`, a trailing `-` and `DR` all mean negative, and thousands separators are handled.
   - Dates are converted to ISO `YYYY-MM-DD`. Formats without a year (`05 AUG`) take the year from the statement period.
   - A row starts only where the anchor cell really parses, which is usually a valid date. Lines with text only are continuations and are appended to the previous row's description. Totals, brought-forward/carried-forward lines and footers are skipped.
   - **Reconciliation:** opening balance + credits − debits must equal the closing balance. A mismatch becomes a warning and never blocks anything.
7. **AI review.** If the result has problems (unreadable cells, value lines that look like lost rows, a reconciliation mismatch), the server sends the AI its previous spec plus a **masked** problem report. It applies the corrected spec and keeps whichever result is better. The AI can only fix *layout*; values it cannot see stay flagged for you.
8. **You review.** There are three tabs: **JSON** (editable, with a validity indicator), **What the AI saw** (every masked message that left the server) and **Spec**. **Populate form** opens a header form and an editable table. All three views edit one shared state.
9. **Save.** The server validates the result again with its own spec and types; it never trusts the client. For a new table it shows a DDL preview and creates the table only after you click **Confirm**. It then replaces that document's rows in one transaction, so re-saving is safe.

### The privacy rule, enforced in code

- **Exactly one function builds anything sent to OpenAI:** `src/lib/privacy/buildLlmPayload.ts`. It takes the raw lines and does the masking itself, so a caller cannot pass raw text through it. This covers chat requests, embeddings and AI review rounds.
- The LLM returns an `ExtractionSpec`, which is layout only: line ids, token ranges, x-bands, types and date formats. It never returns data values, SQL, regex or code.
- All DDL is built on the server from whitelisted parts (`src/lib/db/ddl.ts`):
  - identifiers must match `^[a-z][a-z0-9_]{0,40}$` and get the prefix `stmt_`;
  - every identifier is quoted;
  - types come only from a fixed map: text → `text`, date → `date`, number → `numeric(20,4)`, currency code → `char(3)`.
- The tests prove that no raw value survives masking, including inside review messages (see [Tests](#tests)).

---

## Known, accepted leakage

The masked skeleton still reveals some things about a document:

- **Layout:** where columns and fields sit, how many lines and pages there are, and roughly how many rows.
- **Digit lengths and punctuation:** `99,999.99` shows the *magnitude* of an amount, though not its value. Date shapes and ID lengths are visible too.
- **Label words** on the allowlist, verbatim (`Balance`, `Withdrawal`, …).
- **The shape of free text:** word lengths and capitalisation patterns, such as `AAAA A/A AAA`.

Names, account numbers, addresses, amounts, dates and descriptions never leave the server in readable form.

---

## Requirements

- **Node.js 24 or later.** The tests run TypeScript directly with Node's built-in type stripping.
- **PostgreSQL** with the **pgvector** extension already installed. The app never runs `CREATE EXTENSION`.
- A database user that can create a schema, or that has `CREATE` on an existing schema.
- An OpenAI API key.

## Setup

```bash
git clone https://github.com/wolf671/bank_parser.git
cd bank_parser
npm install
# drizzle-kit needs esbuild's install script (npm 11 blocks install scripts by default)
npm install-scripts approve esbuild && npm rebuild esbuild

cp .env.example .env.local     # then fill in the values. Never commit .env.local
```

### Environment (`.env.local`)

Everything is server-only; no variable uses the `NEXT_PUBLIC_` prefix. The environment is validated once at boot (`src/lib/env.ts`). If something is missing, startup fails with the variable's **name**, never its value.

| Variable | Meaning |
|---|---|
| `DB_HOST` `DB_PORT` `DB_USER` `DB_PASSWORD` `DB_NAME` | Postgres connection |
| `DB_SSL` | `true` / `false` |
| `DB_MIN_POOL` `DB_MAX_POOL` | connection pool size |
| `APP_DB_SCHEMA` | the **only** schema the app creates or uses, e.g. `pdf_extract` |
| `OPENAI_API_KEY` | OpenAI key |
| `AI_LLM_MODEL` | chat model, e.g. `gpt-5-mini`. It's a reasoning model, so no `temperature` is sent |
| `AI_EMBEDDING_MODEL` `AI_EMBEDDING_DIMENSIONS` | e.g. `text-embedding-3-small`, `1536` |
| `AI_MAX_TOKENS` | maximum completion tokens per AI call |
| `AI_MAX_RETRIES` | retries for invalid or unusable AI answers |
| `AI_REQUEST_TIMEOUT_MS` | OpenAI request timeout |
| `TEMPLATE_MATCH_THRESHOLD` | cosine similarity needed to reuse a stored layout (e.g. `0.92`; raise it to around `0.95` if different banks get matched) |
| `MAX_UPLOAD_MB` `MAX_PAGES` | upload limits |

### Database

The static tables (`documents`, `templates` with an HNSW cosine index) are created by a drizzle-kit migration. Drizzle's own bookkeeping table also lives in `APP_DB_SCHEMA`.

```bash
cat drizzle/0000_init.sql      # read it first. It only touches APP_DB_SCHEMA
npx drizzle-kit migrate
```

The migration's `CREATE SCHEMA` uses `IF NOT EXISTS`. That's needed because drizzle-kit creates the schema itself, for its migrations table, before running the migration.

**Dynamic data tables** (`stmt_<name>`) are created only from the UI, after you confirm the DDL preview. Each one has:
- `id bigserial` as primary key;
- `document_id`, referencing `documents` with `ON DELETE CASCADE`;
- `row_no`, plus one column per spec column.

If a table with that name already exists with different columns, it is never altered; the app offers `<name>_v2` instead.

### Run

```bash
npm run dev        # http://127.0.0.1:3000
# or
npm run build && npm start
```

Restart the dev server after installing packages or changing `next.config.ts`.

---

## Database write paths

| When | What is written |
|---|---|
| Migration (manual) | `CREATE SCHEMA IF NOT EXISTS`, `documents`, `templates`, HNSW index |
| Upload, after extraction | `INSERT` one `documents` row. A file already in the database writes nothing and returns the stored result |
| Upload, when the AI produced the layout | `INSERT` into `templates` (masked-skeleton embedding + spec), or `UPDATE` the matched template when the AI's corrected spec was better |
| Upload, when a template was reused | `UPDATE templates SET use_count = use_count + 1` |
| Save, only after **Confirm** | `CREATE TABLE <schema>.stmt_<name>` from the previewed DDL |
| Save | one transaction: `DELETE` this document's rows, multi-row parameterised `INSERT`, `UPDATE documents` (result, `saved`, target table) |
| Delete (🗑, with confirmation) | `DELETE` the document; its `stmt_` rows go with it through the cascade. Templates are kept |

All queries are parameterised, and identifiers are always validated and quoted.

---

## Tests

```bash
npm test        # node:test, no test framework
npm run lint    # Biome
npm run build
```

| File | What it proves |
|---|---|
| `tests/mask.test.ts` | On a fake statement (invented names, numbers, IBAN-like strings), no digit 0–8 survives masking, and every alphabetic token is an allowlisted label or made only of `A`/`a`. Non-Latin scripts are masked too. |
| `tests/buildLlmPayload.test.ts` | No substring of 4 or more characters from any raw value appears anywhere in the payload, **including AI review rounds** that report real cell values. Sampling and the line cap work. |
| `tests/applySpec.test.ts` | Rows, continuation lines, negative formats, dates and year inference, OCR digit fixes, skipping totals and footers, reconciliation flagging a deliberate mismatch, the problem score, and the result schema rejecting bad client types. |
| `tests/ddl.test.ts` | Bad identifiers are rejected: `x; drop table`, `"a"`, quote-break injections, uppercase, too long, non-ASCII. The fixed type map is used. |
| `tests/pdf.test.ts` | Line grouping; reading a real generated PDF; rejecting non-PDFs, too many pages and empty files; **local OCR of an image-only PDF** with correct positions. |
| `tests/env.test.ts` | Env validation names the missing variables without ever printing values. |

---

## Security and robustness

- **No authentication. Localhost only.** Don't deploy without adding auth.
- `/api/extract` is rate-limited in memory to 20 uploads per hour per IP. This resets on restart and doesn't protect a multi-process deployment.
- Logs contain only the document hash prefix or id, page and line counts, token usage, timings and error *names*. They never contain document text, values or env values.
- Responses carry no stack traces, and AI failures come back as plain messages (timeout, bad key, quota).
- The save route caps the JSON body at 25 MB and the result at 50,000 rows. Every value is re-validated on the server against the spec stored in the database.

## Limits

- **OCR quality.** Scanned pages are read with local OCR (English only), which can misread digits even when the layout comes out right. Results from OCR carry a warning; check amounts and dates against the PDF before saving. The AI review cannot fix a misread digit, because it never sees real digits.
- **OCR speed.** About 4 seconds per page (slower in dev mode), one page at a time. A large scan takes minutes.
- **Day-first dates.** Ambiguous numeric dates are read day-first; `MM/DD` is never guessed.
- **Reconciliation.** It runs only when the spec has opening and closing balance header fields and signed debit/credit columns.
- **Single-user, localhost tool.** There is no auth, no multi-tenant isolation and no audit log.

## Project layout

```
src/
  app/
    page.tsx, editors.tsx              UI (MUI, react-hook-form, TanStack Table)
    api/extract/route.ts               upload -> read/OCR -> mask -> template/AI -> apply -> review
    api/save/route.ts                  re-validate, DDL preview/confirm, transactional save
    api/documents/route.ts             list, reopen, delete
  lib/
    env.ts                             zod env validation (names only in errors)
    pdf/lines.ts, pdf/ocr.ts           pdfjs line extraction, local OCR fallback
    privacy/mask.ts, allowlist.ts      masking rules
    privacy/buildLlmPayload.ts         the ONLY builder of LLM input
    ai/openai.ts                       structured-output spec call, embeddings, retries
    extract/spec.ts                    ExtractionSpec schema + server-side validation
    extract/applySpec.ts               spec -> rows, money/date parsing, reconciliation, diagnostics
    extract/resultSchema.ts            per-spec result schema (UI and server)
    db/schema.ts, ddl.ts, save.ts, repo.ts   Drizzle schema, safe DDL, saves, queries
drizzle/                               migration SQL
tests/                                 node:test suites and fixtures (all fake data)
```
