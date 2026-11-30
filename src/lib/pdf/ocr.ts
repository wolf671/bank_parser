import { createRequire } from "node:module";
import path from "node:path";
import type { RawItem } from "./lines.ts";

// Resolve bundled assets from the project root so this works in node:test and inside Next's server.
const require = createRequire(path.join(process.cwd(), "package.json"));
const dirOf = (pkg: string) =>
	path.dirname(require.resolve(`${pkg}/package.json`));
/** pdfjs factory URLs must use "/" and end with one, even on Windows. */
const asFactoryUrl = (dir: string) => `${dir.split(path.sep).join("/")}/`;

export const PDFJS_ASSETS = {
	wasmUrl: asFactoryUrl(path.join(dirOf("pdfjs-dist"), "wasm")),
	standardFontDataUrl: asFactoryUrl(
		path.join(dirOf("pdfjs-dist"), "standard_fonts"),
	),
};

// English LSTM data shipped in node_modules: OCR never downloads anything.
const LANG_PATH = path.join(dirOf("@tesseract.js-data/eng"), "4.0.0_best_int");
const SCALE = 3; // ~216 dpi; good accuracy for statement-sized text

type PdfPage = {
	getViewport(p: { scale: number }): { width: number; height: number };
	render(p: { canvas: unknown; canvasContext: unknown; viewport: unknown }): {
		promise: Promise<void>;
	};
};
type PdfDocLike = {
	getPage(n: number): Promise<PdfPage>;
	canvasFactory: object;
};
type CanvasFactory = {
	create(
		w: number,
		h: number,
	): { canvas: { toBuffer(type: "image/png"): Buffer }; context: unknown };
};

/**
 * Renders the given pages and OCRs them locally with tesseract.js. Returns words as RawItems in
 * PDF points (y grows upward), so they go through the same grouping, masking and spec pipeline.
 * ponytail: one worker per request, pages done sequentially; a worker pool if throughput matters.
 */
export async function ocrPages(
	doc: PdfDocLike,
	pages: number[],
	onPage?: (done: number, total: number) => void,
): Promise<{ items: RawItem[]; meanConfidence: number }> {
	const { createWorker } = await import("tesseract.js");
	const worker = await createWorker("eng", 1, {
		langPath: LANG_PATH,
		cacheMethod: "none",
		gzip: true,
	});
	const items: RawItem[] = [];
	let confSum = 0;
	let confCount = 0;
	try {
		for (const [i, p] of pages.entries()) {
			onPage?.(i + 1, pages.length);
			const page = await doc.getPage(p);
			const vp = page.getViewport({ scale: SCALE });
			const heightPt = page.getViewport({ scale: 1 }).height;
			const { canvas, context } = (doc.canvasFactory as CanvasFactory).create(
				Math.ceil(vp.width),
				Math.ceil(vp.height),
			);
			await page.render({ canvas, canvasContext: context, viewport: vp })
				.promise;
			const { data } = await worker.recognize(
				canvas.toBuffer("image/png"),
				{},
				{ blocks: true },
			);
			for (const block of data.blocks ?? [])
				for (const para of block.paragraphs)
					for (const line of para.lines) {
						// every word of an OCR line shares the line's vertical centre, so it stays one line
						const y = heightPt - (line.bbox.y0 + line.bbox.y1) / 2 / SCALE;
						for (const w of line.words) {
							if (!w.text.trim()) continue;
							items.push({
								page: p,
								str: w.text,
								x: w.bbox.x0 / SCALE,
								y,
								width: (w.bbox.x1 - w.bbox.x0) / SCALE,
								ocr: true,
							});
							confSum += w.confidence;
							confCount++;
						}
					}
		}
	} finally {
		await worker.terminate();
	}
	return { items, meanConfidence: confCount ? confSum / confCount : 0 };
}
