import "server-only";
import { z } from "zod";
import { ServiceError } from "@/lib/services/errors";
import { GenerationError } from "./generation-error";

export type AiProviderKind = "anthropic" | "openai" | "ollama" | "stub";

export interface AiProviderConfig {
  readonly provider: AiProviderKind;
  readonly model: string;
  readonly apiKey: string;
  readonly ollamaBaseUrl?: string;
  readonly ollamaContextTokens?: number;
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

export function getAiTimeoutMs(maxMs = 45_000, fallback = 45_000): number {
  const parsed = Number.parseInt(process.env.AI_TIMEOUT_MS ?? String(fallback), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, maxMs) : fallback;
}

export function getOllamaContextTokens(): number {
  const parsed = Number(process.env.OLLAMA_CONTEXT_TOKENS ?? 4096);
  return Number.isSafeInteger(parsed) && parsed >= 2048 && parsed <= 32768 ? parsed : 4096;
}

export type OllamaInvestigationStage = "default" | "extraction" | "synthesis";

export function getOllamaInvestigationOutputTokens(maxOutputTokens: number, contextTokens: number): number {
  const parsed = Number(process.env.OLLAMA_INVESTIGATION_OUTPUT_TOKENS ?? 1024);
  const requested = Number.isSafeInteger(parsed) && parsed >= 256 ? parsed : 1024;
  return Math.min(requested, maxOutputTokens, Math.floor(contextTokens / 3));
}

export function getOllamaStageOutputTokens(
  stage: OllamaInvestigationStage,
  maxOutputTokens: number,
  contextTokens: number,
): number {
  const ceiling = Math.min(maxOutputTokens, Math.floor(contextTokens / 3));
  if (stage === "extraction") {
    return Math.min(512, ceiling);
  }
  if (stage === "synthesis") {
    const base = getOllamaInvestigationOutputTokens(maxOutputTokens, contextTokens);
    return Math.min(Math.max(base, 1024), ceiling);
  }
  return getOllamaInvestigationOutputTokens(maxOutputTokens, contextTokens);
}

function getOllamaBaseUrl(): string | null {
  try {
    const url = new URL(process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function getAiProviderConfig(): AiProviderConfig | null {
  const rawProvider = (process.env.AI_PROVIDER ?? "anthropic").trim().toLowerCase();
  if (!["anthropic", "openai", "ollama", "stub"].includes(rawProvider)) return null;
  const provider = rawProvider as AiProviderKind;
  const model = process.env.AI_MODEL?.trim() ?? "";
  if (!model) return null;

  if (provider === "ollama") {
    const ollamaBaseUrl = getOllamaBaseUrl();
    if (!ollamaBaseUrl) return null;
    return {
      provider, model, apiKey: "", ollamaBaseUrl,
      ollamaContextTokens: getOllamaContextTokens(),
      timeoutMs: getAiTimeoutMs(240_000, 180_000),
      maxOutputTokens: getAiMaxOutputTokens(),
    };
  }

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

// Cloud credentials are configured locally; only Ollama is probed for readiness.
export async function getAiProviderStatus(): Promise<import("./status").AiProviderStatus> {
  const config = getAiProviderConfig();
  if (!config) return "not-configured";
  if (config.provider !== "ollama") return "configured";
  try {
    const response = await fetch(`${config.ollamaBaseUrl}/api/tags`, {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!response.ok) return "unavailable";
    const tags = z.object({ models: z.array(z.object({ name: z.string() })) }).parse(await response.json());
    const modelName = (name: string) => name.split("/").at(-1)?.includes(":") ? name : `${name}:latest`;
    return tags.models.some(({ name }) => modelName(name) === modelName(config.model)) ? "operational" : "unavailable";
  } catch {
    return "unavailable";
  }
}

const ollamaResponseSchema = z.object({
  message: z.object({ content: z.string().min(1) }),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

// Only fixed categories are exposed. Ollama error bodies may contain prompt data.
async function ollamaHttpError(response: Response): Promise<GenerationError> {
  let category = "server error";
  try {
    const body = z.object({ error: z.string() }).safeParse(await response.json());
    const message = body.success ? body.data.error.toLowerCase() : "";
    if (/memory|allocation|allocate|out of ram|oom/.test(message)) category = "memory or allocation failure";
    else if (/context|too long|token limit/.test(message)) category = "context limit";
    else if (/runner|process|crash|terminated/.test(message)) category = "model runner failure";
    else if (response.status === 404) category = "model or endpoint not found";
  } catch { /* The status remains useful without a JSON body. */ }
  return new GenerationError("http", `Ollama returned HTTP ${response.status} (${category}). Check the Ollama server logs and model availability.`,
    { httpStatus: response.status, category });
}

export async function getOllamaSupportedContext(config: AiProviderConfig, signal?: AbortSignal): Promise<number> {
  const timeout = AbortSignal.timeout(5000);
  try {
    const response = await fetch(`${config.ollamaBaseUrl}/api/show`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.model }), cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw await ollamaHttpError(response);
    const body = z.object({ model_info: z.record(z.string(), z.unknown()) }).safeParse(await response.json());
    if (!body.success) throw new GenerationError("context", "Ollama did not report model context metadata. Check the model with ollama show.");
    const info = body.data.model_info;
    const architecture = info["general.architecture"];
    const value = typeof architecture === "string" ? info[`${architecture}.context_length`] : undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      throw new GenerationError("context", "Ollama did not report the model's supported context length. Check the model with ollama show.");
    }
    return Math.min(config.ollamaContextTokens ?? getOllamaContextTokens(), value);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof GenerationError) throw error;
    if (timeout.aborted) throw new GenerationError("timeout", "Ollama model metadata request timed out. Check the server and retry.");
    throw new GenerationError("unavailable", "Could not read Ollama model metadata. Check the server and model, then retry.");
  }
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = fenced ? fenced[1]!.trim() : trimmed;
  try {
    return JSON.parse(jsonText);
  } catch (error) {
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(jsonText.slice(start, end + 1));
    }
    throw error;
  }
}

/**
 * Provider-agnostic structured JSON generation.
 */
export async function generateStructured<T extends z.ZodTypeAny>(
  options: GenerateStructuredOptions<T>,
  stubGenerator?: (input: { system: string; user: string }) => unknown,
): Promise<GenerateStructuredResult<z.infer<T>>> {
  const base = getAiProviderConfig();
  const merged = base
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

  const config = merged && merged.provider === "ollama" && merged.ollamaContextTokens
    ? {
        ...merged,
        maxOutputTokens: Math.min(
          merged.maxOutputTokens,
          Math.max(256, Math.floor(merged.ollamaContextTokens / 3)),
        ),
      }
    : merged;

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
    if (config.provider === "ollama") {
      const response = await fetch(`${config.ollamaBaseUrl ?? "http://127.0.0.1:11434"}/api/chat`, {
        method: "POST",
        signal: combinedSignal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          format: z.toJSONSchema(options.schema, { io: "input" }),
          options: { num_predict: config.maxOutputTokens, ...(config.ollamaContextTokens ? { num_ctx: config.ollamaContextTokens } : {}) },
          messages: [
            { role: "system", content: options.system },
            { role: "user", content: options.user },
          ],
        }),
      });
      if (!response.ok) {
        throw await ollamaHttpError(response);
      }
      const body = ollamaResponseSchema.parse(await response.json());
      let rawContent: unknown;
      try {
        rawContent = extractJsonObject(body.message.content);
      } catch (error) {
        if (body.done_reason === "length") {
          throw new GenerationError(
            "invalid-output",
            "Ollama output was truncated before completing the structured JSON response. Narrow the question or increase OLLAMA_INVESTIGATION_OUTPUT_TOKENS.",
            { category: "truncated" },
          );
        }
        throw error;
      }
      const data = options.schema.parse(rawContent);
      return {
        data, provider: "ollama", model: config.model,
        inputTokens: body.prompt_eval_count ?? null,
        outputTokens: body.eval_count ?? null,
      };
    }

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
      throw new GenerationError("timeout", "AI generation timed out. For local inference, narrow the question or increase AI_TIMEOUT_MS within the server's execution limit.");
    }
    if (config.provider === "ollama" && (error instanceof SyntaxError || error instanceof z.ZodError)) {
      throw new GenerationError("invalid-output", "Ollama returned invalid structured output. Retry with a narrower question or increase the output budget if appropriate.",
        { issueCount: error instanceof z.ZodError ? error.issues.length : undefined });
    }
    if (config.provider === "ollama") {
      throw new GenerationError("unavailable", "Ollama could not be reached. Check the server and model, then retry.");
    }
    throw new ServiceError("BAD_GATEWAY", 502, "AI provider could not complete the request.");
  } finally {
    clearTimeout(timer);
  }
}
