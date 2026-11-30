import assert from "node:assert/strict";
import { test } from "node:test";
import {
	assertIdent,
	buildCreateTable,
	dataColumns,
	q,
	tableNameFor,
} from "../src/lib/db/ddl.ts";
import type { ExtractionSpec } from "../src/lib/extract/spec.ts";

const bad = [
	"x; drop table",
	'"a"',
	'a"; DROP TABLE documents; --',
	"Upper",
	"a".repeat(42),
	"",
	"1abc",
	"a-b",
	"a b",
	"ünï",
];

test("bad identifiers are rejected everywhere", () => {
	for (const name of bad) {
		assert.throws(() => assertIdent(name), `assertIdent ${name}`);
		assert.throws(() => tableNameFor(name), `tableNameFor ${name}`);
		// q() quotes final names (up to Postgres' 63 chars), so only the length case differs
		if (name.length <= 63)
			assert.throws(
				() => q(name.length === 42 ? "a".repeat(64) : name),
				`q ${name}`,
			);
	}
	assert.equal(assertIdent("a".repeat(41)), "a".repeat(41));
});

test("table names get the stmt_ prefix and versions", () => {
	assert.equal(tableNameFor("transactions"), "stmt_transactions");
	assert.equal(tableNameFor("transactions", 2), "stmt_transactions_v2");
});

const spec = {
	table: {
		columns: [
			{ key: "txn_date", type: "date" },
			{ key: "id", type: "text" },
			{ key: "amount", type: "number" },
		],
	},
} as unknown as ExtractionSpec;

test("DDL uses the fixed type map, quotes identifiers, renames reserved keys", () => {
	const ddl = buildCreateTable(
		"pdf_extract",
		tableNameFor("transactions"),
		dataColumns(spec),
	);
	assert.equal(
		ddl,
		[
			'CREATE TABLE "pdf_extract"."stmt_transactions" (',
			"  id bigserial PRIMARY KEY,",
			'  document_id uuid NOT NULL REFERENCES "pdf_extract"."documents"(id) ON DELETE CASCADE,',
			"  row_no int NOT NULL,",
			'  "txn_date" date,',
			'  "id_col" text,',
			'  "amount" numeric(20,4)',
			");",
			'CREATE INDEX ON "pdf_extract"."stmt_transactions" (document_id);',
		].join("\n"),
	);
});

test("a bad column key in the spec is rejected", () => {
	const evil = structuredClone(spec);
	evil.table.columns[0].key = 'x" text); DROP TABLE documents; --';
	assert.throws(() => dataColumns(evil));
});
