import { z } from "zod";
import {
	deleteDocument,
	docView,
	getDocument,
	listDocuments,
} from "@/lib/db/repo.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/documents -> recent list; GET /api/documents?id=<uuid> -> one document to reopen. */
export async function GET(req: Request) {
	try {
		const id = new URL(req.url).searchParams.get("id");
		if (id === null) return Response.json({ documents: await listDocuments() });
		if (!z.uuid().safeParse(id).success)
			return Response.json({ error: "Invalid id" }, { status: 400 });
		const doc = await getDocument(id);
		if (!doc)
			return Response.json({ error: "Document not found" }, { status: 404 });
		return Response.json(docView(doc, "cached"));
	} catch (err) {
		console.warn(
			`[documents] failed: ${err instanceof Error ? err.name : "unknown"}`,
		);
		return Response.json(
			{ error: "Could not load documents" },
			{ status: 500 },
		);
	}
}

/** DELETE /api/documents?id=<uuid> -> removes the document and its saved rows. */
export async function DELETE(req: Request) {
	const id = new URL(req.url).searchParams.get("id");
	if (!z.uuid().safeParse(id).success)
		return Response.json({ error: "Invalid id" }, { status: 400 });
	try {
		const ok = await deleteDocument(id as string);
		if (!ok)
			return Response.json({ error: "Document not found" }, { status: 404 });
		console.info(`[documents] deleted id=${id}`);
		return Response.json({ deleted: true });
	} catch (err) {
		console.warn(
			`[documents] delete failed: ${err instanceof Error ? err.name : "unknown"}`,
		);
		return Response.json(
			{ error: "Could not delete the document" },
			{ status: 500 },
		);
	}
}
