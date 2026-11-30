import { type ExtractionSpec, IDENT } from "../extract/spec.ts";

/** Fixed type map. The only SQL types a dynamic table can ever get. */
export const TYPE_MAP = {
	text: "text",
	date: "date",
	number: "numeric(20,4)",
	currency_code: "char(3)",
} as const;

const FINAL_IDENT = /^[a-z][a-z0-9_]{0,62}$/;
const RESERVED = new Set(["id", "document_id", "row_no"]);
export const TABLE_PREFIX = "stmt_";

export function assertIdent(name: string, re: RegExp = IDENT): string {
	if (typeof name !== "string" || !re.test(name))
		throw new Error("Invalid identifier");
	return name;
}

export const q = (name: string) => `"${assertIdent(name, FINAL_IDENT)}"`;

/** stmt_<spec tableName>, optionally versioned (_v2, _v3...). */
export function tableNameFor(specTableName: string, version = 1): string {
	const base = `${TABLE_PREFIX}${assertIdent(specTableName)}`;
	return assertIdent(version > 1 ? `${base}_v${version}` : base, FINAL_IDENT);
}

export type DataColumn = { key: string; name: string; sqlType: string };

/** Spec columns -> SQL columns. Keys that collide with system columns get a "_col" suffix. */
export function dataColumns(spec: ExtractionSpec): DataColumn[] {
	return spec.table.columns.map((c) => {
		assertIdent(c.key);
		const name = RESERVED.has(c.key) ? `${c.key}_col` : c.key;
		return {
			key: c.key,
			name: assertIdent(name, FINAL_IDENT),
			sqlType: TYPE_MAP[c.type],
		};
	});
}

/** Builds CREATE TABLE from whitelisted parts only. No text from the LLM is interpolated unchecked. */
export function buildCreateTable(
	schema: string,
	table: string,
	cols: DataColumn[],
	documentsTable = "documents",
): string {
	const lines = [
		"id bigserial PRIMARY KEY",
		`document_id uuid NOT NULL REFERENCES ${q(schema)}.${q(documentsTable)}(id) ON DELETE CASCADE`,
		"row_no int NOT NULL",
		...cols.map((c) => `${q(c.name)} ${c.sqlType}`),
	];
	return [
		`CREATE TABLE ${q(schema)}.${q(table)} (`,
		`  ${lines.join(",\n  ")}`,
		");",
		`CREATE INDEX ON ${q(schema)}.${q(table)} (document_id);`,
	].join("\n");
}
