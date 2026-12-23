import test from "node:test";
import assert from "node:assert/strict";
import { validateSignUpInput } from "../src/lib/auth/signup-input";

test("signup input trims name and normalizes email", () => {
  assert.deepEqual(validateSignUpInput({ name: " Maya Lin ", email: " MAYA@EXAMPLE.COM ", password: "SecurePass7" }), {
    ok: true, name: "Maya Lin", email: "maya@example.com", password: "SecurePass7",
  });
});

test("signup input rejects invalid names, email, and policy", () => {
  assert.equal(validateSignUpInput({ name: " ", email: "x@example.com", password: "SecurePass7" }).ok, false);
  assert.equal(validateSignUpInput({ name: "A".repeat(81), email: "x@example.com", password: "SecurePass7" }).ok, false);
  assert.equal(validateSignUpInput({ name: "A", email: "not-email", password: "SecurePass7" }).ok, false);
  assert.equal(validateSignUpInput({ name: "A", email: "x@example.com", password: "weakpass" }).ok, false);
});
