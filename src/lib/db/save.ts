import type pg from "pg";
import { env } from "../env.ts";
import type { EditableResult } from "../extract/resultSchema.ts";
import type { ExtractionSpec } from "../extract/spec.ts";
import { getPool } from "./client.ts";
import {
	buildCreateTable,
	type DataColumn,
	dataColumns,
	q,
	tableNameFor,
} from "./ddl.ts";

const INFO_TYPE: Record<string, string> = {
	text: "text",
	date: "date",
	"numeric(20,4)": "numeric",
	"char(3)": "character",
};

export type TablePlan = {
	table: string;
	isNew: boolean;
	ddl: string | null;
	columns: DataColumn[];
};

async function existingColumns(
	c: pg.PoolClient | pg.Pool,
	schema: string,
	table: string,
) {
	const r = await c.query<{ column_name: string; data_type: string }>(
		"select column_name, data_type from information_schema.columns where table_schema = $1 and table_name = $2",
		[schema, table],
	);
	return r.rows;
}

/**
 * Picks the data table: the document's previous table, else stmt_<name>, else stmt_<name>_v2, ...
 * An existing table is reused only if its columns match exactly. Never ALTERs anything.
 */
export async function planTable(
	spec: ExtractionSpec,
	previousTable: string | null,
): Promise<TablePlan> {
	const schema = env().APP_DB_SCHEMA;
	const columns = dataColumns(spec);
	const want = new Map<string, string>([
		["id", "bigint"],
		["document_id", "uuid"],
		["row_no", "integer"],
		...columns.map((c) => [c.name, INFO_TYPE[c.sqlType]] as [string, string]),
	]);
	const candidates = previousTable ? [previousTable] : [];
	for (let v = 1; v <= 20; v++)
		candidates.push(tableNameFor(spec.tableName, v));
	for (const table of candidates) {
		const have = await existingColumns(getPool(), schema, table);
		if (have.length === 0)
			return {
				table,
				isNew: true,
				ddl: buildCreateTable(schema, table, columns),
				columns,
			};
		const same =
			have.length === want.size &&
			have.every((h) => want.get(h.column_name) === h.data_type);
		if (same) return { table, isNew: false, ddl: null, columns };
	}
	throw new Error("No free table name (tried 20 versions)");
}

const PARAM_LIMIT = 60_000; // Postgres allows 65535 bind params per statement

/** One transaction: create table (if confirmed new), replace this document's rows, update the document. */
export async function saveResult(
	documentId: string,
	plan: TablePlan,
	result: EditableResult,
): Promise<number> {
	const schema = env().APP_DB_SCHEMA;
	const client = await getPool().connect();
	try {
		await client.query("BEGIN");
		if (plan.isNew && plan.ddl) await client.query(plan.ddl);
		const target = `${q(schema)}.${q(plan.table)}`;
		await client.query(`DELETE FROM ${target} WHERE document_id = $1`, [
			documentId,
		]);

		const cols = ["document_id", "row_no", ...plan.columns.map((c) => c.name)];
		const perRow = cols.length;
		const batch = Math.max(1, Math.floor(PARAM_LIMIT / perRow));
		for (let start = 0; start < result.rows.length; start += batch) {
			const chunk = result.rows.slice(start, start + batch);
			const params: unknown[] = [];
			const tuples = chunk.map((row, i) => {
				params.push(
					documentId,
					start + i + 1,
					...plan.columns.map((c) => row[c.key] ?? null),
				);
				return `(${cols.map((_, j) => `$${i * perRow + j + 1}`).join(", ")})`;
			});
			await client.query(
				`INSERT INTO ${target} (${cols.map(q).join(", ")}) VALUES ${tuples.join(", ")}`,
				params,
			);
		}

		await client.query(
			`UPDATE ${q(schema)}."documents" SET result = $1, status = 'saved', target_table = $2, updated_at = now() WHERE id = $3`,
			[JSON.stringify(result), plan.table, documentId],
		);
		await client.query("COMMIT");
		return result.rows.length;
	} catch (err) {
		await client.query("ROLLBACK").catch(() => {});
		throw err;
	} finally {
		client.release();
	}
}
