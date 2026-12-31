import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { generateStructured, getAiProviderConfig, getAiProviderStatus, getOllamaStageOutputTokens } from "../src/lib/ai/provider";
import { ServiceError } from "../src/lib/services/errors";

const originalFetch = globalThis.fetch;
const keys = ["AI_PROVIDER", "AI_MODEL", "AI_API_KEY", "OLLAMA_BASE_URL", "AI_TIMEOUT_MS", "AI_MAX_OUTPUT_TOKENS", "OLLAMA_CONTEXT_TOKENS", "OLLAMA_INVESTIGATION_OUTPUT_TOKENS"] as const;
const originalEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const schema = z.object({ answer: z.string() }).strict();
const options = { system: "Return JSON", user: "Question", schema };

function configure(provider = "ollama") {
  for (const key of keys) delete process.env[key];
  process.env.AI_PROVIDER = provider;
  process.env.AI_MODEL = "qwen2.5-coder:3b";
}

function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  globalThis.fetch = (async (url, init) => handler(String(url), init)) as typeof fetch;
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function gatewayError(message: RegExp) {
  return (error: unknown) => error instanceof ServiceError && error.statusCode === 502 && message.test(error.message);
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe("AI provider configuration", () => {
  it("configures Ollama without a key and honors the local defaults and limits", () => {
    configure();
    process.env.AI_TIMEOUT_MS = "180000";
    process.env.AI_MAX_OUTPUT_TOKENS = "4096";
    assert.deepEqual(getAiProviderConfig(), {
      provider: "ollama", model: "qwen2.5-coder:3b", apiKey: "",
      ollamaBaseUrl: "http://127.0.0.1:11434", ollamaContextTokens: 4096, timeoutMs: 180000, maxOutputTokens: 4096,
    });
    process.env.OLLAMA_BASE_URL = "http://localhost:12345/";
    assert.equal(getAiProviderConfig()?.ollamaBaseUrl, "http://localhost:12345");
    process.env.OLLAMA_BASE_URL = "file:///tmp/ollama";
    assert.equal(getAiProviderConfig(), null);
    delete process.env.AI_MODEL;
    assert.equal(getAiProviderConfig(), null);
  });

  it("requires keys for cloud providers and preserves stub configuration", () => {
    for (const provider of ["openai", "anthropic"]) {
      configure(provider);
      assert.equal(getAiProviderConfig(), null);
      process.env.AI_API_KEY = "test-key";
      process.env.AI_TIMEOUT_MS = "180000";
      assert.equal(getAiProviderConfig()?.provider, provider);
      assert.equal(getAiProviderConfig()?.timeoutMs, 45000);
    }
    configure("stub");
    assert.equal(getAiProviderConfig()?.provider, "stub");
    configure("unknown");
    assert.equal(getAiProviderConfig(), null);
  });
});

describe("Ollama structured generation", () => {
  it("sends native chat messages and maps usage", async () => {
    configure();
    process.env.OLLAMA_BASE_URL = "http://localhost:12345/";
    process.env.AI_MAX_OUTPUT_TOKENS = "123";
    mockFetch((url, init) => {
      assert.equal(url, "http://localhost:12345/api/chat");
      assert.equal(init?.method, "POST");
      assert.ok(init?.signal instanceof AbortSignal);
      assert.deepEqual(init?.headers, { "content-type": "application/json" });
      assert.deepEqual(JSON.parse(String(init?.body)), {
        model: "qwen2.5-coder:3b", stream: false, format: z.toJSONSchema(schema, { io: "input" }), options: { num_predict: 123, num_ctx: 4096 },
        messages: [{ role: "system", content: "Return JSON" }, { role: "user", content: "Question" }],
      });
      return json({ message: { role: "assistant", content: '{"answer":"yes"}' }, prompt_eval_count: 12, eval_count: 7 });
    });
    assert.deepEqual(await generateStructured(options), {
      data: { answer: "yes" }, provider: "ollama", model: "qwen2.5-coder:3b", inputTokens: 12, outputTokens: 7,
    });
  });

  it("computes per-stage Ollama output budgets and clamps configOverride.maxOutputTokens to contextTokens/3", async () => {
    assert.equal(getOllamaStageOutputTokens("extraction", 4096, 4096), 512);
    assert.equal(getOllamaStageOutputTokens("synthesis", 4096, 4096), 1024);
    assert.equal(getOllamaStageOutputTokens("extraction", 4096, 1024), 341);

    configure();
    mockFetch((_url, init) => {
      const parsed = JSON.parse(String(init?.body)) as { options: { num_predict: number; num_ctx: number } };
      assert.equal(parsed.options.num_ctx, 4096);
      assert.equal(parsed.options.num_predict, Math.floor(4096 / 3));
      return json({ message: { role: "assistant", content: '{"answer":"yes"}' } });
    });
    const res = await generateStructured({
      ...options,
      configOverride: { ollamaContextTokens: 4096, maxOutputTokens: 3000 },
    });
    assert.equal(res.data.answer, "yes");
  });

  it("accepts absent usage and validates JSON and response shape", async () => {
    configure();
    mockFetch((url) => {
      assert.equal(url, "http://127.0.0.1:11434/api/chat");
      return json({ message: { content: '{"answer":"yes"}' } });
    });
    assert.equal((await generateStructured(options)).inputTokens, null);
    for (const body of [
      {}, { message: { content: "not json" } }, { message: { content: '{"answer":42}' } },
      { message: { content: '{"answer":"yes"}' }, eval_count: -1 },
    ]) {
      mockFetch(() => json(body));
      await assert.rejects(generateStructured(options), gatewayError(/invalid structured/));
    }
    mockFetch(() => new Response("private malformed body"));
    await assert.rejects(generateStructured(options), gatewayError(/invalid structured/));
    mockFetch(() => json({ message: { content: '{"answer":"no"}' } }));
    const refined = schema.refine((value) => value.answer === "yes");
    await assert.rejects(generateStructured({ ...options, schema: refined }), gatewayError(/invalid structured/));
  });

  it("extracts JSON wrapped in Markdown or prose and reports truncated length output explicitly", async () => {
    configure();
    mockFetch(() => json({
      message: { content: 'Here is the result:\n```json\n{"answer":"yes"}\n```\nDone.' },
    }));
    assert.equal((await generateStructured(options)).data.answer, "yes");

    mockFetch(() => json({
      message: { content: 'Result: {"answer":"yes"} trailing text' },
    }));
    assert.equal((await generateStructured(options)).data.answer, "yes");

    mockFetch(() => json({
      done_reason: "length",
      message: { content: '{"answer":"ye' },
    }));
    await assert.rejects(generateStructured(options), gatewayError(/truncated/));
  });

  it("reports HTTP and connection failures without response or URL details", async () => {
    configure();
    mockFetch(() => new Response("private server detail", { status: 503 }));
    await assert.rejects(generateStructured(options), gatewayError(/HTTP 503/));
    mockFetch(() => { throw new Error("private connection detail"); });
    await assert.rejects(generateStructured(options), gatewayError(/Ollama could not be reached/));
  });

  it("times out and propagates caller cancellation", async () => {
    configure();
    process.env.AI_TIMEOUT_MS = "15";
    mockFetch((_url, init) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    await assert.rejects(generateStructured(options), gatewayError(/timed out/));
    process.env.AI_TIMEOUT_MS = "1000";
    const controller = new AbortController();
    const reason = new Error("cancelled");
    controller.abort(reason);
    await assert.rejects(generateStructured({ ...options, signal: controller.signal }), (error) => error === reason);
    const inFlight = new AbortController();
    const request = generateStructured({ ...options, signal: inFlight.signal });
    inFlight.abort(reason);
    await assert.rejects(request, (error) => error === reason);
  });
});

describe("AI provider status", () => {
  it("checks Ollama availability and the configured model without generating", async () => {
    configure();
    mockFetch((url, init) => {
      assert.equal(url, "http://127.0.0.1:11434/api/tags");
      assert.equal(init?.cache, "no-store");
      return json({ models: [{ name: "qwen2.5-coder:3b" }] });
    });
    assert.equal(await getAiProviderStatus(), "operational");
    mockFetch(() => json({ models: [] }));
    assert.equal(await getAiProviderStatus(), "unavailable");
    mockFetch(() => { throw new Error("offline"); });
    assert.equal(await getAiProviderStatus(), "unavailable");
    mockFetch(() => json({}, 500));
    assert.equal(await getAiProviderStatus(), "unavailable");
    configure("openai");
    assert.equal(await getAiProviderStatus(), "not-configured");
    process.env.AI_API_KEY = "test-key";
    assert.equal(await getAiProviderStatus(), "configured");
  });
});

describe("existing providers", () => {
  it("preserves OpenAI request and response handling", async () => {
    configure("openai");
    process.env.AI_API_KEY = "test-key";
    mockFetch((url, init) => {
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.deepEqual(init?.headers, { "content-type": "application/json", authorization: "Bearer test-key" });
      assert.equal(JSON.parse(String(init?.body)).response_format.type, "json_object");
      return json({ choices: [{ message: { content: '{"answer":"openai"}' } }], usage: { prompt_tokens: 2, completion_tokens: 3 } });
    });
    const result = await generateStructured(options);
    assert.deepEqual([result.provider, result.data, result.inputTokens, result.outputTokens], ["openai", { answer: "openai" }, 2, 3]);
  });

  it("preserves Anthropic and stub behavior", async () => {
    configure("anthropic");
    process.env.AI_API_KEY = "test-key";
    mockFetch((url, init) => {
      assert.equal(url, "https://api.anthropic.com/v1/messages");
      assert.equal(JSON.parse(String(init?.body)).system, "Return JSON");
      return json({ content: [{ type: "text", text: '{"answer":"anthropic"}' }], usage: { input_tokens: 4, output_tokens: 5 } });
    });
    const result = await generateStructured(options);
    assert.deepEqual([result.provider, result.data, result.inputTokens, result.outputTokens], ["anthropic", { answer: "anthropic" }, 4, 5]);
    configure("stub");
    assert.equal((await generateStructured(options, () => ({ answer: "stub" }))).provider, "stub");
    await assert.rejects(generateStructured(options, () => ({ answer: 42 })), gatewayError(/invalid structured/));
  });
});
