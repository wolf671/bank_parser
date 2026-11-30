import assert from "node:assert/strict";
import { test } from "node:test";
import { LABEL_ALLOWLIST } from "../src/lib/privacy/allowlist.ts";
import { maskLines, maskToken } from "../src/lib/privacy/mask.ts";
import { fixtureLines } from "./fixtures/statement.ts";

test("examples from the spec", () => {
	assert.equal(["15", "JAN", "2025"].map(maskToken).join(" "), "99 AAA 9999");
	assert.equal(maskToken("1,234.50-"), "9,999.99-");
	assert.equal(maskToken("Balance:"), "Balance:");
	assert.equal(maskToken("€1.234,00"), "€9.999,99");
	assert.equal(maskToken("MAR"), "AAA"); // months are data
});

test("non-latin scripts and marks are masked too", () => {
	assert.equal(maskToken("Ünïcødé"), "Aaaaaaa");
	assert.match(maskToken("राम٣"), /^a+9$/);
	assert.equal(maskToken("Date2"), "Aaaa9"); // label glued to a digit is not a label
});

test("fixture: no digit 0-8, alphabetic tokens are labels or only A/a", () => {
	for (const l of maskLines(fixtureLines)) {
		for (const t of l.tokens) {
			assert.doesNotMatch(t.text, /[0-8]/, `${l.id} ${t.text}`);
			const letters = t.text.replace(/[^\p{L}]/gu, "");
			if (!letters) continue;
			assert.ok(
				LABEL_ALLOWLIST.has(letters.toLowerCase()) || /^[Aa]+$/.test(letters),
				`${l.id} ${t.text}`,
			);
		}
	}
});

test("x positions are preserved", () => {
	const pos = (ls: { tokens: { x0: number; x1: number }[] }[]) =>
		ls.flatMap((l) => l.tokens.map((t) => [t.x0, t.x1]));
	assert.deepEqual(pos(maskLines(fixtureLines)), pos(fixtureLines));
});
