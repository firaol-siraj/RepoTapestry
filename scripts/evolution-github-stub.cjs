const originalFetch = globalThis.fetch;
const changedSha = "9c3d81e" + "0".repeat(33);
const headSha = "a4f9c21" + "0".repeat(33);
const refundCurrent = [
  "import { ledger } from './ledger';",
  "export async function verifyWebhook(payload: string) {",
  "  assertWebhookFreshness(payload);",
  "  return parseWebhook(payload);",
  "}",
  "export async function refund(id: string) {",
  "  return ledger.createEntry(id);",
  "}",
].join("\n");
const ledgerCurrent = [
  "export async function createEntry(id: string) {",
  "  return db.insert(id);",
  "}",
].join("\n");
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}
function commitPayload(sha) {
  const message = sha.startsWith("9c3d81e")
    ? "Require HMAC timestamp tolerance window in Stripe webhook verifier\nRejects stale webhook payloads before dispatch."
    : "Enforce advisory lock and idempotency key on refund ledger inserts";
  return {
    sha,
    commit: { message, author: { name: sha.startsWith("9c3d81e") ? "Devon Park" : "Maya Lin", date: "2026-12-17T08:00:00Z" }, committer: { date: "2026-12-17T08:00:00Z" } },
    author: { login: "verification" },
    parents: [{ sha: "parent-verification" }],
    stats: { additions: 12, deletions: 2 },
    files: [
      { filename: "services/billing-engine/src/refund.ts", status: "modified", additions: 12, deletions: 2, patch: "@@ -1,4 +1,5 @@\n export async function verifyWebhook(payload: string) {\n+  assertWebhookFreshness(payload);" },
      { filename: "package.json", status: "modified", additions: 1, deletions: 0, patch: "@@ -1,1 +1,2 @@" },
    ],
  };
}

globalThis.fetch = async function verificationFetch(input, init) {
  const url = typeof input === "string" || input instanceof URL ? new URL(String(input)) : new URL(input.url);
  if (url.hostname !== "api.github.com") return originalFetch.call(this, input, init);
  if (url.pathname === "/repos/acme/checkout-platform") {
    return json({ id: 4815162342, name: "checkout-platform", full_name: "acme/checkout-platform", owner: { login: "acme" }, html_url: "https://github.com/acme/checkout-platform", default_branch: "main", private: true });
  }
  if (url.pathname === "/repos/acme/checkout-platform/tags") return json([{ name: "v2.14.0", commit: { sha: "tagged-verification-sha" } }]);
  if (url.pathname.startsWith("/repos/acme/checkout-platform/contents/")) {
    const file = decodeURIComponent(url.pathname.split("/contents/")[1] || "");
    const content = file.endsWith("ledger.ts") ? ledgerCurrent : file.endsWith("refund.ts") ? refundCurrent : "{\"name\":\"checkout-platform\"}\n";
    return json({ encoding: "base64", content: Buffer.from(content).toString("base64") });
  }
  const detailMatch = url.pathname.match(/^\/repos\/acme\/checkout-platform\/commits\/([^/]+)$/);
  if (detailMatch) return json(commitPayload(decodeURIComponent(detailMatch[1])));
  if (url.pathname === "/repos/acme/checkout-platform/commits") {
    return json([commitPayload(headSha), commitPayload(changedSha)], 200, { etag: '"evolution-verification-etag"' });
  }
  return json({ message: "Not Found" }, 404);
};
