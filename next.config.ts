import type { NextConfig } from "next";

const nextConfig: NextConfig = {
	// pdfjs and pg must run as plain Node modules, not bundled
	serverExternalPackages: [
		"pdfjs-dist",
		"pg",
		"tesseract.js",
		"@napi-rs/canvas",
	],
};

export default nextConfig;
