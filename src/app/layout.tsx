import type { ReactNode } from "react";

export const metadata = { title: "PDF statement extractor" };

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body>{children}</body>
		</html>
	);
}
