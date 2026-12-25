import "server-only";
import { APIError, betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { emailOTP } from "better-auth/plugins";
import { getServerEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { revokePendingInvitationsIssuedByUser } from "@/lib/services/workspace-members-service";
import { recordAuthEvent } from "@/lib/services/account-security-service";
import { authEmailDeliveryAvailable, createInvitationEmailSender, emailIdempotencyKey } from "@/lib/services/invitation-email-service";
import { validatePassword } from "@/lib/auth/password-policy";
import { resolveAuthClientIp } from "@/lib/auth/client-ip";
import {
  AuthRateLimitStoreUnavailableError,
  consumeAuthLoginLimits,
  consumeAuthPasswordResetRequestLimits,
  consumeAuthPasswordResetSubmitLimits,
  consumeAuthSignupLimits,
  SignupRateLimitStoreUnavailableError,
} from "@/lib/auth/signup-limiter";
import { normalizeEmail, validateSignUpInput } from "@/lib/auth/signup-input";

function createAuth() {
  const env = getServerEnv();
  const baseOrigin = new URL(env.betterAuthUrl).origin;
  const emailSender = createInvitationEmailSender(env);

  return betterAuth({
    database: prismaAdapter(prisma, {
      provider: "postgresql",
    }),
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    trustedOrigins: [baseOrigin],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url, token }) => {
        try {
          await emailSender.send({
            kind: "password-reset",
            to: user.email,
            resetUrl: url,
            idempotencyKey: emailIdempotencyKey("password-reset", token),
          });
        } catch {
          // Keep delivery failures indistinguishable from an unknown email address.
        }
      },
      onPasswordReset: async ({ user }, request) => {
        if (!request) return;
        try {
          await recordAuthEvent(user.id, "PASSWORD_CHANGED", request.headers);
        } catch {
          // Keep a successful password reset successful if audit storage is unavailable.
        }
        try {
          await emailSender.send({
            kind: "password-changed",
            to: user.email,
            idempotencyKey: emailIdempotencyKey("password-changed", `${user.id}:${Date.now()}`),
          });
        } catch {
          // Password reset must not fail after the credential has already changed.
        }
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 10 * 60,
      afterEmailVerification: async (user, request) => {
        if (!request) return;
        try {
          await recordAuthEvent(user.id, "SIGNED_IN_EMAIL", request.headers);
        } catch {
          // Email verification should still complete if audit storage is unavailable.
        }
      },
    },
    ...(env.githubOAuth
      ? {
          socialProviders: {
            github: {
              clientId: env.githubOAuth.clientId,
              clientSecret: env.githubOAuth.clientSecret,
              scope: ["read:user", "user:email"],
            },
          },
        }
      : {}),
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        requireLocalEmailVerified: true,
        allowDifferentEmails: false,
        allowUnlinkingAll: false,
      },
    },
    user: {
      fields: {
        image: "avatarUrl",
      },
      deleteUser: {
        enabled: true,
        beforeDelete: async (user) => {
          const ownedWorkspace = await prisma.workspaceMember.findFirst({
            where: { userId: user.id, role: "OWNER" },
            select: { id: true },
          });
          if (ownedWorkspace) {
            throw APIError.fromStatus("FORBIDDEN", {
              message: "Transfer workspace ownership before deleting this account.",
            });
          }
          await revokePendingInvitationsIssuedByUser(user.id);
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh expiry every 24 hours
      freshAge: 15 * 60, // sensitive account changes require a recent sign-in
    },
    verification: {
      // Only reset-token identifiers change storage format. This avoids
      // disrupting in-flight verification/email-OTP records during rollout.
      storeIdentifier: { default: "plain", overrides: { "reset-password:": "hashed" } },
    },
    advanced: {
      useSecureCookies: env.nodeEnv === "production",
      ipAddress: {
        // Production accepts forwarded IPs only when the deployment declares
        // the actual proxy hops. An empty header allowlist makes auth requests
        // fail closed until that trust boundary is configured.
        ipAddressHeaders: env.nodeEnv === "production" && env.authTrustedProxies.length === 0
          ? []
          : ["x-forwarded-for"],
        trustedProxies: [...env.authTrustedProxies],
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 30,
      customRules: {
        "/sign-up/email": {
          window: 60,
          max: 5,
        },
        "/request-password-reset": {
          window: 60,
          max: 5,
        },
        "/reset-password": {
          window: 60,
          max: 10,
        },
        "/change-password": {
          window: 900,
          max: 5,
        },
      },
    },
    // These routes are exposed through account-scoped BFF endpoints so the
    // browser never receives session tokens and cannot revoke its current
    // session or bypass password lockout handling.
    disabledPaths: [
      "/change-password",
      "/delete-user",
      "/email-otp/request-email-change",
      "/email-otp/change-email",
      "/list-sessions",
      "/revoke-session",
      "/revoke-sessions",
      "/revoke-other-sessions",
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/change-password" && ctx.body && typeof ctx.body === "object") {
          ctx.body.revokeOtherSessions = true;
        }
        if (ctx.path === "/reset-password" && ctx.body && typeof ctx.body === "object") {
          const newPassword = (ctx.body as Record<string, unknown>).newPassword;
          if (typeof newPassword !== "string") {
            throw APIError.fromStatus("BAD_REQUEST", { message: "Enter a new password." });
          }
          const passwordError = validatePassword(newPassword);
          if (passwordError) throw APIError.fromStatus("BAD_REQUEST", { message: passwordError });
        }
        if ((ctx.path === "/sign-in/email" || ctx.path === "/sign-up/email") && ctx.body && typeof ctx.body === "object") {
          const body = ctx.body as Record<string, unknown>;
          let email = normalizeEmail(body.email);
          if (ctx.path === "/sign-up/email") {
            const validation = validateSignUpInput(body);
            if (!validation.ok) throw APIError.fromStatus("BAD_REQUEST", { message: validation.message });
            email = validation.email;
            body.name = validation.name;
            body.password = validation.password;
          }
          if (email) body.email = email;
          if (ctx.path === "/sign-up/email") {
            if (email) {
              if (!authEmailDeliveryAvailable(env)) {
                throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                  message: "Registration is temporarily unavailable. Try again later.",
                });
              }
              const ipAddress = ctx.request ? resolveAuthClientIp(ctx.request.headers, env) : null;
              if (!ipAddress) {
                throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                  message: "Registration is temporarily unavailable. Try again shortly.",
                });
              }
              try {
                const allowed = await consumeAuthSignupLimits(email, ipAddress);
                if (!allowed) {
                  throw APIError.fromStatus("TOO_MANY_REQUESTS", {
                    message: "Too many attempts. Try again in a few minutes.",
                  });
                }
              } catch (error) {
                if (error instanceof SignupRateLimitStoreUnavailableError) {
                  throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                    message: "Registration is temporarily unavailable. Try again shortly.",
                  });
                }
                throw error;
              }
              const existingUser = await prisma.user.findUnique({ where: { email }, select: { id: true } });
              if (existingUser) {
                throw APIError.fromStatus("UNPROCESSABLE_ENTITY", {
                  code: "USER_ALREADY_EXISTS",
                  message: "An account with this email already exists. Sign in instead.",
                });
              }
            }
          } else {
              // Better Auth dispatches this hook before looking up or verifying credentials,
              // so both valid and failed attempts consume the same bounded attempt window.
              // The shared IP bucket also covers malformed email input.
              const ipAddress = ctx.request ? resolveAuthClientIp(ctx.request.headers, env) : null;
              if (!ipAddress) {
                throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                  message: "Sign in is temporarily unavailable. Try again shortly.",
                });
              }
              try {
                const allowed = await consumeAuthLoginLimits(email || null, ipAddress);
                if (!allowed) {
                  throw APIError.fromStatus("TOO_MANY_REQUESTS", {
                    message: "Too many attempts. Try again in a few minutes.",
                  });
                }
              } catch (error) {
                if (error instanceof AuthRateLimitStoreUnavailableError) {
                  throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                    message: "Sign in is temporarily unavailable. Try again shortly.",
                  });
                }
                throw error;
              }
            }
        }
        const rateLimitRule = [
          { path: "/request-password-reset", consume: consumeAuthPasswordResetRequestLimits },
          { path: "/reset-password", consume: consumeAuthPasswordResetSubmitLimits },
        ].find((rule) => rule.path === ctx.path);
        if (rateLimitRule) {
          const body = ctx.body && typeof ctx.body === "object" ? ctx.body as Record<string, unknown> : {};
          const email = typeof body.email === "string"
            ? normalizeEmail(body.email)
            : typeof body.newEmail === "string"
              ? normalizeEmail(body.newEmail)
              : null;
          const ipAddress = ctx.request ? resolveAuthClientIp(ctx.request.headers, env) : null;
          if (!ipAddress) {
            throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
              message: "This request is temporarily unavailable. Try again shortly.",
            });
          }
          try {
            const allowed = await rateLimitRule.consume(email, ipAddress);
            if (!allowed) {
              throw APIError.fromStatus("TOO_MANY_REQUESTS", {
                message: "Too many attempts. Try again in a few minutes.",
              });
            }
          } catch (error) {
            if (error instanceof AuthRateLimitStoreUnavailableError) {
              throw APIError.fromStatus("SERVICE_UNAVAILABLE", {
                message: "This request is temporarily unavailable. Try again shortly.",
              });
            }
            throw error;
          }
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!["/sign-in/email", "/sign-in/social", "/sign-up/email", "/callback/github"].includes(ctx.path)) return;
        if (ctx.path === "/sign-up/email") {
          const returnedUser = (ctx.context.returned as { user?: { id?: unknown } } | undefined)?.user;
          if (typeof returnedUser?.id === "string" && ctx.request?.headers) {
            try {
              await recordAuthEvent(returnedUser.id, "ACCOUNT_CREATED", ctx.request.headers);
            } catch {
              // Account creation should still succeed if audit storage is unavailable.
            }
          }
          return;
        }
        const user = ctx.context.newSession?.user ?? ctx.context.session?.user;
        const userId = user?.id;
        const requestHeaders = ctx.request?.headers;
        if (!userId || !requestHeaders) return;
        try {
          if (ctx.path === "/sign-in/email") {
            await recordAuthEvent(userId, "SIGNED_IN_EMAIL", requestHeaders);
          } else if (ctx.path === "/callback/github") {
            const createdAt = user.createdAt instanceof Date ? user.createdAt.getTime() : NaN;
            if (Number.isFinite(createdAt) && Date.now() - createdAt < 90_000) {
              await recordAuthEvent(userId, "ACCOUNT_CREATED", requestHeaders);
            }
            await recordAuthEvent(userId, "SIGNED_IN_GITHUB", requestHeaders);
          }
        } catch {
          // Security event storage is best-effort to keep authentication available.
        }
      }),
    },
    plugins: [
      emailOTP({
        overrideDefaultEmailVerification: true,
        changeEmail: { enabled: true },
        expiresIn: 10 * 60,
        allowedAttempts: 5,
        storeOTP: "hashed",
        rateLimit: { window: 60, max: 3 },
        sendVerificationOTP: async ({ email, otp, type }) => {
          await emailSender.send({
            kind: "email-verification-code",
            to: email,
            code: otp,
            purpose: type,
            idempotencyKey: emailIdempotencyKey("email-verification", `${type}:${email}:${otp}`),
          });
        },
      }),
      nextCookies(),
    ],
  });
}

type AuthInstance = ReturnType<typeof createAuth>;

type GlobalAuthState = typeof globalThis & {
  __repoTapestryAuth?: AuthInstance;
};

const globalForAuth = globalThis as GlobalAuthState;
let cachedAuth: AuthInstance | undefined;

/**
 * Lazily initializes and returns the Better Auth server instance so
 * build-time module evaluation does not require runtime auth secrets.
 */
export function getAuth(): AuthInstance {
  if (cachedAuth) {
    return cachedAuth;
  }

  if (globalForAuth.__repoTapestryAuth) {
    cachedAuth = globalForAuth.__repoTapestryAuth;
    return cachedAuth;
  }

  const instance = createAuth();
  cachedAuth = instance;

  if (process.env.NODE_ENV !== "production") {
    globalForAuth.__repoTapestryAuth = instance;
  }

  return instance;
}
