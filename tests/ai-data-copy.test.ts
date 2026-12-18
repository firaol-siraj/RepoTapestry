import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { providerTermsCopy, savedInvestigationDeleteCopy } from "../src/lib/settings/ai-data-copy";

describe("AI & Data disclosure copy", () => {
  it("uses the neutral provider terms text until the verification flag is enabled", () => {
    assert.deepEqual(providerTermsCopy("Anthropic", false), {
      statement: "Governed by the provider's API terms",
      detail: "Model processing runs through Anthropic. Training and retention are governed by that provider's API terms.",
    });
  });

  it("uses the approved model-training statement only for a verified provider", () => {
    assert.equal(providerTermsCopy("OpenAI", true).statement, "Not used for model training");
    assert.match(providerTermsCopy("OpenAI", true).detail, /marked as verified/);
  });

  it("does not imply provider terms exist when no AI provider is configured", () => {
    assert.deepEqual(providerTermsCopy("No AI provider is configured", false, false), {
      statement: "No AI provider is configured",
      detail: "AI processing is unavailable until a provider is configured. Provider API terms will depend on the provider selected.",
    });
  });

  it("formats the zero, singular, and plural delete confirmation copy", () => {
    assert.equal(savedInvestigationDeleteCopy(0, "Acme Engineering"), "There are no saved investigations to delete in Acme Engineering.");
    assert.match(savedInvestigationDeleteCopy(1, "Acme Engineering"), /all 1 saved investigation,/);
    assert.match(savedInvestigationDeleteCopy(2, "Acme Engineering"), /all 2 saved investigations,/);
  });
});
