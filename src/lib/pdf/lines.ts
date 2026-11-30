export type Token = { text: string; x0: number; x1: number };
export type Line = { id: string; page: number; y: number; tokens: Token[] };
export type PdfDoc = {
	pageCount: number;
	pageWidth: number;
	lines: Line[];
	/** set when some pages had no text layer and were read with local OCR */
	ocr: { pages: number[]; meanConfidence: number } | null;
};
export type RawItem = {
	page: number;
	str: string;
	x: number;
	y: number;
	width: number;
	/** from OCR: positions are less exact, so lines group with a wider tolerance */
	ocr?: boolean;
};

/** User-facing error: message is safe to return to the client. */
export class PdfError extends Error {}

const Y_TOLERANCE = 2;
const OCR_Y_TOLERANCE = 3;

export function isPdfMagic(bytes: Uint8Array): boolean {
	return (
		bytes.length >= 5 &&
		String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-"
	);
}

/** Split each item into words, then group by page and y (±2pt, ±3pt for OCR), sorted by x. */
export function groupLines(items: RawItem[]): Line[] {
	const words: (Token & { page: number; y: number; tol: number })[] = [];
	for (const it of items) {
		if (!it.str.trim()) continue;
		const cw = it.width / it.str.length;
		for (const m of it.str.matchAll(/\S+/g)) {
			const x0 = it.x + (m.index ?? 0) * cw;
			words.push({
				page: it.page,
				y: it.y,
				tol: it.ocr ? OCR_Y_TOLERANCE : Y_TOLERANCE,
				text: m[0],
				x0: round(x0),
				x1: round(x0 + m[0].length * cw),
			});
		}
	}
	// top of page first (pdf y grows upward)
	words.sort((a, b) => a.page - b.page || b.y - a.y || a.x0 - b.x0);

	const lines: Line[] = [];
	let cur: Line | undefined;
	let n = 0;
	for (const w of words) {
		if (!cur || cur.page !== w.page || Math.abs(cur.y - w.y) > w.tol) {
			if (!cur || cur.page !== w.page) n = 0;
			cur = {
				id: `P${w.page}L${++n}`,
				page: w.page,
				y: round(w.y),
				tokens: [],
			};
			lines.push(cur);
		}
		cur.tokens.push({ text: w.text, x0: w.x0, x1: w.x1 });
	}
	for (const l of lines) l.tokens.sort((a, b) => a.x0 - b.x0);
	return lines;
}

const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Parses an untrusted PDF in memory. Pages without a text layer are rendered and OCR'd locally.
 * Throws PdfError with a client-safe message.
 */
export async function readPdf(
	bytes: Uint8Array,
	maxPages: number,
	onProgress?: (detail: string) => void,
): Promise<PdfDoc> {
	if (!isPdfMagic(bytes)) throw new PdfError("Not a PDF file");
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const { ocrPages, PDFJS_ASSETS } = await import("./ocr.ts");
	// copy: pdfjs detaches the buffer it is given
	const task = pdfjs.getDocument({
		data: bytes.slice(),
		// local wasm image decoders (JBIG2/JPX, common in scans) and fonts; nothing is fetched remotely
		...PDFJS_ASSETS,
		disableFontFace: true,
		verbosity: 0,
	});
	let doc: Awaited<typeof task.promise>;
	try {
		doc = await task.promise;
	} catch (e) {
		await task.destroy();
		if ((e as Error)?.name === "PasswordException")
			throw new PdfError("Encrypted PDFs are not supported");
		throw new PdfError("Could not parse PDF");
	}
	try {
		if (doc.numPages > maxPages)
			throw new PdfError(
				`PDF has ${doc.numPages} pages; the limit is ${maxPages}`,
			);
		const items: RawItem[] = [];
		const noText: number[] = [];
		let pageWidth = 0;
		for (let p = 1; p <= doc.numPages; p++) {
			const page = await doc.getPage(p);
			if (p === 1) pageWidth = round(page.getViewport({ scale: 1 }).width);
			const tc = await page.getTextContent();
			let hasText = false;
			for (const it of tc.items) {
				if (!("str" in it)) continue;
				if (it.str.trim()) hasText = true;
				items.push({
					page: p,
					str: it.str,
					x: it.transform[4],
					y: it.transform[5],
					width: it.width,
				});
			}
			if (!hasText) noText.push(p);
		}
		let ocr: PdfDoc["ocr"] = null;
		if (noText.length) {
			const r = await ocrPages(doc as never, noText, (i, n) =>
				onProgress?.(`OCR page ${i} of ${n}`),
			);
			items.push(...r.items);
			ocr = { pages: noText, meanConfidence: Math.round(r.meanConfidence) };
		}
		const lines = groupLines(items);
		if (lines.length === 0)
			throw new PdfError("No readable text found in this PDF, even with OCR");
		return { pageCount: doc.numPages, pageWidth, lines, ocr };
	} finally {
		await task.destroy();
	}
}
