import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Playbook } from "@contract-review/shared";
import {
  AnalyzerError,
  buildModelOutputSchema,
  buildSystemPrompt,
  buildUserMessage,
  type AnalyzerResult,
  type ClauseAnalyzer,
} from "./analyzer.js";

/**
 * Calls Claude with structured outputs: the API constrains the reply to our JSON
 * schema, and the SDK parses it and validates it with zod (`parsed_output`).
 */
export class ClaudeAnalyzer implements ClauseAnalyzer {
  constructor(
    private readonly model: string,
    // No key passed: the SDK reads ANTHROPIC_API_KEY or an `ant auth login` profile.
    // The SDK already retries rate limits, 5xx errors and timeouts twice with backoff.
    private readonly client = new Anthropic(),
  ) {}

  async analyze(clauseText: string, playbook: Playbook): Promise<AnalyzerResult> {
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model: this.model,
        max_tokens: 16_000,
        // Legal judgement benefits from thinking. Opus 5.5 defaults to "medium", so set
        // it explicitly. Phase 6 evals will tell us whether a lower level holds quality.
        output_config: {
          effort: "high",
          format: betaZodOutputFormat(buildModelOutputSchema(playbook)),
        },
        // If Claude declines (rare for contract text), the API reruns the request on a
        // fallback model inside the same call instead of failing.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [
          {
            type: "text",
            text: buildSystemPrompt(playbook),
            // The playbook prompt is the same for every clause: cache it.
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [{ role: "user", content: buildUserMessage(clauseText) }],
      });
    } catch (err) {
      throw toAnalyzerError(err);
    }

    if (response.stop_reason === "refusal") {
      throw new AnalyzerError("The model declined to review this text.", "refusal");
    }
    if (response.stop_reason === "max_tokens") {
      throw new AnalyzerError("The model's answer was cut off. Try a shorter selection.", "truncated");
    }
    if (!response.parsed_output) {
      throw new AnalyzerError("The model's answer did not match the expected format.", "unparseable");
    }

    return {
      output: response.parsed_output,
      model: response.model, // may differ from this.model if a fallback ran
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      },
    };
  }
}

/** Map SDK errors to our own kinds. Most specific class first. */
function toAnalyzerError(err: unknown): AnalyzerError {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AnalyzerError("The server's Claude credentials are missing or invalid.", "auth");
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new AnalyzerError("Too many requests to Claude. Wait a moment and try again.", "rate_limit");
  }
  if (err instanceof Anthropic.APIError) {
    return new AnalyzerError(`Claude API error${err.status ? ` ${err.status}` : ""}: ${err.message}`, "unavailable");
  }
  if (err instanceof Error && /credential|api key|apiKey|authToken/i.test(err.message)) {
    // The SDK throws a plain Error at request time when no credentials are configured.
    return new AnalyzerError("The server has no Claude credentials configured.", "auth");
  }
  return new AnalyzerError(`Could not reach Claude: ${String(err)}`, "unavailable");
}
