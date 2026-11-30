import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../env.ts";
import * as schema from "./schema.ts";

let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
	const e = env();
	pool ??= new pg.Pool({
		host: e.DB_HOST,
		port: e.DB_PORT,
		user: e.DB_USER,
		password: e.DB_PASSWORD,
		database: e.DB_NAME,
		ssl: e.DB_SSL,
		min: e.DB_MIN_POOL,
		max: e.DB_MAX_POOL,
	});
	return pool;
}

export const db = () => drizzle(getPool(), { schema });
