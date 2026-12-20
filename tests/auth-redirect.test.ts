import test from "node:test";
import assert from "node:assert/strict";
import { getSafeNextPath } from "../src/lib/auth-redirect";

test("auth redirect accepts same-origin application paths", () => {
  assert.equal(getSafeNextPath("/dashboard/evolution?repo=abc#history"), "/dashboard/evolution?repo=abc#history");
  assert.equal(getSafeNextPath("/invite/abcDEF_123-456"), "/invite/abcDEF_123-456");
});

test("auth redirect rejects external and protocol-relative targets", () => {
  for (const value of ["https://evil.example", "//evil.example", "///evil.example", "/\\evil.example", "\\\\evil.example"]) {
    assert.equal(getSafeNextPath(value), "/dashboard", value);
  }
});

test("auth redirect rejects encoded separators, control characters, and auth loops", () => {
  for (const value of ["/%2f%2fevil.example", "/%5cevil.example", "/%252f%252fevil.example", "/sign-in", "/sign-up?next=/dashboard", "/api/auth/callback/github", "/auth/complete", "/dashboard%0aLocation:evil"]) {
    assert.equal(getSafeNextPath(value), "/dashboard", value);
  }
});
test("missing and malformed auth redirects fall back to the dashboard", () => {
  assert.equal(getSafeNextPath(undefined), "/dashboard");
  assert.equal(getSafeNextPath("/%E0%A4%A"), "/dashboard");
});
