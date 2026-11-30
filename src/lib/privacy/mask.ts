import type { Line, Token } from "../pdf/lines.ts";
import { LABEL_ALLOWLIST } from "./allowlist.ts";

/**
 * Masks one token. Digits -> 9, uppercase -> A, any other letter -> a, combining marks dropped.
 * Punctuation, spaces and currency symbols survive. A token is kept verbatim only if its
 * letters form an allowlisted label and the rest is punctuation (e.g. "Balance:" or "No.").
 */
export function maskToken(text: string): string {
	const core = text.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
	const rest = text.replace(core, "");
	if (
		core &&
		LABEL_ALLOWLIST.has(core.toLowerCase()) &&
		!/[\p{L}\p{N}]/u.test(rest)
	)
		return text;
	return text
		.replace(/\p{M}/gu, "")
		.replace(/\p{Nd}/gu, "9")
		.replace(/\p{N}/gu, "9")
		.replace(/\p{Lu}/gu, "A")
		.replace(/\p{L}/gu, (c) => (c === "A" ? "A" : "a"));
}

export type MaskedLine = {
	id: string;
	page: number;
	y: number;
	tokens: Token[];
};

export function maskLines(lines: Line[]): MaskedLine[] {
	return lines.map((l) => ({
		...l,
		tokens: l.tokens.map((t) => ({ ...t, text: maskToken(t.text) })),
	}));
}
