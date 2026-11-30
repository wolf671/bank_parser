import { z } from "zod";
import type { Line } from "../pdf/lines.ts";

export const IDENT = /^[a-z][a-z0-9_]{0,40}$/;
const ident = z.string().regex(IDENT);
const lineId = z.string().regex(/^P\d+L\d+$/);
const dateFormat = z
	.string()
	.max(20)
	.nullable()
	.describe(
		"Required for date fields, e.g. 'DD MMM YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'. Null otherwise.",
	);

// Strict structured outputs need every key present, so optional fields are nullable instead.
export const SpecSchema = z.object({
	documentType: z.string().max(60).describe("e.g. bank_statement"),
	issuerHint: z
		.string()
		.max(60)
		.nullable()
		.describe("Only from visible label text, else null"),
	headerFields: z
		.array(
			z.object({
				key: ident.describe(
					"snake_case; use opening_balance / closing_balance for those",
				),
				label: z.string().max(80),
				lineId,
				tokenRange: z
					.array(z.number().int().min(0))
					.min(2)
					.max(2)
					.describe("[first, last] t index of the value"),
				type: z.enum(["text", "date", "number", "currency_code"]),
				dateFormat,
			}),
		)
		.max(40),
	table: z.object({
		headerLineIds: z
			.array(lineId)
			.max(100)
			.describe("Column header line(s); repeated headers on later pages too"),
		columns: z
			.array(
				z.object({
					key: ident,
					label: z.string().max(80),
					x0: z.number(),
					x1: z.number(),
					type: z.enum(["text", "date", "number"]),
					dateFormat,
					sign: z
						.enum(["positive", "negative"])
						.nullable()
						.describe(
							"For money-flow columns: credits/deposits positive, debits/withdrawals negative. Null for balance and non-flow columns.",
						),
				}),
			)
			.min(1)
			.max(30),
		rowAnchorColumn: ident.describe(
			"Column whose non-empty value starts a new row, usually the date",
		),
		textColumn: ident.describe(
			"Column that continuation lines append to, usually the description",
		),
		skipLineIds: z
			.array(lineId)
			.max(400)
			.describe("Page headers/footers, 'balance carried forward' lines etc."),
		stopAfterLineId: lineId
			.nullable()
			.describe("First line after the table ends (excluded), or null"),
	}),
	tableName: ident.describe("Proposed snake_case table name"),
});

export type ExtractionSpec = z.infer<typeof SpecSchema>;

/**
 * A stored template's skip/header line ids come from another document of the same layout.
 * Ids that don't exist here are harmless (shape matching still finds repeats), so drop them before validating.
 */
export function adaptTemplate(
	spec: ExtractionSpec,
	lines: Line[],
): ExtractionSpec {
	const ids = new Set(lines.map((l) => l.id));
	const s = structuredClone(spec);
	s.table.headerLineIds = s.table.headerLineIds.filter((id) => ids.has(id));
	s.table.skipLineIds = s.table.skipLineIds.filter((id) => ids.has(id));
	if (s.table.stopAfterLineId && !ids.has(s.table.stopAfterLineId))
		s.table.stopAfterLineId = null;
	return s;
}

/** Checks against the real document that zod cannot express. Returns error strings (ids only, no values). */
export function validateSpec(spec: ExtractionSpec, lines: Line[]): string[] {
	const errors: string[] = [];
	const byId = new Map(lines.map((l) => [l.id, l]));
	const { table } = spec;

	const headerKeys = new Set<string>();
	for (const f of spec.headerFields) {
		if (headerKeys.has(f.key)) errors.push(`duplicate header key ${f.key}`);
		headerKeys.add(f.key);
		const line = byId.get(f.lineId);
		const [a, b] = f.tokenRange;
		if (!line) errors.push(`header ${f.key}: unknown lineId ${f.lineId}`);
		else if (a > b || b >= line.tokens.length)
			errors.push(`header ${f.key}: tokenRange out of bounds`);
		if (f.type === "date" && !f.dateFormat)
			errors.push(`header ${f.key}: date needs dateFormat`);
	}

	const colKeys = new Set<string>();
	for (const c of table.columns) {
		if (colKeys.has(c.key)) errors.push(`duplicate column key ${c.key}`);
		colKeys.add(c.key);
		if (!(c.x0 < c.x1)) errors.push(`column ${c.key}: x0 must be < x1`);
		if (c.type === "date" && !c.dateFormat)
			errors.push(`column ${c.key}: date needs dateFormat`);
	}
	const sorted = [...table.columns].sort((p, q) => p.x0 - q.x0);
	for (let i = 1; i < sorted.length; i++)
		if (sorted[i].x0 < sorted[i - 1].x1)
			errors.push(`columns ${sorted[i - 1].key} and ${sorted[i].key} overlap`);

	if (!colKeys.has(table.rowAnchorColumn))
		errors.push(`rowAnchorColumn ${table.rowAnchorColumn} is not a column`);
	if (!colKeys.has(table.textColumn))
		errors.push(`textColumn ${table.textColumn} is not a column`);
	for (const id of [
		...table.headerLineIds,
		...table.skipLineIds,
		...(table.stopAfterLineId ? [table.stopAfterLineId] : []),
	])
		if (!byId.has(id)) errors.push(`unknown lineId ${id}`);
	if (table.headerLineIds.length === 0) errors.push("headerLineIds is empty");
	return errors;
}
