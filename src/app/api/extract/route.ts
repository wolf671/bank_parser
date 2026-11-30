import { createHash } from "node:crypto";
import { AiError, askForSpec, embedSkeleton } from "@/lib/ai/openai.ts";
import {
	bestTemplate,
	bumpTemplate,
	docView,
	findDocumentBySha,
	insertDocument,
	insertTemplate,
	updateTemplateSpec,
} from "@/lib/db/repo.ts";
import { env } from "@/lib/env.ts";
import {
	applySpec,
	type Diagnostics,
	type ExtractResult,
	problemScore,
} from "@/lib/extract/applySpec.ts";
import {
	adaptTemplate,
	type ExtractionSpec,
	SpecSchema,
	validateSpec,
} from "@/lib/extract/spec.ts";
import { PdfError, readPdf } from "@/lib/pdf/lines.ts";
import { buildLlmPayload } from "@/lib/privacy/buildLlmPayload.ts";

export const runtime = "nodejs";

// masked correction rounds after the first AI answer; each costs one AI call
const REVIEW_ROUNDS = 2;

// ponytail: in-memory per-IP limiter, resets on restart and is per-process. Fine for a localhost tool.
const LIMIT = 20;
const WINDOW_MS = 60 * 60 * 1000;
const hits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
	const now = Date.now();
	const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
	recent.push(now);
	hits.set(ip, recent);
	return recent.length > LIMIT;
}

const fail = (status: number, error: string) =>
	Response.json({ error }, { status });

export async function POST(req: Request) {
	const e = env();
	const ip =
		req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
	if (rateLimited(ip))
		return fail(429, `Too many uploads: limit is ${LIMIT} per hour`);
	if (!req.headers.get("content-type")?.startsWith("multipart/form-data"))
		return fail(415, "Expected multipart/form-data");
	const maxBytes = e.MAX_UPLOAD_MB * 1024 * 1024;
	const len = Number(req.headers.get("content-length"));
	if (!len) return fail(411, "Content-Length required");
	if (len > maxBytes + 64 * 1024)
		return fail(413, `File too large: limit is ${e.MAX_UPLOAD_MB} MB`);

	let file: File;
	try {
		const f = (await req.formData()).get("file");
		if (!(f instanceof File)) return fail(400, "No file field in upload");
		file = f;
	} catch {
		return fail(400, "Malformed upload");
	}
	if (file.type !== "application/pdf")
		return fail(415, "Only application/pdf is accepted");
	if (file.size > maxBytes)
		return fail(413, `File too large: limit is ${e.MAX_UPLOAD_MB} MB`);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const fileName = file.name.slice(0, 255);

	// Progress is streamed as NDJSON events; the last event is "result" or "error".
	const stream = new ReadableStream({
		async start(controller) {
			const send = (o: object) =>
				controller.enqueue(new TextEncoder().encode(`${JSON.stringify(o)}\n`));
			const step = (name: string, detail?: string) =>
				send({ type: "step", step: name, detail });
			const t0 = Date.now();
			const sha256 = createHash("sha256").update(bytes).digest("hex");
			const tag = sha256.slice(0, 12);
			try {
				step("Validating");
				const existing = await findDocumentBySha(sha256);
				if (existing) {
					console.info(`[extract] doc=${tag} cached id=${existing.id}`);
					send({ type: "result", data: docView(existing, "cached") });
					return;
				}

				step("Reading");
				const doc = await readPdf(bytes, e.MAX_PAGES, (detail) =>
					step("Reading", detail),
				);
				step("Masking");
				const payload = buildLlmPayload(doc);

				step("Matching template");
				let tokens = 0;
				let embedding: number[] | null = null;
				let templateId: string | null = null;
				let templateScore: number | null = null;
				// the best attempt so far; lower problem score wins
				let best: {
					spec: ExtractionSpec;
					result: ExtractResult;
					diag: Diagnostics;
					score: number;
				} | null = null;
				const attempt = (spec: ExtractionSpec) => {
					const diag = {} as Diagnostics;
					const result = applySpec(spec, doc.lines, diag);
					return { spec, result, diag, score: problemScore(diag) };
				};
				let fromTemplate = false;
				let matchedTemplateId: string | null = null;
				try {
					const emb = await embedSkeleton(payload);
					embedding = emb.embedding;
					tokens += emb.tokens;
					const tpl = await bestTemplate(embedding);
					templateScore = tpl?.score ?? null;
					if (tpl && tpl.score >= e.TEMPLATE_MATCH_THRESHOLD) {
						const parsed = SpecSchema.safeParse(tpl.spec);
						const candidate = parsed.success
							? adaptTemplate(parsed.data, doc.lines)
							: null;
						if (candidate && validateSpec(candidate, doc.lines).length === 0) {
							const a = attempt(candidate);
							matchedTemplateId = tpl.id;
							if (a.result.rows.length > 0) {
								best = a;
								templateId = tpl.id;
								fromTemplate = true;
							}
						}
					}
				} catch (err) {
					// template matching is an optimisation; fall through to the LLM
					console.warn(
						`[extract] doc=${tag} template match skipped: ${err instanceof Error ? err.name : "unknown"}`,
					);
				}

				// A template is trusted only if it applies cleanly; otherwise the AI describes the layout afresh.
				let askedAi = false;
				if (!best || best.score > 0) {
					step("Asking AI");
					askedAi = true;
					try {
						const ai = await askForSpec(payload, doc.lines);
						tokens += ai.tokens;
						const a = attempt(ai.spec);
						if (!best || a.score <= best.score) {
							best = a;
							fromTemplate = false;
							templateId = null;
						}
					} catch (err) {
						if (!best) throw err; // nothing to fall back to
					}
				}
				if (!best) throw new AiError("Could not determine the layout");

				// Review: tell the AI what went wrong (masked), let it correct its spec, keep the better result.
				const reviews: string[] = [];
				for (
					let round = 1;
					round <= REVIEW_ROUNDS && best.score > 0 && askedAi;
					round++
				) {
					step(
						"AI review",
						`round ${round} of ${REVIEW_ROUNDS}: ${best.score} problem(s)`,
					);
					const rp = buildLlmPayload(doc, {
						previousSpec: best.spec,
						diagnostics: best.diag,
					});
					reviews.push(rp.messages[rp.messages.length - 1].content);
					try {
						const ai = await askForSpec(rp, doc.lines);
						tokens += ai.tokens;
						const a = attempt(ai.spec);
						if (a.score < best.score && a.result.rows.length > 0) {
							best = a;
							fromTemplate = false;
							templateId = null;
						} else break; // no improvement: stop spending tokens
					} catch (err) {
						console.warn(
							`[extract] doc=${tag} review round ${round} failed: ${err instanceof Error ? err.name : "unknown"}`,
						);
						break;
					}
				}

				step("Extracting");
				const { spec, result } = best;
				if (fromTemplate && templateId) await bumpTemplate(templateId);
				else if (matchedTemplateId && result.rows.length > 0) {
					// the stored layout for this kind of statement was worse: replace it with the corrected one
					await updateTemplateSpec(matchedTemplateId, spec, spec.tableName);
					templateId = matchedTemplateId;
				} else if (embedding && result.rows.length > 0)
					templateId = await insertTemplate(embedding, spec, spec.tableName);
				if (reviews.length)
					result.warnings.unshift(
						best.score === 0
							? `The AI reviewed and corrected its layout (${reviews.length} round(s)); no problems remain.`
							: `The AI reviewed its layout (${reviews.length} round(s)); ${best.score} problem(s) remain for you to check.`,
					);
				const source: "llm" | "template" = fromTemplate ? "template" : "llm";

				if (doc.ocr)
					result.warnings.unshift(
						`Page(s) ${doc.ocr.pages.join(", ")} had no text layer and were read with local OCR (mean confidence ${doc.ocr.meanConfidence}%). Check amounts and dates against the PDF.`,
					);

				const row = await insertDocument({
					fileName,
					sha256,
					pageCount: doc.pageCount,
					documentType: spec.documentType,
					templateId,
					spec,
					result,
					// exactly what left the server: the embedding input always, the chat messages if the AI was asked
					sentPayload: {
						embeddingInput: payload.embeddingInput,
						messages: askedAi ? payload.messages : null,
						reviews,
					},
				});
				console.info(
					`[extract] doc=${tag} id=${row.id} source=${source} ocrPages=${doc.ocr?.pages.length ?? 0} tplScore=${templateScore?.toFixed(3) ?? "none"} reviews=${reviews.length} problems=${best.score} pages=${doc.pageCount} lines=${doc.lines.length} rows=${result.rows.length} tokens=${tokens} ms=${Date.now() - t0}`,
				);
				send({ type: "result", data: docView(row, source, templateScore) });
			} catch (err) {
				const userFacing = err instanceof PdfError || err instanceof AiError;
				const code = (err as { code?: string })?.code;
				console.warn(
					`[extract] doc=${tag} failed: ${err instanceof Error ? err.name : "unknown"}${code ? ` code=${code}` : ""} ms=${Date.now() - t0}`,
				);
				send({
					type: "error",
					error: userFacing
						? (err as Error).message
						: "Internal error while extracting",
				});
			} finally {
				controller.close();
			}
		},
	});
	return new Response(stream, {
		headers: {
			"content-type": "application/x-ndjson",
			"cache-control": "no-store",
		},
	});
}
