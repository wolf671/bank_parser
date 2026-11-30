import assert from "node:assert/strict";
import { test } from "node:test";
import { groupLines, PdfError, readPdf } from "../src/lib/pdf/lines.ts";
import { makeImagePdf } from "./fixtures/makeImagePdf.ts";
import { makePdf } from "./fixtures/makePdf.ts";

test("groupLines: same y within 2pt is one line, sorted by x, words split", () => {
	const lines = groupLines([
		{ page: 1, str: "Balance", x: 300, y: 700, width: 35 },
		{ page: 1, str: "02 MAR", x: 40, y: 701.5, width: 30 },
		{ page: 1, str: "next", x: 40, y: 690, width: 20 },
		{ page: 2, str: "p2", x: 40, y: 800, width: 10 },
	]);
	assert.deepEqual(
		lines.map((l) => [l.id, l.tokens.map((t) => t.text).join(" ")]),
		[
			["P1L1", "02 MAR Balance"],
			["P1L2", "next"],
			["P2L1", "p2"],
		],
	);
	assert.deepEqual(lines[0].tokens[1], { text: "MAR", x0: 55, x1: 70 });
});

test("readPdf: real PDF bytes -> lines with coordinates", async () => {
	const bytes = makePdf([
		[
			{ x: 40, y: 800, text: "Date" },
			{ x: 300, y: 800, text: "Balance" },
			{ x: 40, y: 780, text: "02 MAR 2024" },
		],
		[{ x: 40, y: 800, text: "Page 2" }],
	]);
	const doc = await readPdf(bytes, 50);
	assert.equal(doc.pageCount, 2);
	assert.equal(doc.pageWidth, 595);
	assert.deepEqual(
		doc.lines.map((l) => [l.id, l.tokens.map((t) => t.text).join(" ")]),
		[
			["P1L1", "Date Balance"],
			["P1L2", "02 MAR 2024"],
			["P2L1", "Page 2"],
		],
	);
	assert.equal(doc.lines[0].tokens[1].x0, 300);
});

test("readPdf rejects: not a PDF, too many pages, no text layer", async () => {
	await assert.rejects(
		readPdf(new TextEncoder().encode("hello"), 50),
		/Not a PDF/,
	);
	await assert.rejects(readPdf(makePdf([[], []]), 1), /limit is 1/);
	await assert.rejects(
		readPdf(makePdf([[]]), 50),
		(e) => e instanceof PdfError && /No readable text found/.test(e.message),
	);
});

test("readPdf OCRs an image-only page locally: words, x positions, one line per row", async () => {
	const bytes = makeImagePdf([
		{ x: 40, yFromTop: 100, text: "Opening Balance" },
		{ x: 300, yFromTop: 100, text: "1,234.50" },
		{ x: 40, yFromTop: 130, text: "Date" },
		{ x: 300, yFromTop: 130, text: "Withdrawal" },
	]);
	const progress: string[] = [];
	const doc = await readPdf(bytes, 50, (d) => progress.push(d));
	assert.deepEqual(doc.ocr?.pages, [1]);
	assert.deepEqual(progress, ["OCR page 1 of 1"]);
	const text = doc.lines.map((l) => l.tokens.map((t) => t.text).join(" "));
	assert.deepEqual(text, ["Opening Balance 1,234.50", "Date Withdrawal"]);
	const amount = doc.lines[0].tokens.find((t) => t.text === "1,234.50");
	assert.ok(amount && Math.abs(amount.x0 - 300) < 3, `x0 ${amount?.x0}`);
	assert.ok(Math.abs(doc.lines[0].y - (842 - 96)) < 6, `y ${doc.lines[0].y}`);
});
