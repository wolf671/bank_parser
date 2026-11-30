import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEnv } from "../src/lib/env.ts";

const good = {
	DB_HOST: "h",
	DB_PORT: "5432",
	DB_USER: "u",
	DB_PASSWORD: "SECRETPW",
	DB_NAME: "d",
	DB_SSL: "false",
	DB_MIN_POOL: "2",
	DB_MAX_POOL: "10",
	APP_DB_SCHEMA: "pdf_extract",
	OPENAI_API_KEY: "sk-SECRETKEY",
	AI_LLM_MODEL: "m",
	AI_EMBEDDING_MODEL: "e",
	AI_EMBEDDING_DIMENSIONS: "1536",
	AI_MAX_TOKENS: "4096",
	AI_MAX_RETRIES: "3",
	AI_REQUEST_TIMEOUT_MS: "60000",
	TEMPLATE_MATCH_THRESHOLD: "0.92",
	MAX_UPLOAD_MB: "10",
	MAX_PAGES: "50",
};

test("parses a valid env", () => {
	const e = parseEnv(good);
	assert.equal(e.DB_PORT, 5432);
	assert.equal(e.DB_SSL, false);
});

test("error names the missing var but never leaks values", () => {
	const { OPENAI_API_KEY: _, ...rest } = good;
	assert.throws(
		() => parseEnv({ ...rest, DB_PORT: "SECRETPORT" }),
		(err: Error) =>
			err.message.includes("OPENAI_API_KEY") &&
			err.message.includes("DB_PORT") &&
			!/SECRET/.test(err.message),
	);
});
