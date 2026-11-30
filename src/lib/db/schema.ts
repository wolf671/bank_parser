import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	jsonb,
	pgSchema,
	text,
	timestamp,
	uuid,
	vector,
} from "drizzle-orm/pg-core";
import { env } from "../env.ts";

// Everything this app creates lives in APP_DB_SCHEMA. Nothing touches other schemas.
export const appSchema = pgSchema(env().APP_DB_SCHEMA);

export const templates = appSchema.table(
	"templates",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		// embedding of the MASKED page-1 skeleton only
		skeletonEmbedding: vector("skeleton_embedding", {
			dimensions: 1536,
		}).notNull(),
		spec: jsonb("spec").notNull(),
		tableName: text("table_name").notNull(),
		useCount: integer("use_count").notNull().default(0),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(t) => [
		index("templates_embedding_hnsw").using(
			"hnsw",
			t.skeletonEmbedding.op("vector_cosine_ops"),
		),
	],
);

export const documents = appSchema.table(
	"documents",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		fileName: text("file_name").notNull(),
		sha256: text("sha256").notNull().unique(),
		pageCount: integer("page_count").notNull(),
		documentType: text("document_type"),
		templateId: uuid("template_id").references(() => templates.id, {
			onDelete: "set null",
		}),
		spec: jsonb("spec").notNull(),
		result: jsonb("result").notNull(),
		// the exact masked messages sent to the LLM, for the transparency tab on reopen
		sentPayload: jsonb("sent_payload"),
		status: text("status").notNull().default("extracted"),
		targetTable: text("target_table"),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	() => [
		check("documents_status_check", sql`"status" in ('extracted', 'saved')`),
		check("documents_sha256_check", sql`"sha256" ~ '^[0-9a-f]{64}$'`),
	],
);
