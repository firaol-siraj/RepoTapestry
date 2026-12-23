This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Setup and migrations

Set `DATABASE_URL` to a PostgreSQL database, then apply the checked-in schema changes with `npx prisma migrate deploy`. For local development, run this command again after pulling migrations before opening authenticated dashboard pages. The app checks migration status in development and shows this command when migrations are pending.

Signup and email/password login abuse limits are stored in PostgreSQL and shared across application instances. `DATABASE_URL` and `BETTER_AUTH_SECRET` are required; the secret is also used to HMAC email and IP bucket keys before storage. Signup settings `AUTH_SIGNUP_EMAIL_LIMIT`, `AUTH_SIGNUP_IP_LIMIT`, and `AUTH_SIGNUP_LIMIT_WINDOW_SECONDS` default to `5`, `25`, and `60`. Login settings `AUTH_LOGIN_EMAIL_LIMIT`, `AUTH_LOGIN_IP_LIMIT`, and `AUTH_LOGIN_LIMIT_WINDOW_SECONDS` default to `10`, `30`, and `60`. All are optional positive integers. Production must set `AUTH_TRUSTED_PROXIES` to the exact comma-separated reverse-proxy IPs/CIDRs that append hops to `x-forwarded-for`, and the app origin must not be directly reachable from clients. Auth operations using IP limits fail closed when the proxy chain is absent, malformed, or not appended by a configured proxy, or when PostgreSQL is unavailable. Apply the `20261222101500_auth_signup_rate_limits` migration with `npx prisma migrate deploy` before deploying these limits.

## Scheduled indexing and retention

Configure a deployment scheduler to send `POST /api/internal/indexing-maintenance` with `Authorization: Bearer $INDEXING_MAINTENANCE_SECRET`. Run it at least once every five minutes. The endpoint performs bounded ETag-based checks using each repository's assigned GitHub OAuth account, processes queued re-index jobs, enforces workspace history retention, and retries snapshot-file cleanup. No in-process scheduler runs these tasks.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
