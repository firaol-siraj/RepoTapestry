export function savedInvestigationDeleteCopy(count: number, workspaceName: string): string {
  if (count <= 0) return `There are no saved investigations to delete in ${workspaceName}.`;
  return `Permanently deletes all ${count} saved ${count === 1 ? "investigation" : "investigations"}, including their steps, citations, markers, messages and stored evidence, from ${workspaceName}.`;
}

export function providerTermsCopy(providerName: string, termsVerified: boolean, configured = true): {
  readonly statement: string;
  readonly detail: string;
} {
  if (!configured) {
    return {
      statement: "No AI provider is configured",
      detail: "AI processing is unavailable until a provider is configured. Provider API terms will depend on the provider selected.",
    };
  }
  if (termsVerified) {
    return {
      statement: "Not used for model training",
      detail: `The configured provider is ${providerName}; this workspace's provider terms have been marked as verified.`,
    };
  }
  return {
    statement: "Governed by the provider's API terms",
    detail: `Model processing runs through ${providerName}. Training and retention are governed by that provider's API terms.`,
  };
}
