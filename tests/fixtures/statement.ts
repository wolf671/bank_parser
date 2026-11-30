import type { Line, Token } from "../../src/lib/pdf/lines.ts";

// Fake statement. All names, numbers and IBAN-like strings are invented.
const CW = 5; // pt per char
const words = (x: number, text: string): Token[] => {
	const out: Token[] = [];
	for (const m of text.matchAll(/\S+/g)) {
		const x0 = x + (m.index ?? 0) * CW;
		out.push({ text: m[0], x0, x1: x0 + m[0].length * CW });
	}
	return out;
};
const counters = new Map<number, number>();
const line = (page: number, y: number, ...cells: [number, string][]): Line => {
	const n = (counters.get(page) ?? 0) + 1;
	counters.set(page, n);
	return {
		id: `P${page}L${n}`,
		page,
		y,
		tokens: cells.flatMap(([x, t]) => words(x, t)),
	};
};

// columns: date 30-85, description 100-300, withdrawals 310-380, deposits 390-460, balance 470-550
const H: [number, string][] = [
	[30, "Date"],
	[100, "Description"],
	[310, "Withdrawals"],
	[390, "Deposits"],
	[470, "Balance"],
];

export const fixtureLines: Line[] = [
	line(1, 800, [40, "ZORVEX MUTUAL BANK"]), // P1L1
	line(1, 785, [40, "Account Holder: Quillon Brastavik"]), // P1L2
	line(1, 770, [40, "Account No: XK47QRZB31765302218840"]), // P1L3
	line(1, 755, [40, "Statement Period: 01 MAR 2024 to 31 MAR 2024"]), // P1L4
	line(1, 740, [40, "Opening Balance: 7,412.36"]), // P1L5
	line(1, 725, [40, "Closing Balance: 8,120.41"]), // P1L6
	line(1, 700, ...H), // P1L7
	line(
		1,
		685,
		[30, "02 MAR 2024"],
		[100, "SALARY KRYNTH LTD"],
		[390, "1,850.00"],
		[470, "9,262.36"],
	), // P1L8
	line(
		1,
		670,
		[30, "05 MAR 2024"],
		[100, "CARD PURCHASE VELMORA"],
		[310, "412.15"],
		[470, "8,850.21"],
	), // P1L9
	line(1, 655, [100, "REF 7731QX ODESSIRA"]), // P1L10 continuation
	line(
		1,
		640,
		[30, "11 MAR 2024"],
		[100, "TRANSFER TO Ilvana Qershek"],
		[310, "(250.00)"],
		[470, "8,600.21"],
	), // P1L11
	line(1, 620, [40, "Page 1 of 2"]), // P1L12
	line(2, 800, ...H), // P2L1
	line(
		2,
		785,
		[30, "19 MAR 2024"],
		[100, "UTILITY GRENWALD POWER"],
		[310, "137.80-"],
		[470, "8,462.41"],
	), // P2L2
	line(
		2,
		770,
		[30, "27 MAR 2024"],
		[100, "REFUND MALTREX"],
		[390, "48.00"],
		[470, "8,510.41"],
	), // P2L3
	line(2, 750, [40, "Page 2 of 2"]), // P2L4
];

/** Every non-label raw value in the fixture, for leak checks. */
export const rawValues = [
	"ZORVEX",
	"MUTUAL",
	"Quillon",
	"Brastavik",
	"XK47QRZB31765302218840",
	"01 MAR 2024",
	"31 MAR 2024",
	"7,412.36",
	"8,120.41",
	"02 MAR 2024",
	"SALARY KRYNTH LTD",
	"1,850.00",
	"9,262.36",
	"05 MAR 2024",
	"CARD PURCHASE VELMORA",
	"412.15",
	"8,850.21",
	"7731QX",
	"ODESSIRA",
	"11 MAR 2024",
	"TRANSFER",
	"Ilvana Qershek",
	"(250.00)",
	"8,600.21",
	"19 MAR 2024",
	"UTILITY GRENWALD POWER",
	"137.80-",
	"8,462.41",
	"27 MAR 2024",
	"REFUND MALTREX",
	"48.00",
	"8,510.41",
];
