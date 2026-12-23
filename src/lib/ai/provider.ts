import "server-only";
import { z } from "zod";
import { ServiceError } from "@/lib/services/errors";

export type AiProviderKind = "anthropic" | "openai" | "stub";

export interface AiProviderConfig {
  readonly provider: AiProviderKind;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
}

export interface GenerateStructuredOptions<T extends z.ZodTypeAny> {
  readonly system: string;
  readonly user: string;
  readonly schema: T;
  readonly signal?: AbortSignal;
  readonly configOverride?: Partial<AiProviderConfig>;
}

export interface GenerateStructuredResult<T> {
  readonly data: T;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export function getAiMaxOutputTokens(): number {
  const parsed = Number.parseInt(process.env.AI_MAX_OUTPUT_TOKENS ?? "4096", 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 4096) : 4096;
}

export function getAiTimeoutMs(): number {
  const parsed = Number.parseInt(process.env.AI_TIMEOUT_MS ?? "45000", 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 45_000) : 45_000;
}

export function getAiProviderConfig(): AiProviderConfig | null {
  const rawProvider = (process.env.AI_PROVIDER ?? "anthropic").trim().toLowerCase();
  const provider: AiProviderKind | null =
    rawProvider === "openai"
      ? "openai"
      : rawProvider === "stub"
        ? "stub"
        : rawProvider === "anthropic"
          ? "anthropic"
          : null;

  if (!provider) return null;
  const model = process.env.AI_MODEL?.trim() ?? "";
  if (!model) return null;

  if (provider === "stub") {
    return {
      provider: "stub",
      model,
      apiKey: "stub",
      timeoutMs: getAiTimeoutMs(),
      maxOutputTokens: getAiMaxOutputTokens(),
    };
  }

  const apiKey = process.env.AI_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return null;
  }

  return {
    provider,
    model,
    apiKey,
    timeoutMs: getAiTimeoutMs(),
    maxOutputTokens: getAiMaxOutputTokens(),
  };
}

export function isAiProviderConfigured(): boolean {
  return getAiProviderConfig() !== null;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = fenced ? fenced[1]!.trim() : trimmed;
  return JSON.parse(jsonText);
}

/**
 * Provider-agnostic structured JSON generation.
 */
export async function generateStructured<T extends z.ZodTypeAny>(
  options: GenerateStructuredOptions<T>,
  stubGenerator?: (input: { system: string; user: string }) => unknown,
): Promise<GenerateStructuredResult<z.infer<T>>> {
  const base = getAiProviderConfig();
  const config = base
    ? { ...base, ...options.configOverride }
    : options.configOverride?.provider === "stub"
      ? {
          provider: "stub" as const,
          model: options.configOverride.model ?? "stub-deterministic-v1",
          apiKey: "stub",
          timeoutMs: getAiTimeoutMs(),
          maxOutputTokens: getAiMaxOutputTokens(),
        }
      : null;

  if (!config) {
    throw new ServiceError(
      "SERVICE_UNAVAILABLE",
      503,
      "AI provider not configured",
    );
  }

  if (config.provider === "stub") {
    if (!stubGenerator) {
      throw new ServiceError(
        "SERVICE_UNAVAILABLE",
        503,
        "Stub AI generator was not provided.",
      );
    }
    try {
      const raw = stubGenerator({ system: options.system, user: options.user });
      const parsed = options.schema.parse(raw);
      return {
        data: parsed,
        provider: "stub",
        model: config.model,
        inputTokens: 120,
        outputTokens: 180,
      };
    } catch {
      throw new ServiceError("BAD_GATEWAY", 502, "AI provider returned an invalid structured response.");
    }
  }

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), config.timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    if (config.provider === "anthropic") {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: combinedSignal,
        headers: {
          "content-type": "application/json",
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: config.model,
          max_tokens: config.maxOutputTokens,
          system: options.system,
          messages: [{ role: "user", content: options.user }],
        }),
      });

      if (!response.ok) {
        throw new ServiceError(
          "BAD_GATEWAY",
          502,
          `AI provider returned status ${response.status}.`,
        );
      }

      const body = (await response.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = body.content?.find((c) => c.type === "text")?.text ?? "";
      const parsed = options.schema.parse(extractJsonObject(text));
      return {
        data: parsed,
        provider: "anthropic",
        model: config.model,
        inputTokens: body.usage?.input_tokens ?? null,
        outputTokens: body.usage?.output_tokens ?? null,
      };
    }

    // OpenAI Chat Completions with json_object response_format
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      signal: combinedSignal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: config.maxOutputTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: options.system },
          { role: "user", content: options.user },
        ],
      }),
    });

    if (!response.ok) {
      throw new ServiceError(
        "BAD_GATEWAY",
        502,
        `AI provider returned status ${response.status}.`,
      );
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = body.choices?.[0]?.message?.content ?? "";
    const parsed = options.schema.parse(extractJsonObject(text));
    return {
      data: parsed,
      provider: "openai",
      model: config.model,
      inputTokens: body.usage?.prompt_tokens ?? null,
      outputTokens: body.usage?.completion_tokens ?? null,
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (error instanceof ServiceError) throw error;
    if (timeoutController.signal.aborted) {
      throw new ServiceError("BAD_GATEWAY", 502, "AI provider request timed out.");
    }
    throw new ServiceError("BAD_GATEWAY", 502, "AI provider could not complete the request.");
  } finally {
    clearTimeout(timer);
  }
}
