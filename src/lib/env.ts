import { z } from "zod";

const int = z.coerce.number().int().positive();
const str = z.string().min(1);

export const envSchema = z.object({
	DB_HOST: str,
	DB_PORT: int,
	DB_USER: str,
	DB_PASSWORD: str,
	DB_NAME: str,
	DB_SSL: z.enum(["true", "false"]).transform((v) => v === "true"),
	DB_MIN_POOL: z.coerce.number().int().min(0),
	DB_MAX_POOL: int,
	APP_DB_SCHEMA: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/),
	OPENAI_API_KEY: str,
	AI_LLM_MODEL: str,
	AI_EMBEDDING_MODEL: str,
	AI_EMBEDDING_DIMENSIONS: int,
	AI_MAX_TOKENS: int,
	AI_MAX_RETRIES: z.coerce.number().int().min(0),
	AI_REQUEST_TIMEOUT_MS: int,
	TEMPLATE_MATCH_THRESHOLD: z.coerce.number().min(0).max(1),
	MAX_UPLOAD_MB: int,
	MAX_PAGES: int,
});

export type Env = z.infer<typeof envSchema>;

/** Throws with the names of bad vars only. Values never appear in the message. */
export function parseEnv(source: Record<string, string | undefined>): Env {
	const r = envSchema.safeParse(source);
	if (r.success) return r.data;
	const names = [...new Set(r.error.issues.map((i) => String(i.path[0])))];
	throw new Error(`Invalid or missing env vars: ${names.join(", ")}`);
}

let cached: Env | undefined;
export function env(): Env {
	cached ??= parseEnv(process.env);
	return cached;
}
