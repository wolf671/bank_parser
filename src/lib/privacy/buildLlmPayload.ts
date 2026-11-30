import type { Diagnostics } from "../extract/applySpec.ts";
import type { ExtractionSpec } from "../extract/spec.ts";
import type { Line } from "../pdf/lines.ts";
import { type MaskedLine, maskLines, maskToken } from "./mask.ts";

export const LINE_CAP = 400;
const EMBED_LINES = 60;
const REVIEW_UNPARSED_CAP = 30;
const REVIEW_SUSPICIOUS_CAP = 20;
const RUN_GAP = 6; // pt; tokens closer than this (about a space) are shown as one run

export const SYSTEM_PROMPT = [
	"You see a masked bank or financial statement. Describe its layout. Never invent values.",
	"Refer to lines by id and to columns by x-range.",
	"Masking: digits are 9, uppercase letters A, lowercase a. Only generic label words are shown verbatim.",
	"Each line is: <lineId> y=<y>: then runs of tokens as [t<first>-<last> x<x0>-<x1>] <text>.",
	"tokenRange in headerFields refers to the t indices within that line (inclusive). It covers only the value tokens, never the label tokens before it.",
	"dateFormat describes the whole date value as it appears in the cells: e.g. '99 AAA 9999' is 'DD MMM YYYY', '99/99/9999' is 'DD/MM/YYYY'.",
	"Column x0/x1 bands are PDF points, must not overlap, and must cover the values of that column on every page.",
].join("\n");

export type LlmPayload = {
	/** messages for the spec call; the only document-derived text sent to the LLM */
	messages: { role: "system" | "user" | "assistant"; content: string }[];
	/** text for the template-match embedding */
	embeddingInput: string;
	sentLineIds: string[];
};

/** Page 1 in full, then head and tail of the other pages, up to LINE_CAP lines. */
export function sampleLines<T extends { page: number }>(
	lines: T[],
	cap = LINE_CAP,
): T[] {
	const first = lines.filter((l) => l.page === 1).slice(0, cap);
	const others = new Map<number, T[]>();
	for (const l of lines)
		if (l.page !== 1) others.set(l.page, [...(others.get(l.page) ?? []), l]);
	const budget = cap - first.length;
	if (budget <= 0 || others.size === 0) return first;
	const per = Math.max(1, Math.floor(budget / (others.size * 2)));
	const out = [...first];
	for (const pageLines of others.values()) {
		const picked =
			pageLines.length <= per * 2
				? pageLines
				: [...pageLines.slice(0, per), ...pageLines.slice(-per)];
		for (const l of picked) if (out.length < cap) out.push(l);
	}
	return out;
}

export function renderLine(l: MaskedLine): string {
	const t = l.tokens;
	const runs: string[] = [];
	let start = 0;
	for (let i = 1; i <= t.length; i++) {
		if (i === t.length || t[i].x0 - t[i - 1].x1 > RUN_GAP) {
			const text = t
				.slice(start, i)
				.map((x) => x.text)
				.join(" ");
			runs.push(`[t${start}-${i - 1} x${t[start].x0}-${t[i - 1].x1}] ${text}`);
			start = i;
		}
	}
	return `${l.id} y=${l.y}: ${runs.join(" | ")}`;
}

/**
 * THE ONLY place that turns document content into anything sent to OpenAI.
 * Takes raw lines and masks them here, so callers cannot pass raw text through.
 */
export function buildLlmPayload(
	doc: { pageWidth: number; lines: Line[] },
	/** a correction round: the AI's previous spec plus what went wrong applying it (raw, masked here) */
	review?: { previousSpec: ExtractionSpec; diagnostics: Diagnostics },
): LlmPayload {
	const masked = maskLines(doc.lines);
	const sent = sampleLines(masked);
	const pages = new Set(masked.map((l) => l.page)).size;
	const user = [
		`pageWidth=${doc.pageWidth} pages=${pages} totalLines=${masked.length} sentLines=${sent.length}`,
		...sent.map(renderLine),
	].join("\n");
	const embeddingInput = masked
		.filter((l) => l.page === 1)
		.slice(0, EMBED_LINES)
		.map((l) => l.tokens.map((x) => x.text).join(" "))
		.join("\n");
	return {
		messages: [
			{ role: "system", content: SYSTEM_PROMPT },
			{ role: "user", content: user },
			...(review
				? [
						// the AI's own earlier answer: layout only, it never contained document values
						{
							role: "assistant" as const,
							content: JSON.stringify(review.previousSpec),
						},
						{
							role: "user" as const,
							content: reviewMessage(masked, review.diagnostics),
						},
					]
				: []),
		],
		embeddingInput,
		sentLineIds: sent.map((l) => l.id),
	};
}

const maskText = (s: string) =>
	s.split(/\s+/).filter(Boolean).map(maskToken).join(" ");

function reviewMessage(masked: MaskedLine[], d: Diagnostics): string {
	const byId = new Map(masked.map((l) => [l.id, l]));
	const out = [
		`Your spec was applied to the real document on the server. Result: ${d.rowCount} row(s). Problems (values masked):`,
	];
	for (const u of d.unparsed.slice(0, REVIEW_UNPARSED_CAP))
		out.push(
			`- line ${u.lineId}, column ${u.column}: cell '${maskText(u.text)}' is not a valid ${u.type}`,
		);
	if (d.unparsed.length > REVIEW_UNPARSED_CAP)
		out.push(
			`- ...and ${d.unparsed.length - REVIEW_UNPARSED_CAP} more unreadable cells`,
		);
	for (const s of d.suspicious.slice(0, REVIEW_SUSPICIOUS_CAP)) {
		const l = byId.get(s.lineId);
		out.push(
			`- skipped line (no valid row start, but has values in number/date columns): ${l ? renderLine(l) : s.lineId}`,
		);
	}
	if (d.suspicious.length > REVIEW_SUSPICIOUS_CAP)
		out.push(
			`- ...and ${d.suspicious.length - REVIEW_SUSPICIOUS_CAP} more such lines`,
		);
	if (d.reconcile) out.push(`- ${maskText(d.reconcile)}`);
	if (d.rowCount === 0) out.push("- no rows were found at all");
	out.push(
		"Return a corrected, complete spec. Typical fixes: column x-bands, dateFormat, rowAnchorColumn, headerLineIds,",
		"skipLineIds for totals / balance brought or carried forward / footer lines, stopAfterLineId where the table ends.",
		"Some cells may be unreadable scan noise; do not distort the layout to fit them.",
	);
	return out.join("\n");
}
