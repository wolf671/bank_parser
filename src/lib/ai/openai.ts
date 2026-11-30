import OpenAI from "openai";
import { zodResponseFormat } from "openai/helpers/zod";
import { env } from "../env.ts";
import {
	type ExtractionSpec,
	SpecSchema,
	validateSpec,
} from "../extract/spec.ts";
import type { Line } from "../pdf/lines.ts";
import type { LlmPayload } from "../privacy/buildLlmPayload.ts";

/** User-facing error: message is safe to return to the client. */
export class AiError extends Error {}

let client: OpenAI | undefined;
function getClient(): OpenAI {
	const e = env();
	client ??= new OpenAI({
		apiKey: e.OPENAI_API_KEY,
		timeout: e.AI_REQUEST_TIMEOUT_MS,
		maxRetries: e.AI_MAX_RETRIES,
	});
	return client;
}

const responseFormat = zodResponseFormat(SpecSchema, "extraction_spec");

/**
 * Asks the LLM for an ExtractionSpec. Accepts only an LlmPayload (built by buildLlmPayload);
 * `lines` are used locally to validate the answer and never sent.
 * Retries on invalid JSON / schema / validation up to AI_MAX_RETRIES.
 */
export async function askForSpec(
	payload: LlmPayload,
	lines: Line[],
): Promise<{ spec: ExtractionSpec; tokens: number; attempts: number }> {
	const e = env();
	let tokens = 0;
	let lastProblem = "";
	for (let attempt = 1; attempt <= e.AI_MAX_RETRIES + 1; attempt++) {
		let res: OpenAI.Chat.Completions.ChatCompletion;
		try {
			// no temperature: reasoning model
			res = await getClient().chat.completions.create({
				model: e.AI_LLM_MODEL,
				messages: payload.messages,
				response_format: responseFormat,
				max_completion_tokens: e.AI_MAX_TOKENS,
				reasoning_effort: "low",
			});
		} catch (err) {
			throw toAiError(err);
		}
		tokens += res.usage?.total_tokens ?? 0;
		const choice = res.choices[0];
		if (choice?.finish_reason === "length") {
			lastProblem = "the AI ran out of tokens (raise AI_MAX_TOKENS)";
			continue;
		}
		if (choice?.message.refusal) {
			lastProblem = "the AI refused the request";
			continue;
		}
		let json: unknown;
		try {
			json = JSON.parse(choice?.message.content ?? "");
		} catch {
			lastProblem = "the AI returned invalid JSON";
			continue;
		}
		const parsed = SpecSchema.safeParse(json);
		if (!parsed.success) {
			lastProblem = "the AI's spec did not match the schema";
			continue;
		}
		const problems = validateSpec(parsed.data, lines);
		if (problems.length) {
			lastProblem = `the AI's spec was inconsistent (${problems.slice(0, 3).join("; ")})`;
			continue;
		}
		return { spec: parsed.data, tokens, attempts: attempt };
	}
	throw new AiError(
		`Could not get a usable layout from the AI after ${e.AI_MAX_RETRIES + 1} attempts: ${lastProblem}`,
	);
}

/** Embeds the masked page-1 skeleton. Takes only an LlmPayload, never raw text. */
export async function embedSkeleton(
	payload: LlmPayload,
): Promise<{ embedding: number[]; tokens: number }> {
	const e = env();
	try {
		const res = await getClient().embeddings.create({
			model: e.AI_EMBEDDING_MODEL,
			input: payload.embeddingInput,
			dimensions: e.AI_EMBEDDING_DIMENSIONS,
		});
		return { embedding: res.data[0].embedding, tokens: res.usage.total_tokens };
	} catch (err) {
		throw toAiError(err);
	}
}

function toAiError(err: unknown): AiError {
	if (err instanceof OpenAI.APIConnectionTimeoutError)
		return new AiError("The AI request timed out. Try again.");
	if (err instanceof OpenAI.APIError) {
		if (err.status === 401)
			return new AiError("AI authentication failed. Check OPENAI_API_KEY.");
		if (err.status === 429)
			return new AiError("AI rate limit or quota reached. Try again later.");
		if (err.status === 400)
			return new AiError(
				"The AI rejected the request (400). Check AI_LLM_MODEL.",
			);
		return new AiError(
			`AI service error (${err.status ?? "network"}). Try again.`,
		);
	}
	return new AiError("AI request failed. Try again.");
}
