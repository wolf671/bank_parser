import type { Line, Token } from "../pdf/lines.ts";
import { LABEL_ALLOWLIST } from "../privacy/allowlist.ts";
import { maskToken } from "../privacy/mask.ts";
import type { ExtractionSpec } from "./spec.ts";

const isLabelWord = (t: string) => {
	const core = t.toLowerCase().replace(/[^\p{L}/]/gu, "");
	return (
		LABEL_ALLOWLIST.has(core.replace(/\//g, "")) ||
		core === "b/f" ||
		core === "c/f"
	);
};

export type Cell = string | null;
export type ExtractResult = {
	header: Record<string, Cell>;
	rows: Record<string, Cell>[];
	warnings: string[];
};

/** OCR often reads 0 as O and 1 as l/I/|. Fix that only in strings that are otherwise numeric. */
const ocrDigits = (s: string) =>
	/^[\d.,OoIl|]+$/.test(s) && /\d/.test(s)
		? s.replace(/[Oo]/g, "0").replace(/[Il|]/g, "1")
		: s;

/** Money as a canonical numeric string ("-1234.50"). Never a float. Returns null if unparseable. */
export function parseNumber(raw: string): string | null {
	let s = raw.trim().replace(/\s+/g, "");
	if (!s) return null;
	let neg = false;
	if (/^\(.*\)$/.test(s)) [neg, s] = [true, s.slice(1, -1)];
	if (/dr$/i.test(s)) [neg, s] = [true, s.slice(0, -2)];
	else if (/cr$/i.test(s)) s = s.slice(0, -2);
	if (s.endsWith("-")) [neg, s] = [true, s.slice(0, -1)];
	if (s.startsWith("-")) [neg, s] = [true, s.slice(1)];
	s = ocrDigits(s);
	s = s.replace(/^[^\d.,]+|[^\d.,]+$/g, ""); // currency symbols / codes
	const lastDot = s.lastIndexOf(".");
	const lastComma = s.lastIndexOf(",");
	if (lastDot >= 0 && lastComma >= 0) {
		// the later separator is the decimal point
		s =
			lastComma > lastDot
				? s.replace(/\./g, "").replace(",", ".")
				: s.replace(/,/g, "");
	} else if (lastComma >= 0) {
		s = /^\d{1,3}(,\d{3})+$/.test(s)
			? s.replace(/,/g, "")
			: s.replace(",", ".");
	} else if ((s.match(/\./g) ?? []).length > 1) {
		s = s.replace(/\./g, "");
	}
	if (!/^\d+(\.\d+)?$/.test(s)) return null;
	s = s.replace(/^0+(?=\d)/, "");
	return neg && /[1-9]/.test(s) ? `-${s}` : s;
}

const MONTHS = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];

/** Latest month/year the statement mentions; gives "DD MMM" dates their year. */
export type YearContext = { year: number; month: number };

export function inferYearContext(texts: string[]): YearContext | null {
	let best: YearContext | null = null;
	const consider = (month: number, year: number) => {
		if (month < 1 || month > 12) return;
		if (!best || year * 12 + month > best.year * 12 + best.month)
			best = { year, month };
	};
	for (const t of texts) {
		for (const m of t.matchAll(
			/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+((?:19|20)\d{2})\b/gi,
		))
			consider(MONTHS.indexOf(m[1].toLowerCase()) + 1, Number(m[2]));
		for (const m of t.matchAll(
			/\b\d{1,2}[/.-](\d{1,2})[/.-]((?:19|20)\d{2})\b/g,
		))
			consider(Number(m[1]), Number(m[2]));
	}
	return best;
}

/**
 * Parses with a format like "DD MMM YYYY" / "DD/MM/YY" into ISO YYYY-MM-DD, or null.
 * A format without a year ("DD MMM") takes it from yearCtx; months after the statement's last
 * month belong to the previous year (a Dec-Jan statement).
 */
export function parseDate(
	raw: string,
	format: string,
	yearCtx?: YearContext | null,
): string | null {
	const parts: string[] = [];
	const re = format.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D|[^YMD]/g, (t) => {
		if (/^[YMD]/.test(t)) {
			parts.push(t);
			if (t === "MMM" || t === "MMMM") return "([A-Za-z]+)";
			return t.length === 1 ? "([\\dOoIl|]{1,2})" : `([\\dOoIl|]{${t.length}})`;
		}
		return /\s/.test(t) ? "\\s*" : t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	});
	const m = raw.trim().match(new RegExp(`^${re}$`));
	if (!m) return null;
	let y = 0;
	let mo = 0;
	let d = 0;
	parts.forEach((p, i) => {
		const named = p === "MMM" || p === "MMMM";
		const v = named ? m[i + 1] : ocrDigits(m[i + 1]);
		if (p[0] === "Y") y = p === "YY" ? 2000 + Number(v) : Number(v);
		else if (p[0] === "D") d = Number(v);
		else
			mo = named ? MONTHS.indexOf(v.slice(0, 3).toLowerCase()) + 1 : Number(v);
	});
	if (!parts.some((p) => p[0] === "Y") && yearCtx)
		y = mo > yearCtx.month ? yearCtx.year - 1 : yearCtx.year;
	const dt = new Date(Date.UTC(y, mo - 1, d));
	if (!y || mo < 1 || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d)
		return null;
	return dt.toISOString().slice(0, 10);
}

const SCALE = 4;
const toScaled = (n: string): bigint => {
	const [i, f = ""] = n.replace("-", "").split(".");
	const v = BigInt(i + f.padEnd(SCALE, "0").slice(0, SCALE));
	return n.startsWith("-") ? -v : v;
};
const fromScaled = (v: bigint): string => {
	const a = (v < 0n ? -v : v).toString().padStart(SCALE + 1, "0");
	return `${v < 0n ? "-" : ""}${a.slice(0, -SCALE)}.${a.slice(-SCALE, -SCALE + 2)}`;
};

const lineText = (tokens: Token[]) => tokens.map((t) => t.text).join(" ");
const shape = (l: Line) => l.tokens.map((t) => maskToken(t.text)).join(" ");
/** Number/date cells with no letter or digit at all ("-", "=~", OCR specks) are empty. */
const hasContent = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * What went wrong when applying a spec, in RAW form. Server-only: it reaches the LLM only through
 * buildLlmPayload, which masks every text before sending.
 */
export type Diagnostics = {
	unparsed: { lineId: string; column: string; type: string; text: string }[];
	/** skipped lines that carry values in number/date columns: possibly lost rows, or totals to skip */
	suspicious: { lineId: string }[];
	rowCount: number;
	reconcile: string | null;
};

/** Lower is better. 0 means nothing for the AI to review. */
export const problemScore = (d: Diagnostics) =>
	d.unparsed.length +
	d.suspicious.length +
	(d.rowCount === 0 ? 100 : 0) +
	(d.reconcile ? 1 : 0);

/** Runs a validated spec over the real lines, on the server. */
export function applySpec(
	spec: ExtractionSpec,
	lines: Line[],
	diag?: Diagnostics,
): ExtractResult {
	const warnings: string[] = [];
	const byId = new Map(lines.map((l) => [l.id, l]));
	const { table } = spec;

	// header raw values first: they also tell us the statement's year
	const headerRaw = spec.headerFields.map((f) => {
		const line = byId.get(f.lineId);
		return line
			? lineText(line.tokens.slice(f.tokenRange[0], f.tokenRange[1] + 1))
			: "";
	});
	const yearCtx =
		inferYearContext(headerRaw) ??
		inferYearContext(
			lines.filter((l) => l.page === 1).map((l) => lineText(l.tokens)),
		);

	const header: Record<string, Cell> = {};
	spec.headerFields.forEach((f, i) => {
		const raw = headerRaw[i];
		const v = convert(raw, f.type, f.dateFormat, yearCtx, (used) =>
			warnings.push(
				`Header "${f.label}": date format "${f.dateFormat}" did not match; used "${used}"`,
			),
		);
		if (raw && v === null)
			warnings.push(`Header "${f.label}": could not parse as ${f.type}`);
		header[f.key] = v ?? (raw || null);
	});

	// Lines the LLM never saw are matched by masked shape: a repeated header or footer has the same shape.
	const shapesOf = (ids: string[]) =>
		new Set(
			ids.flatMap((id) => {
				const l = byId.get(id);
				return l ? [shape(l)] : [];
			}),
		);
	const headerShapes = shapesOf(table.headerLineIds);
	const skipShapes = shapesOf(table.skipLineIds);
	const isHeader = (l: Line) =>
		table.headerLineIds.includes(l.id) || headerShapes.has(shape(l));
	const pagesWithHeader = new Set(lines.filter(isHeader).map((l) => l.page));

	const anchorCol = table.columns.find((c) => c.key === table.rowAnchorColumn);
	const textCols = new Set(
		table.columns.filter((c) => c.type === "text").map((c) => c.key),
	);
	// a row starts only where the anchor cell really is a value of its type (e.g. a valid date)
	const startsRow = (raw: string | undefined) =>
		!!raw &&
		hasContent(raw) &&
		(!anchorCol ||
			anchorCol.type === "text" ||
			convert(raw, anchorCol.type, anchorCol.dateFormat, yearCtx) !== null);

	const rawRows: Record<string, string>[] = [];
	const rowLineIds: string[] = [];
	const suspicious: Diagnostics["suspicious"] = [];
	let ignored = 0;
	let inTable = false;
	let page = 0;
	for (const l of lines) {
		if (l.id === table.stopAfterLineId) break;
		if (l.page !== page) {
			page = l.page;
			// a page without a repeated column header continues the table from its top
			inTable = inTable && !pagesWithHeader.has(page);
		}
		if (isHeader(l)) {
			inTable = true;
			continue;
		}
		if (
			!inTable ||
			table.skipLineIds.includes(l.id) ||
			skipShapes.has(shape(l))
		)
			continue;

		const cells: Record<string, string> = {};
		for (const t of l.tokens) {
			const col = bestColumn(t, table.columns);
			if (col) cells[col] = cells[col] ? `${cells[col]} ${t.text}` : t.text;
		}
		if (Object.keys(cells).length === 0) continue;
		if (startsRow(cells[table.rowAnchorColumn])) {
			rawRows.push(cells);
			rowLineIds.push(l.id);
		} else if (
			!cells[table.rowAnchorColumn] &&
			rawRows.length &&
			Object.keys(cells).every((k) => textCols.has(k))
		) {
			// continuation: only text cells, e.g. a wrapped description or reference
			const prev = rawRows[rawRows.length - 1];
			const extra = lineText(l.tokens);
			prev[table.textColumn] = prev[table.textColumn]
				? `${prev[table.textColumn]} ${extra}`
				: extra;
		} else {
			ignored++; // totals, carried-forward lines, footer prose, unreadable dates
			// Lines with statement label words (BALANCE B/F, Total Withdrawals, a header remnant) are
			// expected skips. Only unlabelled lines with values may be lost rows worth an AI review.
			const labelled = l.tokens.some((t) => isLabelWord(t.text));
			// a real value (parses as its column's type), not a stray digit inside prose
			const hasRealValue = table.columns.some(
				(c) =>
					c.type !== "text" &&
					!!cells[c.key] &&
					convert(cells[c.key], c.type, c.dateFormat, yearCtx) !== null,
			);
			if (!labelled && hasRealValue) suspicious.push({ lineId: l.id });
		}
	}

	const fellBack = new Set<string>();
	const unparsed = new Map<string, number[]>();
	const unparsedCells: Diagnostics["unparsed"] = [];
	const rows = rawRows.map((cells, i) => {
		const row: Record<string, Cell> = {};
		for (const c of table.columns) {
			const cell = cells[c.key] ?? "";
			const raw = c.type !== "text" && !hasContent(cell) ? "" : cell;
			let v = convert(raw, c.type, c.dateFormat, yearCtx, (used) => {
				if (fellBack.has(c.key)) return;
				fellBack.add(c.key);
				warnings.push(
					`Column "${c.label}": date format "${c.dateFormat}" did not match; used "${used}"`,
				);
			});
			if (raw && v === null) {
				unparsed.set(c.label, [...(unparsed.get(c.label) ?? []), i + 1]);
				unparsedCells.push({
					lineId: rowLineIds[i],
					column: c.key,
					type: c.type,
					text: raw,
				});
			}
			if (
				v !== null &&
				c.type === "number" &&
				c.sign === "negative" &&
				v !== "0"
			)
				v = `-${v.replace(/^-/, "")}`;
			if (v !== null && c.type === "number" && c.sign === "positive")
				v = v.replace(/^-/, "");
			row[c.key] = v ?? (raw || null);
		}
		return row;
	});

	for (const [label, rowNos] of unparsed) {
		const type = table.columns.find((c) => c.label === label)?.type;
		const list =
			rowNos.slice(0, 8).join(", ") +
			(rowNos.length > 8 ? ` and ${rowNos.length - 8} more` : "");
		warnings.push(
			`Column "${label}": ${rowNos.length} value(s) could not be read as ${type} (rows ${list})`,
		);
	}
	if (ignored)
		warnings.push(
			`${ignored} line(s) inside the table were skipped: no readable ${anchorCol?.label ?? "row start"} and not a text continuation (totals, carried-forward lines, footers or misread dates).`,
		);
	const rec = reconcile(spec, header, rows);
	if (rec) warnings.push(rec);
	if (rows.length === 0) warnings.push("No table rows found");
	if (diag)
		Object.assign(diag, {
			unparsed: unparsedCells,
			suspicious,
			rowCount: rows.length,
			reconcile: rec,
		});
	return { header, rows, warnings };
}

// Tried in order when the spec's date format fails. Day-first: MM/DD is never guessed.
const FALLBACK_DATE_FORMATS = [
	"DD MMM YYYY",
	"DD-MMM-YYYY",
	"DD MMM YY",
	"DD-MMM-YY",
	"D MMMM YYYY",
	"MMM DD, YYYY",
	"DD/MM/YYYY",
	"DD-MM-YYYY",
	"DD.MM.YYYY",
	"YYYY-MM-DD",
	"DD/MM/YY",
	"DD MMM",
	"D MMM",
];

function convert(
	raw: string,
	type: string,
	fmt: string | null,
	yearCtx: YearContext | null,
	onFallback?: (used: string) => void,
): string | null {
	if (!raw) return null;
	if (type === "number") return parseNumber(raw);
	if (type === "date") {
		const v = fmt ? parseDate(raw, fmt, yearCtx) : null;
		if (v) return v;
		for (const f of FALLBACK_DATE_FORMATS) {
			const fb = parseDate(raw, f, yearCtx);
			if (fb) {
				onFallback?.(f);
				return fb;
			}
		}
		return null;
	}
	if (type === "currency_code")
		return /^[A-Za-z]{3}$/.test(raw) ? raw.toUpperCase() : null;
	return raw;
}

/** Column with the largest horizontal overlap with the token. */
function bestColumn(
	t: Token,
	cols: ExtractionSpec["table"]["columns"],
): string | null {
	let best: string | null = null;
	let bestOverlap = 0;
	for (const c of cols) {
		const overlap = Math.min(t.x1, c.x1) - Math.max(t.x0, c.x0);
		if (overlap > bestOverlap) [best, bestOverlap] = [c.key, overlap];
	}
	return best;
}

const isNum = (v: Cell | undefined): v is string =>
	typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v);

/** opening + signed flows = closing. Returns a warning or null. Never blocks. */
export function reconcile(
	spec: ExtractionSpec,
	header: Record<string, Cell>,
	rows: Record<string, Cell>[],
): string | null {
	const num = spec.headerFields.filter((f) => f.type === "number");
	const opening = header[num.find((f) => f.key.includes("opening"))?.key ?? ""];
	const closing = header[num.find((f) => f.key.includes("closing"))?.key ?? ""];
	const flows = spec.table.columns.filter((c) => c.type === "number" && c.sign);
	if (!isNum(opening) || !isNum(closing) || flows.length === 0) return null;
	let sum = toScaled(opening);
	for (const r of rows)
		for (const c of flows)
			if (isNum(r[c.key])) sum += toScaled(r[c.key] as string);
	const diff = toScaled(closing) - sum;
	if (diff === 0n) return null;
	return `Reconciliation: opening + credits − debits = ${fromScaled(sum)}, but closing is ${fromScaled(toScaled(closing))} (difference ${fromScaled(diff)})`;
}
