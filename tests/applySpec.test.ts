import assert from "node:assert/strict";
import { test } from "node:test";
import {
	applySpec,
	parseDate,
	parseNumber,
} from "../src/lib/extract/applySpec.ts";
import {
	type ExtractionSpec,
	SpecSchema,
	validateSpec,
} from "../src/lib/extract/spec.ts";
import { fixtureLines } from "./fixtures/statement.ts";

const spec: ExtractionSpec = SpecSchema.parse({
	documentType: "bank_statement",
	issuerHint: null,
	headerFields: [
		{
			key: "account_number",
			label: "Account No",
			lineId: "P1L3",
			tokenRange: [2, 2],
			type: "text",
			dateFormat: null,
		},
		{
			key: "period_from",
			label: "Period from",
			lineId: "P1L4",
			tokenRange: [2, 4],
			type: "date",
			dateFormat: "DD MMM YYYY",
		},
		{
			key: "opening_balance",
			label: "Opening",
			lineId: "P1L5",
			tokenRange: [2, 2],
			type: "number",
			dateFormat: null,
		},
		{
			key: "closing_balance",
			label: "Closing",
			lineId: "P1L6",
			tokenRange: [2, 2],
			type: "number",
			dateFormat: null,
		},
	],
	table: {
		headerLineIds: ["P1L7"], // P2L1 is not listed: it must be found by shape
		columns: [
			{
				key: "txn_date",
				label: "Date",
				x0: 25,
				x1: 95,
				type: "date",
				dateFormat: "DD MMM YYYY",
				sign: null,
			},
			{
				key: "description",
				label: "Description",
				x0: 96,
				x1: 305,
				type: "text",
				dateFormat: null,
				sign: null,
			},
			{
				key: "withdrawals",
				label: "Withdrawals",
				x0: 306,
				x1: 385,
				type: "number",
				dateFormat: null,
				sign: "negative",
			},
			{
				key: "deposits",
				label: "Deposits",
				x0: 386,
				x1: 465,
				type: "number",
				dateFormat: null,
				sign: "positive",
			},
			{
				key: "balance",
				label: "Balance",
				x0: 466,
				x1: 560,
				type: "number",
				dateFormat: null,
				sign: null,
			},
		],
		rowAnchorColumn: "txn_date",
		textColumn: "description",
		skipLineIds: ["P1L12"], // P2L4 "Page 2 of 2" must be skipped by shape
		stopAfterLineId: null,
	},
	tableName: "zorvex_statement",
});

test("fixture spec is valid against the lines", () => {
	assert.deepEqual(validateSpec(spec, fixtureLines), []);
});

test("rows, continuation lines, negatives and dates", () => {
	const r = applySpec(spec, fixtureLines);
	assert.deepEqual(r.header, {
		account_number: "XK47QRZB31765302218840",
		period_from: "2024-03-01",
		opening_balance: "7412.36",
		closing_balance: "8120.41",
	});
	const row = (
		txn_date: string,
		description: string,
		w: string | null,
		d: string | null,
		balance: string,
	) => ({
		txn_date,
		description,
		withdrawals: w,
		deposits: d,
		balance,
	});
	assert.deepEqual(r.rows, [
		row("2024-03-02", "SALARY KRYNTH LTD", null, "1850.00", "9262.36"),
		row(
			"2024-03-05",
			"CARD PURCHASE VELMORA REF 7731QX ODESSIRA",
			"-412.15",
			null,
			"8850.21",
		),
		row("2024-03-11", "TRANSFER TO Ilvana Qershek", "-250.00", null, "8600.21"),
		row("2024-03-19", "UTILITY GRENWALD POWER", "-137.80", null, "8462.41"),
		row("2024-03-27", "REFUND MALTREX", null, "48.00", "8510.41"),
	]);
});

test("reconciliation flags the deliberate mismatch, passes when it balances", () => {
	const bad = applySpec(spec, fixtureLines);
	assert.equal(bad.warnings.length, 1);
	assert.match(bad.warnings[0], /8510\.41.*8120\.41.*difference -390\.00/);

	const fixed = fixtureLines.map((l) =>
		l.id === "P1L6"
			? {
					...l,
					tokens: l.tokens.map((t, i) =>
						i === 2 ? { ...t, text: "8,510.41" } : t,
					),
				}
			: l,
	);
	assert.deepEqual(applySpec(spec, fixed).warnings, []);
});

test("parseNumber: separators and negative forms, never floats", () => {
	const cases: [string, string | null][] = [
		["1,234.50", "1234.50"],
		["(250.00)", "-250.00"],
		["137.80-", "-137.80"],
		["99.10 DR", "-99.10"],
		["99.10CR", "99.10"],
		["€1.234,56", "1234.56"],
		["1,00,000.00", "100000.00"],
		["0.10", "0.10"],
		["12,5", "12.5"],
		["abc", null],
		["", null],
	];
	for (const [i, o] of cases) assert.equal(parseNumber(i), o, i);
});

test("parseDate: formats and invalid dates", () => {
	assert.equal(parseDate("02 MAR 2024", "DD MMM YYYY"), "2024-03-02");
	assert.equal(parseDate("31/12/24", "DD/MM/YY"), "2024-12-31");
	assert.equal(parseDate("2024-02-29", "YYYY-MM-DD"), "2024-02-29");
	assert.equal(parseDate("5 September 2023", "D MMMM YYYY"), "2023-09-05");
	assert.equal(parseDate("31/02/2024", "DD/MM/YYYY"), null);
	assert.equal(parseDate("02 XYZ 2024", "DD MMM YYYY"), null);
});

test("validateSpec rejects overlapping bands and unknown ids", () => {
	const broken = structuredClone(spec);
	broken.table.columns[1].x0 = 80;
	broken.headerFields[0].lineId = "P9L1";
	broken.table.rowAnchorColumn = "nope";
	const errors = validateSpec(broken, fixtureLines);
	assert.ok(errors.some((e) => /overlap/.test(e)));
	assert.ok(errors.some((e) => /unknown lineId P9L1/.test(e)));
	assert.ok(errors.some((e) => /rowAnchorColumn/.test(e)));
});

test("a wrong date format falls back to a known one, with one warning per column", () => {
	const s = structuredClone(spec);
	s.table.columns[0].dateFormat = "DD";
	const r = applySpec(s, fixtureLines);
	assert.equal(r.rows[0].txn_date, "2024-03-02");
	assert.equal(
		r.warnings.filter((w) => /did not match; used "DD MMM YYYY"/.test(w))
			.length,
		1,
	);
});

test("resultSchemaFor accepts applySpec output and rejects bad client types", async () => {
	const { resultSchemaFor } = await import(
		"../src/lib/extract/resultSchema.ts"
	);
	const schema = resultSchemaFor(spec);
	const r = applySpec(spec, fixtureLines);
	assert.ok(schema.safeParse(r).success);
	const bad = (mut: (x: typeof r) => void) => {
		const x = structuredClone(r);
		mut(x);
		return schema.safeParse(x).success;
	};
	assert.equal(
		bad((x) => {
			x.rows[0].balance = "12abc";
		}),
		false,
	);
	assert.equal(
		bad((x) => {
			x.rows[0].txn_date = "2024-02-30";
		}),
		false,
	);
	assert.equal(
		bad((x) => {
			(x.rows[0] as Record<string, unknown>).withdrawals = 5;
		}),
		false,
	);
	assert.equal(
		bad((x) => {
			(x.rows[0] as Record<string, unknown>).extra = "x";
		}),
		false,
	);
	assert.equal(
		bad((x) => {
			x.rows[0].withdrawals = null;
		}),
		true,
	);
});

test("year inference for DD MMM dates, including a Dec-Jan statement", async () => {
	const { inferYearContext } = await import("../src/lib/extract/applySpec.ts");
	const ctx = inferYearContext(["1 AUG 2025 TO 31 AUG 2025"]);
	assert.deepEqual(ctx, { year: 2025, month: 8 });
	assert.equal(parseDate("05 AUG", "DD MMM", ctx), "2025-08-05");
	const dj = inferYearContext(["Period: 15 Dec 2024 to 14 Jan 2025"]);
	assert.equal(parseDate("20 DEC", "DD MMM", dj), "2024-12-20");
	assert.equal(parseDate("03 JAN", "DD MMM", dj), "2025-01-03");
	assert.equal(parseDate("05 AUG", "DD MMM"), null); // no context, no guess
});

test("OCR digit confusions are fixed only inside numeric strings", () => {
	assert.equal(parseNumber("1,2O4.5l"), "1204.51");
	assert.equal(parseNumber("l00.00"), "100.00");
	assert.equal(parseNumber("Total"), null);
	assert.equal(parseDate("O5 AUG 2O25", "DD MMM YYYY"), "2025-08-05");
});

test("totals, footer prose and junk anchors never become rows or continuations", () => {
	const extra = [
		// a totals line: amounts but no date -> skipped, not appended to the previous description
		{
			id: "P2L5",
			page: 2,
			y: 760,
			tokens: [
				{ text: "Total", x0: 100, x1: 125 },
				{ text: "1,220.95", x0: 310, x1: 350 },
			],
		},
		// footer prose spread across columns, with text in the date band -> skipped
		{
			id: "P2L6",
			page: 2,
			y: 740,
			tokens: [
				{ text: "Please", x0: 30, x1: 60 },
				{ text: "check", x0: 100, x1: 125 },
				{ text: "this", x0: 320, x1: 340 },
			],
		},
		// a dash in a number column is empty, not an error
		{
			id: "P2L7",
			page: 2,
			y: 720,
			tokens: [
				{ text: "28", x0: 30, x1: 40 },
				{ text: "MAR", x0: 45, x1: 60 },
				{ text: "2024", x0: 65, x1: 85 },
				{ text: "FEE", x0: 100, x1: 115 },
				{ text: "—", x0: 400, x1: 405 },
				{ text: "1.00", x0: 320, x1: 340 },
			],
		},
	];
	const lines = [...fixtureLines.filter((l) => l.id !== "P2L4"), ...extra];
	const r = applySpec(spec, lines);
	assert.equal(r.rows.length, 6);
	assert.equal(r.rows[4].description, "REFUND MALTREX");
	assert.deepEqual(r.rows[5], {
		txn_date: "2024-03-28",
		description: "FEE",
		withdrawals: "-1.00",
		deposits: null,
		balance: null,
	});
	assert.ok(
		r.warnings.some((w) =>
			/^2 line\(s\) inside the table were skipped/.test(w),
		),
		r.warnings.join("\n"),
	);
	assert.ok(
		!r.warnings.some((w) => /could not be read/.test(w)),
		r.warnings.join("\n"),
	);
});

test("problem score: labelled totals are expected skips; unlabelled value lines are flagged for AI review", async () => {
	const { problemScore } = await import("../src/lib/extract/applySpec.ts");
	const tok = (x0: number, text: string) => ({
		text,
		x0,
		x1: x0 + text.length * 5,
	});
	const lines = [
		...fixtureLines.filter((l) => l.id !== "P2L4"),
		{
			id: "P2L5",
			page: 2,
			y: 760,
			tokens: [tok(100, "BALANCE"), tok(140, "C/F"), tok(470, "8,510.41")],
		},
		{
			id: "P2L6",
			page: 2,
			y: 740,
			tokens: [tok(100, "Total"), tok(310, "799.95")],
		},
		// misread date + amount, no label words: maybe a lost transaction
		{
			id: "P2L7",
			page: 2,
			y: 720,
			tokens: [
				tok(30, "2B"),
				tok(45, "MAR"),
				tok(100, "KIOSK"),
				tok(310, "4.20"),
			],
		},
	];
	const diag = {} as Parameters<typeof applySpec>[2] & object;
	applySpec(spec, lines, diag);
	assert.deepEqual(
		diag.suspicious.map((s) => s.lineId),
		["P2L7"],
	);
	assert.equal(problemScore(diag), 1 + 1); // the lost-looking line + the deliberate reconciliation mismatch
});
