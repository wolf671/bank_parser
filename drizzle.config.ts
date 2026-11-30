import { defineConfig } from "drizzle-kit";
import { parseEnv } from "./src/lib/env.ts";

process.loadEnvFile(".env.local");
const e = parseEnv(process.env);

export default defineConfig({
	dialect: "postgresql",
	schema: "./src/lib/db/schema.ts",
	out: "./drizzle",
	// only ever introspect / diff our own schema on the shared DB
	schemaFilter: [e.APP_DB_SCHEMA],
	// keep drizzle's bookkeeping table in our schema too (default would create a "drizzle" schema)
	migrations: { schema: e.APP_DB_SCHEMA, table: "__drizzle_migrations" },
	dbCredentials: {
		host: e.DB_HOST,
		port: e.DB_PORT,
		user: e.DB_USER,
		password: e.DB_PASSWORD,
		database: e.DB_NAME,
		ssl: e.DB_SSL,
	},
});
