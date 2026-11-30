import { z } from "zod";
import type { ExtractionSpec } from "./spec.ts";

export const MAX_ROWS = 50_000;

const isoDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD")
	.refine((s) => {
		const d = new Date(`${s}T00:00:00Z`);
		return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
	}, "not a real date");
// fits numeric(20,4)
const numeric = z
	.string()
	.regex(/^-?\d{1,16}(\.\d{1,4})?$/, "expected a number like -1234.50");

export const valueSchema = {
	text: z.string().max(5000),
	date: isoDate,
	number: numeric,
	currency_code: z.string().regex(/^[A-Z]{3}$/, "expected a 3-letter code"),
} as const;

/** The only accepted shape of a result for this spec. Used by the UI and re-checked by the server. */
export function resultSchemaFor(spec: ExtractionSpec) {
	const header = Object.fromEntries(
		spec.headerFields.map((f) => [f.key, valueSchema[f.type].nullable()]),
	);
	const row = Object.fromEntries(
		spec.table.columns.map((c) => [c.key, valueSchema[c.type].nullable()]),
	);
	return z.object({
		header: z.object(header).strict(),
		rows: z.array(z.object(row).strict()).max(MAX_ROWS),
		warnings: z.array(z.string().max(1000)).max(1000),
	});
}

export type EditableResult = z.infer<ReturnType<typeof resultSchemaFor>>;
