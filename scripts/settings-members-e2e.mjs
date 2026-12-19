import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import lighthouse from "lighthouse";
import { launch as launchChrome } from "chrome-launcher";

const baseUrl = process.env.SETTINGS_MEMBERS_E2E_URL ?? "http://127.0.0.1:3102";
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const password = "scratch-password-987654";
let passed = 0;
const browserErrors = [];

function pass(name) {
  passed += 1;
  process.stdout.write(`PASS ${name}\n`);
}

async function json(response) {
  const payload = await response.json().catch(() => null);
  return payload;
}

async function assertStatus(response, expected, label) {
  const payload = await json(response);
  assert.equal(response.status(), expected, `${label}: ${JSON.stringify(payload)}`);
  return payload;
}

async function signUp(context, name, email) {
  const response = await context.request.post(`${baseUrl}/api/auth/sign-up/email`, {
    data: { name, email, password },
  });
  const payload = await assertStatus(response, 200, `sign up ${email}`);
  assert.ok(payload?.user?.id, `Better Auth did not return a user for ${email}`);
  return payload.user;
}

async function createInvitation(context, workspaceId, email, role = "MEMBER") {
  const response = await context.request.post(`${baseUrl}/api/workspaces/${workspaceId}/invitations`, {
    data: { email, role },
  });
  const payload = await assertStatus(response, 201, `invite ${email}`);
  assert.equal(payload.delivery, "not_configured", "the isolated run should use the manual-link fallback");
  assert.match(payload.inviteLink, /\/invite\//);
  return payload;
}

function watchPage(page) {
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => browserErrors.push(`pageerror: ${error.message}`));
}

const browser = await chromium.launch({ headless: true });
try {
  const ownerContext = await browser.newContext();
  const owner = await signUp(ownerContext, "Phase Four Owner", `owner-${runId}@example.test`);
  const workspaceResponse = await ownerContext.request.post(`${baseUrl}/api/workspaces`, {
    data: { name: "Phase Four Scratch", slug: `phase-four-${runId}` },
  });
  const { workspace } = await assertStatus(workspaceResponse, 201, "create scratch workspace");
  assert.equal(workspace.role, "OWNER");
  pass("signed-in owner and isolated workspace setup");

  const ownerPage = await ownerContext.newPage();
  watchPage(ownerPage);
  await ownerPage.setViewportSize({ width: 1440, height: 900 });
  await ownerPage.goto(`${baseUrl}/dashboard/settings/members?workspace=${workspace.id}`, { waitUntil: "networkidle" });
  await ownerPage.getByRole("heading", { name: "Members", exact: true }).waitFor();
  assert.match(await ownerPage.title(), /Members Settings/);
  pass("authenticated Members page renders from live scratch data");

  const inviteEmail = `member-${runId}@example.test`;
  await ownerPage.getByRole("button", { name: "Invite member" }).click();
  const inviteDialog = ownerPage.getByRole("dialog", { name: "Invite member" });
  await inviteDialog.getByLabel("Email address").fill(inviteEmail);
  const createResponse = ownerPage.waitForResponse((response) =>
    response.url().includes(`/api/workspaces/${workspace.id}/invitations`) && response.request().method() === "POST",
  );
  await inviteDialog.getByRole("button", { name: "Send invite" }).click();
  const created = await assertStatus(await createResponse, 201, "UI creates invitation");
  await inviteDialog.getByRole("button", { name: "Copy invite link" }).waitFor();
  assert.match(await inviteDialog.innerText(), /Email is not configured\. Share the invite link manually\./);
  let inviteUrl = created.inviteLink;
  const initialToken = new URL(inviteUrl).pathname.split("/").at(-1);
  pass("invite dialog creates an invitation and exposes the development copy-link fallback");

  await inviteDialog.getByRole("button", { name: "Cancel" }).click();
  await ownerPage.getByRole("tab", { name: "Invitations (1)" }).click();
  const resendResponse = ownerPage.waitForResponse((response) =>
    response.url().includes("/resend") && response.request().method() === "POST",
  );
  await ownerPage.getByRole("button", { name: "Resend" }).click();
  const resent = await assertStatus(await resendResponse, 200, "UI resend invitation");
  await ownerPage.getByRole("dialog", { name: "Invite member" }).getByRole("button", { name: "Copy invite link" }).waitFor();
  inviteUrl = resent.inviteLink;
  const renewedToken = new URL(inviteUrl).pathname.split("/").at(-1);
  assert.notEqual(renewedToken, initialToken, "resend must rotate the invitation token");
  const inviteeContext = await browser.newContext();
  await signUp(inviteeContext, "Phase Four Member", inviteEmail);
  const staleAccept = await inviteeContext.request.post(`${baseUrl}/api/invitations/accept`, { data: { token: initialToken } });
  await assertStatus(staleAccept, 404, "old token after resend");
  pass("resend rotates the token and invalidates the original link");

  const inviteePage = await inviteeContext.newPage();
  watchPage(inviteePage);
  await inviteePage.goto(inviteUrl, { waitUntil: "networkidle" });
  await inviteePage.getByRole("button", { name: "Accept invitation" }).click();
  await inviteePage.waitForURL(/\/dashboard(?:\?|$)/, { timeout: 15_000 });
  const sessionResponse = await inviteeContext.request.get(`${baseUrl}/api/auth/get-session`);
  const session = await json(sessionResponse);
  assert.equal(session?.user?.emailVerified, false, "copy-link acceptance must not verify email");
  const reusedToken = await inviteeContext.request.post(`${baseUrl}/api/invitations/accept`, { data: { token: renewedToken } });
  await assertStatus(reusedToken, 404, "accepted invitation token reuse");
  pass("matching signed-in account accepts the invitation; copy-link does not mark email verified");

  await inviteePage.goto(`${baseUrl}/dashboard/settings/members?workspace=${workspace.id}`, { waitUntil: "networkidle" });
  await inviteePage.getByText("Only owners and admins can change these settings.").waitFor();
  assert.equal(await inviteePage.getByRole("button", { name: "Invite member" }).count(), 0);
  assert.equal(await inviteePage.getByText(owner.email).count(), 0, "member UI exposed an owner email");
  pass("member settings view is read-only and hides other members' email addresses");

  const membersResponse = await ownerContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`);
  const members = await assertStatus(membersResponse, 200, "owner lists members");
  const invitee = members.members.find((member) => member.email === inviteEmail);
  assert.ok(invitee?.id, "accepted member is missing from the workspace directory");
  await ownerPage.goto(`${baseUrl}/dashboard/settings/members?workspace=${workspace.id}`, { waitUntil: "networkidle" });
  const roleSelect = ownerPage.getByLabel("Role for Phase Four Member");
  await roleSelect.waitFor();
  const selectStyle = await roleSelect.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    paddingRight: Number.parseFloat(getComputedStyle(element).paddingRight),
  }));
  assert.ok(selectStyle.width >= 104, `role select width is only ${selectStyle.width}px`);
  assert.ok(selectStyle.paddingRight >= 24, `role chevron reservation is only ${selectStyle.paddingRight}px`);
  const directoryPanel = ownerPage.locator("#settings-members-directory-members-panel");
  await ownerPage.getByPlaceholder("Filter by name or email").fill("Phase Four Member");
  await ownerPage.waitForFunction(() => {
    const panel = document.querySelector("#settings-members-directory-members-panel");
    return Boolean(panel && !panel.textContent?.includes("Phase Four Owner"));
  });
  assert.equal(await directoryPanel.getByText("Phase Four Owner", { exact: false }).count(), 0);
  await ownerPage.getByPlaceholder("Filter by name or email").fill("");
  await directoryPanel.getByText("Phase Four Owner", { exact: false }).waitFor();
  await roleSelect.selectOption("ADMIN");
  await ownerPage.getByRole("status").filter({ hasText: "role updated to Admin" }).waitFor();
  pass("role change persists and the role select reserves space for its chevron");

  await roleSelect.selectOption("MEMBER");
  const demotion = ownerPage.getByRole("dialog", { name: "Change admin role?" });
  await demotion.waitFor();
  await demotion.getByRole("button", { name: "Change role" }).click();
  await ownerPage.getByRole("status").filter({ hasText: "role updated to Member" }).waitFor();
  const memberFilterResponse = ownerPage.waitForResponse((response) =>
    response.url().includes(`/api/workspaces/${workspace.id}/members?role=MEMBER`) && response.request().method() === "GET",
  );
  await ownerPage.getByLabel("Filter members by role").selectOption("MEMBER");
  await assertStatus(await memberFilterResponse, 200, "member role filter request");
  await directoryPanel.getByText("Phase Four Member", { exact: true }).waitFor();
  assert.equal(await directoryPanel.getByText("Phase Four Owner", { exact: false }).count(), 0);
  pass("admin demotion requires confirmation and member role filter narrows the directory");

  const memberDirectory = await inviteeContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`);
  const memberPayload = await assertStatus(memberDirectory, 200, "member lists directory");
  assert.ok(memberPayload.members.every((member) => member.email === null), "member response exposed email addresses");
  const forbiddenInvite = await inviteeContext.request.post(`${baseUrl}/api/workspaces/${workspace.id}/invitations`, {
    data: { email: `forbidden-${runId}@example.test`, role: "MEMBER" },
  });
  await assertStatus(forbiddenInvite, 403, "member cannot invite");
  const outsiderContext = await browser.newContext();
  await signUp(outsiderContext, "Phase Four Outsider", `outsider-${runId}@example.test`);
  const hiddenWorkspace = await outsiderContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`);
  await assertStatus(hiddenWorkspace, 404, "non-member cannot discover workspace directory");
  const mismatchEmail = `mismatch-target-${runId}@example.test`;
  const mismatchInvitation = await createInvitation(ownerContext, workspace.id, mismatchEmail);
  const mismatchToken = new URL(mismatchInvitation.inviteLink).pathname.split("/").at(-1);
  const mismatchResponse = await outsiderContext.request.post(`${baseUrl}/api/invitations/accept`, { data: { token: mismatchToken } });
  const mismatchPayload = await assertStatus(mismatchResponse, 400, "mismatched invitation email");
  assert.ok(!JSON.stringify(mismatchPayload).includes(mismatchEmail), "email mismatch error leaked the invited email");
  pass("member emails are hidden, member invite is forbidden, and non-member receives 404");

  await ownerPage.getByLabel("Filter members by role").selectOption("ALL");
  await ownerPage.getByRole("button", { name: "Actions for Phase Four Member" }).click();
  await ownerPage.getByRole("menuitem", { name: "Remove member" }).click();
  const removeDialog = ownerPage.getByRole("dialog", { name: "Remove Phase Four Member?" });
  await removeDialog.getByRole("button", { name: "Remove", exact: true }).click();
  await ownerPage.getByRole("status").filter({ hasText: "was removed from the workspace" }).waitFor();
  await assertStatus(await inviteeContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`), 404, "removed member access is revoked");
  pass("remove-member dialog removes access and the removed user receives 404");

  const successorEmail = `successor-${runId}@example.test`;
  const successorContext = await browser.newContext();
  await signUp(successorContext, "Phase Four Successor", successorEmail);
  const successorInvitation = await createInvitation(ownerContext, workspace.id, successorEmail);
  const successorPage = await successorContext.newPage();
  watchPage(successorPage);
  await successorPage.goto(successorInvitation.inviteLink, { waitUntil: "networkidle" });
  await successorPage.getByRole("button", { name: "Accept invitation" }).click();
  await successorPage.waitForURL(/\/dashboard(?:\?|$)/, { timeout: 15_000 });
  await ownerPage.goto(`${baseUrl}/dashboard/settings/members?workspace=${workspace.id}`, { waitUntil: "networkidle" });
  await ownerPage.getByRole("button", { name: "Transfer ownership" }).click();
  const transferDialog = ownerPage.getByRole("dialog", { name: "Transfer ownership" });
  await transferDialog.getByLabel("New owner").selectOption({ label: "Phase Four Successor (Member)" });
  const transferButton = transferDialog.getByRole("button", { name: "Transfer ownership", exact: true });
  assert.equal(await transferButton.isDisabled(), true, "transfer must require the workspace slug");
  await transferDialog.getByLabel(/Type/).fill(workspace.slug);
  await transferButton.click();
  await ownerPage.getByRole("status").filter({ hasText: "Ownership transferred" }).waitFor();
  const afterTransfer = await json(await successorContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`));
  assert.equal(afterTransfer.members.find((member) => member.email === successorEmail)?.role, "OWNER");
  const ownerAfterTransfer = await json(await ownerContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/members`));
  assert.equal(ownerAfterTransfer.members.find((member) => member.email === owner.email)?.role, "ADMIN");
  pass("typed-slug ownership transfer promotes the successor and demotes the previous owner");

  const revokeEmail = `revoked-${runId}@example.test`;
  const revokedInvitation = await createInvitation(successorContext, workspace.id, revokeEmail);
  const revokeId = revokedInvitation.invitation.id;
  const revokeResponse = await successorContext.request.post(`${baseUrl}/api/workspaces/${workspace.id}/invitations/${revokeId}/revoke`);
  await assertStatus(revokeResponse, 200, "revoke invitation");
  const revokedList = await successorContext.request.get(`${baseUrl}/api/workspaces/${workspace.id}/invitations?status=REVOKED`);
  const revokedPayload = await assertStatus(revokedList, 200, "filter revoked invitations");
  assert.ok(revokedPayload.invitations.some((invitation) => invitation.id === revokeId && invitation.status === "REVOKED"));
  const revokedInvitee = await browser.newContext();
  await signUp(revokedInvitee, "Revoked Invite User", revokeEmail);
  const revokedToken = new URL(revokedInvitation.inviteLink).pathname.split("/").at(-1);
  const rejectedAccept = await revokedInvitee.request.post(`${baseUrl}/api/invitations/accept`, { data: { token: revokedToken } });
  await assertStatus(rejectedAccept, 404, "revoked invitation cannot be accepted");
  pass("revocation, revoked-status filter and rejection of the revoked link work");

  const cookies = await ownerContext.cookies(baseUrl);
  const cookieHeader = cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
  const chrome = await launchChrome({
    chromePath: chromium.executablePath(),
    chromeFlags: ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage"],
  });
  try {
    const reportsDir = path.resolve("artifacts/settings-members");
    await fs.mkdir(reportsDir, { recursive: true });
    const audits = [
      {
        name: "authenticated",
        url: `${baseUrl}/dashboard/settings/members?workspace=${workspace.id}`,
        extraHeaders: { Cookie: cookieHeader },
      },
      {
        name: "preview",
        url: `${baseUrl}/dashboard/settings/preview/members`,
        extraHeaders: undefined,
      },
    ];
    for (const audit of audits) {
      const report = await lighthouse(audit.url, {
        port: chrome.port,
        output: "json",
        onlyCategories: ["accessibility"],
        extraHeaders: audit.extraHeaders,
      });
      const score = Math.round((report.lhr.categories.accessibility.score ?? 0) * 100);
      await fs.writeFile(path.join(reportsDir, `lighthouse-${audit.name}.json`), report.report);
      process.stdout.write(`LIGHTHOUSE ${audit.name} accessibility: ${score}\n`);
      if (score < 95) process.stdout.write(`LIGHTHOUSE ${audit.name} is below the 95 target.\n`);
    }
  } finally {
    await chrome.kill();
  }

  if (browserErrors.length) throw new Error(`Browser errors:\n${browserErrors.join("\n")}`);
  pass("all exercised pages emitted zero console errors or uncaught exceptions");
  process.stdout.write(`\n${passed} end-to-end checks passed.\n`);

  await ownerContext.close();
  await inviteeContext.close();
  await outsiderContext.close();
  await successorContext.close();
  await revokedInvitee.close();
} finally {
  await browser.close();
}
