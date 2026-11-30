/** Builds a minimal valid PDF with Helvetica text at given positions (one array per page). */
export function makePdf(
	pages: { x: number; y: number; text: string }[][],
): Uint8Array {
	const objs: string[] = [];
	const kids: number[] = [];
	// 1 catalog, 2 pages, 3 font; pages from 4
	for (const items of pages) {
		const content = items
			.map((t) => `BT /F1 6 Tf 1 0 0 1 ${t.x} ${t.y} Tm (${t.text}) Tj ET`)
			.join("\n");
		const pageId = 4 + objs.length;
		kids.push(pageId);
		objs.push(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
			`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
		);
	}
	const all = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`,
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		...objs,
	];
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	all.forEach((body, i) => {
		offsets.push(out.length);
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
	for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(out);
}
