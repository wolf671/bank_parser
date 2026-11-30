import { z } from "zod";
import { getDocument } from "@/lib/db/repo.ts";
import { planTable, saveResult } from "@/lib/db/save.ts";
import { resultSchemaFor } from "@/lib/extract/resultSchema.ts";
import { SpecSchema } from "@/lib/extract/spec.ts";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const fail = (status: number, error: string, extra: object = {}) =>
	Response.json({ error, ...extra }, { status });

const Body = z.object({
	documentId: z.uuid(),
	result: z.unknown(),
	confirm: z.boolean().default(false),
});

/**
 * Without confirm: returns the DDL preview if a new table is needed (nothing written).
 * With confirm (or when the table already exists): validates again and saves in one transaction.
 */
export async function POST(req: Request) {
	const len = Number(req.headers.get("content-length"));
	if (!len) return fail(411, "Content-Length required");
	if (len > MAX_BODY_BYTES) return fail(413, "Request body too large");
	const text = await req.text();
	if (text.length > MAX_BODY_BYTES) return fail(413, "Request body too large");

	let body: z.infer<typeof Body>;
	try {
		body = Body.parse(JSON.parse(text));
	} catch {
		return fail(400, "Malformed request body");
	}

	try {
		const doc = await getDocument(body.documentId);
		if (!doc) return fail(404, "Document not found");
		// the spec comes from our DB, never from the client
		const spec = SpecSchema.parse(doc.spec);
		const parsed = resultSchemaFor(spec).safeParse(body.result);
		if (!parsed.success) {
			const issues = parsed.error.issues
				.slice(0, 20)
				.map((i) => `${i.path.join(".")}: ${i.message}`);
			return fail(422, "Result does not match the expected types", { issues });
		}
		const plan = await planTable(spec, doc.targetTable);
		if (plan.isNew && !body.confirm)
			return Response.json({
				needsConfirm: true,
				table: plan.table,
				ddl: plan.ddl,
			});
		const saved = await saveResult(doc.id, plan, parsed.data);
		console.info(
			`[save] id=${doc.id} table=${plan.table} new=${plan.isNew} rows=${saved}`,
		);
		return Response.json({ saved, table: plan.table, created: plan.isNew });
	} catch (err) {
		const code = (err as { code?: string })?.code;
		console.warn(
			`[save] failed: ${err instanceof Error ? err.name : "unknown"}${code ? ` code=${code}` : ""}`,
		);
		return fail(500, "Could not save to the database");
	}
}
