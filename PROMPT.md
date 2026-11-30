# Build: privacy-first PDF statement extractor (Next.js)

You are building a new Next.js app in this empty repo. Read this whole prompt before writing code. State your plan (files, risks, verification) first, then build it in the phases at the end. **No commits or pushes unless I say so.**

## 1. The one rule that defines this project

**The LLM never sees document data.** It works the way our Kagami BI assistant does: the model gets *structure* (like a schema) and returns *instructions*. Our server then runs those instructions on the real data locally.

- The real PDF text never leaves the server. Only a **masked skeleton** goes to OpenAI.
- The LLM returns an **ExtractionSpec**: a declarative layout description in JSON, validated with zod. It never returns data values, SQL, regex or code.
- The server applies the spec to the real text and builds the data JSON. It also builds any DDL itself, from whitelisted parts.
- Exactly **one function** builds the LLM payload: `src/lib/privacy/buildLlmPayload.ts`. Every OpenAI call goes through it. A self-check (section 9) proves that no raw value survives it.

If any feature would need the LLM to see real values, stop and ask me. Don't work around the rule.

## 2. Stack (don't add others without asking)

- Next.js (latest stable), App Router, **TypeScript**, `src/` dir, alias `@/` → `src/`
- UI: MUI, react-hook-form + zod, TanStack Table
- PDF: `pdfjs-dist` (legacy build, server-side) for text items **with x/y coordinates**
- DB: Postgres via `drizzle-orm` + `pg`, plus pgvector (`vector(1536)`)
- AI: official `openai` SDK
- Tests: Node's built-in `node:test` runner (`npm test`). No test framework dependency.
- Lint: Biome

## 3. Environment

`.env.local` is already in the repo root. **Read only the variable names. Never print, log or echo the values. Never commit the file.** Before anything else, make sure `.gitignore` contains `.env*`, except `.env.example`. Then create `.env.example` with the same keys and empty values.

Variables: `DB_HOST DB_PORT DB_USER DB_PASSWORD DB_NAME DB_SSL DB_MIN_POOL DB_MAX_POOL APP_DB_SCHEMA OPENAI_API_KEY AI_LLM_MODEL AI_EMBEDDING_MODEL AI_EMBEDDING_DIMENSIONS AI_MAX_TOKENS AI_MAX_RETRIES AI_REQUEST_TIMEOUT_MS TEMPLATE_MATCH_THRESHOLD MAX_UPLOAD_MB MAX_PAGES`

- All secrets are server-only. Nothing gets a `NEXT_PUBLIC_` prefix.
- Validate env once at boot with zod (`src/lib/env.ts`). Fail fast with the **name** of the missing var, never its value.
- The DB is a **shared dev database**. Everything this app creates goes inside `APP_DB_SCHEMA` (`pdf_extract`). Never touch any other schema. Don't run `CREATE EXTENSION`. If pgvector or `CREATE` privilege is missing, stop and tell me.
- `gpt-5-mini` is a reasoning model, so don't send `temperature`. Use structured outputs (`response_format: { type: "json_schema", strict: true }`) generated from the zod spec schema.

## 4. Pipeline (server, `POST /api/extract`)

1. **Validate upload.** The upload is untrusted. Require multipart, `application/pdf`, magic bytes `%PDF-`, size ≤ `MAX_UPLOAD_MB` and pages ≤ `MAX_PAGES`. Reject encrypted PDFs. Reject PDFs with no text layer with the message "scanned PDF, OCR not supported". Hash the bytes with sha256. If that hash already exists in `documents`, return the existing result. Don't store the PDF file. Process it in memory.
2. **Extract lines.** Group pdfjs text items into lines by page and y (tolerance ±2pt), sorted by x. Each line is `{ id: "P{page}L{n}", page, y, tokens: [{ text, x0, x1 }] }`. This real structure stays on the server.
3. **Mask** (`src/lib/privacy/mask.ts`), token by token:
   - Digits → `9`, uppercase → `A`, lowercase → `a`. Keep punctuation, spaces, currency symbols and x positions. Example: `15 JAN 2025` → `99 AAA 9999`, `1,234.50-` → `9,999.99-`.
   - **Exception:** keep a token as-is only when its lowercase form is in a fixed **label allowlist** (`src/lib/privacy/allowlist.ts`). Examples: date, description, particulars, details, withdrawal, withdrawals, deposit, deposits, debit, credit, balance, amount, opening, closing, brought, forward, carried, total, page, of, statement, account, no, number, period, from, to, currency, transaction, value, cheque, reference, ref, branch, type. Month names are **not** on the list, because they're data.
   - Names, descriptions, account numbers, addresses and amounts always come out masked. When in doubt, mask.
4. **Template match (embeddings).** Embed the masked skeleton of page 1's first 60 lines with `AI_EMBEDDING_MODEL`. Search `templates` by cosine similarity. If the best score is ≥ `TEMPLATE_MATCH_THRESHOLD`, reuse that spec and skip the LLM. If applying it yields 0 rows or fails validation, fall back to the LLM.
5. **LLM call** (only through `buildLlmPayload`). Send:
   - the masked lines (cap 400, sampled across pages: the first page in full plus the head and tail of the others)
   - the page width
   - the ExtractionSpec JSON schema
   - a system prompt that says: "You see a masked bank or financial statement. Describe its layout. Never invent values. Refer to lines by id and to columns by x-range."

   Retry up to `AI_MAX_RETRIES` on invalid JSON, and fail with a clear error after that.
6. **Apply the spec locally** (`src/lib/extract/applySpec.ts`). This gives `{ header: {key: value}, rows: [{col: value}], warnings: [] }`.
   - Numbers: strip thousands separators. Treat `(x)`, a trailing `-` and `DR` as negative. Use the `numeric` string form and never floats, because this is money.
   - Dates: parse with the spec's format into ISO `YYYY-MM-DD`.
   - A line that is not a row start (its anchor column is empty) is a continuation. Append its text to the previous row's text column.
   - **Reconcile:** if opening, closing and debit/credit columns exist, check that opening + credits − debits = closing. Show any difference as a warning. Never block on it.
7. Save a `documents` row (status `extracted`). Return the result plus the **exact masked payload that was sent**, so the UI can show it.

## 5. ExtractionSpec (zod, `src/lib/extract/spec.ts`)

```ts
{
  documentType: string,                       // e.g. "bank_statement"
  issuerHint: string | null,                  // only from allowlisted/visible label text, else null
  headerFields: Array<{
    key: string,                              // snake_case, ^[a-z][a-z0-9_]{0,40}$
    label: string,
    lineId: string,                           // must exist in skeleton
    tokenRange: [number, number],             // value tokens within that line
    type: "text" | "date" | "number" | "currency_code",
    dateFormat?: string                       // e.g. "DD MMM YYYY"
  }>,
  table: {
    headerLineIds: string[],                  // column header line(s), repeated per page
    columns: Array<{
      key: string, label: string,
      x0: number, x1: number,                 // band in pdf points
      type: "text" | "date" | "number",
      dateFormat?: string,
      sign?: "positive" | "negative"          // e.g. withdrawals => negative
    }>,
    rowAnchorColumn: string,                  // column whose non-empty value starts a new row
    textColumn: string,                       // continuation lines append here
    skipLineIds: string[],                    // page headers/footers/"balance carried forward"
    stopAfterLineId: string | null
  },
  tableName: string                           // proposed, ^[a-z][a-z0-9_]{0,40}$
}
```

Validate every `lineId` and column key on the server. Reject overlapping x-bands. Lines that aren't sent to the LLM (because of the cap) are still processed by `applySpec`, matched by x-bands and page headers.

## 6. Database (Drizzle, schema `APP_DB_SCHEMA`)

- `documents`: `id uuid pk`, `file_name`, `sha256 unique`, `page_count`, `document_type`, `template_id`, `spec jsonb`, `result jsonb`, `status` (`extracted` | `saved`), `target_table`, `created_at`, `updated_at`
- `templates`: `id uuid pk`, `skeleton_embedding vector(1536)`, `spec jsonb`, `table_name`, `use_count`, `created_at`. Add an hnsw cosine index.
- **Dynamic data tables:** these are the "db table created for it".
  - The server builds the DDL from the validated spec, never from LLM text. Identifiers must match `^[a-z][a-z0-9_]{0,40}$` and get the prefix `stmt_`. Quote them with `"`. Types map only from a fixed map: text→`text`, date→`date`, number→`numeric(20,4)`, currency_code→`char(3)`.
  - Each table gets `id bigserial pk`, `document_id uuid references documents(id) on delete cascade`, `row_no int`, plus the spec columns. The table holds rows. Header fields go in `documents.result`.
  - **Show the DDL preview in the UI. Create the table only after the user clicks Confirm.** If the table exists with different columns, don't alter it. Offer `<name>_v2`.
- Migrations go through drizzle-kit for the static tables. **Ask me before running any migration or DDL against the DB.**
- Use parameterised queries everywhere, plus one transaction per save (delete + reinsert rows for that `document_id`, so a re-save works).

## 7. UI (single page, `src/app/page.tsx`)

1. **Upload:** a dropzone using a native `<input type="file" accept="application/pdf">`. Selecting a file **automatically** calls `/api/extract`. Show step progress: Validating → Reading → Masking → Matching template / Asking AI → Extracting. Show errors as clear text.
2. **Result tabs:**
   - **JSON.** Pretty, editable JSON (textarea plus a zod validity indicator).
   - **What the AI saw.** The masked payload, read-only. This is the transparency tab.
   - **Spec.** The ExtractionSpec, read-only.
3. **"Populate form" button:** loads the JSON into an editable view.
   - Header fields go in a react-hook-form form.
   - Rows go in an editable TanStack Table (inline cell edit, add row, delete row).
   - Show reconciliation warnings.
   - JSON and form share **one state source**, so edits in either show in the other.
4. **Save to DB:** show a DDL preview if the table is new, then Confirm. Then insert and show the row count saved. Validate on the server again before insert. Never trust the client's types.
5. A small list of previously saved documents, so you can reopen them.

## 8. Security and robustness checklist

- The app has **no auth**. Run it on localhost only, and add a README warning: "don't deploy without auth".
- Rate limit `/api/extract` in memory per IP (e.g. 20/hour).
- Never log raw text, values or env values. Logs may contain doc id, page count, timings and token usage.
- Set an OpenAI timeout (`AI_REQUEST_TIMEOUT_MS`). Give the user a helpful error, and show no stack traces in responses.
- Cap the JSON body size on the save route. Cap rows at 50,000.
- Known, accepted leakage: the masked skeleton reveals layout, row count and digit lengths (amount magnitudes). Write this in the README.

## 9. Required checks (`npm test`, node:test)

- `mask.test.ts`: on a fixture of fake statement lines (invented names, numbers, IBAN-like strings), assert that the output contains **no digit 0-8**, and that every alphabetic token is either an allowlisted label or made only of `A`/`a`.
- `buildLlmPayload.test.ts`: assert that the payload has no substring of length ≥ 4 from the fixture's raw values.
- `applySpec.test.ts`: run a hand-written spec over the fixture lines and check the rows, continuation lines, negatives and dates. Also check that reconciliation flags a deliberate mismatch.
- `ddl.test.ts`: assert that bad identifiers (`x; drop table`, `"a"`, uppercase, too long) are rejected.
- Also run `npm run lint` and `npm run build`. Report what passed and failed. Don't claim anything that wasn't run.

## 10. Phases (stop and report after each)

1. Scaffold, env validation, `.gitignore`/`.env.example`, Biome, and the test runner.
2. PDF line extraction, masking, payload builder, and their tests. No network calls yet.
3. Spec schema, OpenAI call, `applySpec`, reconciliation, and their tests.
4. Drizzle schema and migration SQL. **Show it to me before running it.** After that: the template table and embedding match.
5. UI: upload, auto-extract, tabs, populate, edit, DDL preview, save.
6. README: setup, privacy model, known leakage, limits (no OCR, no auth).

Done means: checks reported honestly, the privacy rule enforced by tests, no secrets in git, and me approving every DB write path before it runs.
