import { cosineDistance, desc, eq, sql } from "drizzle-orm";
import { db } from "./client.ts";
import { documents, templates } from "./schema.ts";

export type DocumentRow = typeof documents.$inferSelect;

/** What the UI receives for a document, whether fresh, cached or reopened. */
export function docView(
	row: DocumentRow,
	source: "llm" | "template" | "cached",
	templateScore: number | null = null,
) {
	return {
		documentId: row.id,
		fileName: row.fileName,
		sha256: row.sha256,
		pageCount: row.pageCount,
		status: row.status,
		targetTable: row.targetTable,
		source,
		templateScore,
		spec: row.spec,
		result: row.result,
		sentPayload: row.sentPayload,
	};
}

export async function findDocumentBySha(
	sha256: string,
): Promise<DocumentRow | undefined> {
	const [row] = await db()
		.select()
		.from(documents)
		.where(eq(documents.sha256, sha256))
		.limit(1);
	return row;
}

export async function getDocument(
	id: string,
): Promise<DocumentRow | undefined> {
	const [row] = await db()
		.select()
		.from(documents)
		.where(eq(documents.id, id))
		.limit(1);
	return row;
}

export async function listDocuments(limit = 50) {
	return db()
		.select({
			id: documents.id,
			fileName: documents.fileName,
			status: documents.status,
			targetTable: documents.targetTable,
			pageCount: documents.pageCount,
			createdAt: documents.createdAt,
			updatedAt: documents.updatedAt,
		})
		.from(documents)
		.orderBy(desc(documents.updatedAt))
		.limit(limit);
}

/** Inserts the document; on a concurrent duplicate upload returns the existing row. */
export async function insertDocument(
	values: typeof documents.$inferInsert,
): Promise<DocumentRow> {
	const [row] = await db()
		.insert(documents)
		.values(values)
		.onConflictDoNothing({ target: documents.sha256 })
		.returning();
	return row ?? ((await findDocumentBySha(values.sha256)) as DocumentRow);
}

export async function bestTemplate(embedding: number[]) {
	const distance = cosineDistance(templates.skeletonEmbedding, embedding);
	const [row] = await db()
		.select({ id: templates.id, spec: templates.spec, distance })
		.from(templates)
		.orderBy(distance)
		.limit(1);
	return row
		? { id: row.id, spec: row.spec, score: 1 - Number(row.distance) }
		: undefined;
}

export async function insertTemplate(
	embedding: number[],
	spec: unknown,
	tableName: string,
): Promise<string> {
	const [row] = await db()
		.insert(templates)
		.values({ skeletonEmbedding: embedding, spec, tableName })
		.returning({ id: templates.id });
	return row.id;
}

export async function bumpTemplate(id: string): Promise<void> {
	await db()
		.update(templates)
		.set({ useCount: sql`${templates.useCount} + 1` })
		.where(eq(templates.id, id));
}

/** Deletes one document. Its saved stmt_ rows go too (FK ON DELETE CASCADE). Templates are kept. */
export async function deleteDocument(id: string): Promise<boolean> {
	const r = await db()
		.delete(documents)
		.where(eq(documents.id, id))
		.returning({ id: documents.id });
	return r.length > 0;
}

/** Replaces a template's layout after the AI produced a better one for the same kind of statement. */
export async function updateTemplateSpec(
	id: string,
	spec: unknown,
	tableName: string,
): Promise<void> {
	await db()
		.update(templates)
		.set({ spec, tableName, useCount: sql`${templates.useCount} + 1` })
		.where(eq(templates.id, id));
}
