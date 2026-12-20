import "server-only";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { getServerEnv } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { recordAuthEvent } from "@/lib/services/account-security-service";

function createAuth() {
  const env = getServerEnv();
  const baseOrigin = new URL(env.betterAuthUrl).origin;

  return betterAuth({
    database: prismaAdapter(prisma, {
      provider: "postgresql",
    }),
    secret: env.betterAuthSecret,
    baseURL: env.betterAuthUrl,
    trustedOrigins: [baseOrigin],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    ...(env.githubOAuth
      ? {
          socialProviders: {
            github: {
              clientId: env.githubOAuth.clientId,
              clientSecret: env.githubOAuth.clientSecret,
            },
          },
        }
      : {}),
    account: {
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
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh expiry every 24 hours
    },
    advanced: {
      useSecureCookies: env.nodeEnv === "production",
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": {
          window: 60,
          max: 10,
        },
        "/sign-up/email": {
          window: 60,
          max: 5,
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
    disabledPaths: ["/change-password", "/list-sessions", "/revoke-session", "/revoke-sessions", "/revoke-other-sessions"],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/change-password" && ctx.body && typeof ctx.body === "object") {
          ctx.body.revokeOtherSessions = true;
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!["/sign-in/email", "/sign-in/social", "/sign-up/email", "/callback/github"].includes(ctx.path)) return;
          const user = ctx.context.newSession?.user ?? ctx.context.session?.user;
          const userId = user?.id;
          if (!userId) return;
          const requestHeaders = ctx.request?.headers;
          if (!requestHeaders) return;
          try {
            if (ctx.path === "/sign-in/email" || ctx.path === "/sign-up/email") {
              await recordAuthEvent(userId, "SIGNED_IN_EMAIL", requestHeaders);
            } else if (ctx.path === "/sign-in/social" || ctx.path === "/callback/github") {
              await recordAuthEvent(userId, "SIGNED_IN_GITHUB", requestHeaders);
            }
          } catch {
            // Security event storage is best-effort to keep authentication available.
          }
      }),
    },
    plugins: [nextCookies()],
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
