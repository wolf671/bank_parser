CREATE SCHEMA IF NOT EXISTS "pdf_extract";
--> statement-breakpoint
CREATE TABLE "pdf_extract"."documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"page_count" integer NOT NULL,
	"document_type" text,
	"template_id" uuid,
	"spec" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"sent_payload" jsonb,
	"status" text DEFAULT 'extracted' NOT NULL,
	"target_table" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "documents_status_check" CHECK ("status" in ('extracted', 'saved')),
	CONSTRAINT "documents_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "pdf_extract"."templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skeleton_embedding" vector(1536) NOT NULL,
	"spec" jsonb NOT NULL,
	"table_name" text NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pdf_extract"."documents" ADD CONSTRAINT "documents_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "pdf_extract"."templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "templates_embedding_hnsw" ON "pdf_extract"."templates" USING hnsw ("skeleton_embedding" vector_cosine_ops);