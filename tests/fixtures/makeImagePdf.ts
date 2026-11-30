import { deflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";

/** Draws text onto a bitmap and wraps it in a one-page PDF with NO text layer (like a scan). */
export function makeImagePdf(
	texts: { x: number; yFromTop: number; text: string }[],
): Uint8Array {
	const W = 595;
	const H = 842;
	const S = 3; // px per pt
	const canvas = createCanvas(W * S, H * S);
	const ctx = canvas.getContext("2d");
	ctx.fillStyle = "#fff";
	ctx.fillRect(0, 0, W * S, H * S);
	ctx.fillStyle = "#000";
	ctx.font = `${12 * S}px sans-serif`;
	ctx.textBaseline = "alphabetic";
	for (const t of texts) ctx.fillText(t.text, t.x * S, t.yFromTop * S);
	const rgba = ctx.getImageData(0, 0, W * S, H * S).data;
	const gray = Buffer.alloc(W * S * H * S);
	for (let i = 0; i < gray.length; i++) gray[i] = rgba[i * 4];
	const img = deflateSync(gray);

	const content = `q ${W} 0 0 ${H} 0 0 cm /Im1 Do Q`;
	const objs = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
		null, // image stream (binary)
		`<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
	];
	const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
	const offsets: number[] = [];
	let len = parts[0].length;
	objs.forEach((body, i) => {
		offsets.push(len);
		const chunk =
			body === null
				? Buffer.concat([
						Buffer.from(
							`${i + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${W * S} /Height ${H * S} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`,
						),
						img,
						Buffer.from("\nendstream\nendobj\n"),
					])
				: Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`);
		parts.push(chunk);
		len += chunk.length;
	});
	let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
	xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
	parts.push(Buffer.from(xref));
	return new Uint8Array(Buffer.concat(parts));
}
