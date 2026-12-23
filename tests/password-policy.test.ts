import test from "node:test";
import assert from "node:assert/strict";
import { getPasswordChecks, validatePassword } from "../src/lib/auth/password-policy";

test("password policy matches length, uppercase, and number requirements", () => {
  assert.equal(validatePassword("Stronger7pass"), null);
  assert.equal(validatePassword("shortA1"), "Use at least 8 characters.");
  assert.equal(validatePassword("lowercase7"), "Add at least one uppercase letter.");
  assert.equal(validatePassword("UppercaseOnly"), "Add at least one number.");
  assert.equal(validatePassword(`Aa1${"x".repeat(126)}`), "Use 128 characters or fewer.");
});

test("common passwords are rejected and password display checks are independent", () => {
  assert.equal(validatePassword("Password123"), "Choose a less common password.");
  assert.deepEqual(getPasswordChecks("Example7"), { length: true, uppercase: true, number: true, common: true });
});
