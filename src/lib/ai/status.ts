export type AiProviderStatus = "not-configured" | "unavailable" | "operational" | "configured";

export function aiProviderStatusMessage(status: AiProviderStatus): string | null {
  if (status === "operational") return "Ollama is operational.";
  if (status === "not-configured") {
    return "AI provider not configured. Set AI_PROVIDER and AI_MODEL, and set AI_API_KEY for OpenAI or Anthropic.";
  }
  if (status === "unavailable") {
    return "Ollama is unavailable or the configured model is missing. Check the server and model, then refresh.";
  }
  return null;
}
