export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		const { env } = await import("./lib/env.ts");
		env(); // fail fast at boot
	}
}
