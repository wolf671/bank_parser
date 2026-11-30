import assert from "node:assert/strict";
import { test } from "node:test";
import type { Line } from "../src/lib/pdf/lines.ts";
import {
	buildLlmPayload,
	LINE_CAP,
	sampleLines,
} from "../src/lib/privacy/buildLlmPayload.ts";
import { fixtureLines, rawValues } from "./fixtures/statement.ts";

test("no substring of length >= 4 from any raw value survives the payload", () => {
	// case-sensitive: masking maps letters to A/a, so only label text can match
	const payload = JSON.stringify(
		buildLlmPayload({ pageWidth: 595, lines: fixtureLines }),
	);
	const leaks: string[] = [];
	for (const v of rawValues) {
		for (let i = 0; i + 4 <= v.length; i++) {
			const sub = v.slice(i, i + 4);
			if (payload.includes(sub)) leaks.push(`${v} -> "${sub}"`);
		}
	}
	assert.deepEqual(leaks, []);
});

test("payload keeps layout: line ids, x ranges and labels", () => {
	const { messages, embeddingInput } = buildLlmPayload({
		pageWidth: 595,
		lines: fixtureLines,
	});
	const user = messages[1].content;
	assert.match(user, /P1L8 y=685: \[t0-2 x30-85] 99 AAA 9999/);
	assert.match(user, /Withdrawals/);
	assert.match(embeddingInput, /Opening Balance: 9,999\.99/);
});

test("sampling: page 1 in full, head and tail of others, capped", () => {
	const big: Line[] = [];
	for (let p = 1; p <= 30; p++)
		for (let n = 1; n <= 50; n++)
			big.push({ id: `P${p}L${n}`, page: p, y: 0, tokens: [] });
	const s = sampleLines(big);
	assert.ok(s.length <= LINE_CAP && s.length > LINE_CAP - 30);
	assert.equal(s.filter((l) => l.page === 1).length, 50);
	assert.ok(
		s.some((l) => l.id === "P30L1") && s.some((l) => l.id === "P30L50"),
	);
});

test("review round: diagnostics with real values are masked before they are sent", () => {
	const previousSpec = {
		documentType: "bank_statement",
		tableName: "t",
	} as never;
	const payload = buildLlmPayload(
		{ pageWidth: 595, lines: fixtureLines },
		{
			previousSpec,
			diagnostics: {
				unparsed: [
					{
						lineId: "P1L9",
						column: "withdrawals",
						type: "number",
						text: "412.15 VELMORA",
					},
					{
						lineId: "P1L2",
						column: "date",
						type: "date",
						text: "Quillon Brastavik",
					},
				],
				suspicious: [{ lineId: "P1L3" }], // the account-number line
				rowCount: 5,
				reconcile:
					"Reconciliation: opening + credits − debits = 8510.41, but closing is 8120.41 (difference -390.00)",
			},
		},
	);
	assert.equal(payload.messages.length, 4);
	assert.equal(payload.messages[2].role, "assistant");
	const review = payload.messages[3].content;
	assert.match(
		review,
		/line P1L9, column withdrawals: cell '999\.99 AAAAAAA' is not a valid number/,
	);
	assert.match(review, /P1L3 y=770: .*AA99AAAA99999999999999/);
	const sent = JSON.stringify(payload);
	const leaks: string[] = [];
	for (const v of [...rawValues, "8510.41", "390.00"])
		for (let i = 0; i + 4 <= v.length; i++)
			if (sent.includes(v.slice(i, i + 4)))
				leaks.push(`${v} -> ${v.slice(i, i + 4)}`);
	assert.deepEqual(leaks, []);
});
