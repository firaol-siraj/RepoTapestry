# AI Investigations Audit and Progress

Updated 2026-12-16. This records source and automated-check findings; it does not claim a visual screenshot comparison.

## Audit inputs and baseline

- Missing at audit time: `antigravity-investigations-prompt.md`, `cline-investigations-prompt.md`, `design/stitch/investigations-01-top.png`, and `design/stitch/investigations-02-scrolled.png`. The task prompt and the existing `docs/investigations-progress.md` were available.
- The Git history contains Cline checkpoint commits. The tracked commits immediately before this work are `4b07106` and `d644ae6`; comparison to `1e3611c` shows the tracked authorization commits, while most application and investigation files are untracked in the shared working tree. There is no clean committed baseline for the full Cline implementation.
- The prior progress note overstated verification and visual review. This file replaces those claims with observed results.

## Scorecard after audit and fixes

| Area | Status | Evidence / remaining limit |
| --- | --- | --- |
| Workspace membership and GitHub repository access | Done | Create, list, report, citation, event, cancel, rerun, and follow-up paths use authenticated user services; inaccessible reports return 404. |
| Revoked access and content leakage | Done | Report access is rechecked before citations are returned. API and provider errors are sanitized; no model or source text is logged by the investigation service. |
| Prompt injection and secret paths | Done | Stub fixture includes hostile source text; retrieval and citation validation exclude secret-like paths. |
| Server-side limits | Done | Question, retrieval, concurrency, daily quotas, timeout, and token limits are bounded on the server. |
| Citation verification and status | Done | File/commit and line range, 120-line maximum, quote/symbol, and graph edges are checked server-side. Unsupported steps are downgraded; status is not accepted from model output. Hashes and changed-evidence detection are stored. |
| Idempotency and cancellation | Done | Access is checked before an idempotent result is returned; active-state cancellation uses a compare-and-set and propagates cancellation to local or polling workers. Regression tests cover both. |
| Provider/schema/API | Done | Anthropic, OpenAI, and stub provider paths require explicit `AI_MODEL`; create, report, history, SSE, cancel, follow-up, rerun, and citation routes are present. Existing schema fields are additive; no schema edit or migration was needed in this pass. |
| Dashboard and cross-page integration | Done | Dashboard composer/history/evidence status use persisted data. Repositories, Code Search, Architecture, and `?cite=&step=` links point into the real investigation routes. |
| Frontend interactions and responsive behavior | Partial | Source includes citation selection/popovers, `@` scope menu, history drawer, keyboard shortcuts, reduced-motion scrolling, and responsive panes. A browser surface was unavailable, so rendered behavior and pixel fidelity were not verified. |
| Screenshot fidelity | Not verified | The Stitch screenshots were missing from the repository and this chat had no browser access. No before/after screenshots or 1920×938 / 1440×900 visual comparison are available. |
| Real provider execution | Not verified | Automated evaluations use the stub provider. No real provider request was run. |
| Durable background execution | Partial | The pipeline is detached from the request and cancellation is shared through database polling, but there is no durable job queue; serverless process termination can interrupt a run. |

## Implemented repairs

- Tightened model output bounds and provider timeout/token limits; unsupported provider names now fail clearly.
- Made provider and service errors generic so prompts, snippets, model output, and credentials are not copied into logs or API errors.
- Expanded secret-path checks and tightened evidence verification. A citation now needs a matching source quote or symbol; relationship claims need a verified graph edge. Unsupported steps remain visible as inferred and never count as resolved.
- Added transactional concurrency/quota checks, idempotency access checks, cancellation state updates and polling, stale-run recovery, and evidence-changed history counts.
- Connected real dashboard, repository, search, and architecture entry points to the investigation detail and composer routes. The production route explicitly sets `useFixture={false}`.
- Fixed short-answer rendering so cited text remains visible beside its citation control, and made step controls keyboard-accessible with per-step verification state.
- Added tests for missing evidence, graph-edge verification, authorization, evidence changes, idempotency, and cancellation. Corrected an old assertion to count only resolved steps after unresolved steps began being retained.

## Verification results

- `npm install --ignore-scripts --no-audit --no-fund`: completed; npm reported peer-version warnings for ESLint 10 and its plugins.
- `npx tsc --noEmit --incremental false`: passed.
- `npm run lint`: passed with no warnings after removing unused sidebar and repository inspector props.
- `npm test`: the sandbox blocked tsx's temporary IPC pipe with `EPERM`; rerunning outside the sandbox passed all 64 tests (including the new investigation regression tests).
- `npm run build`: Turbopack hit a sandbox process/port restriction. `npm run build -- --webpack` outside the sandbox passed and produced the App Router route table. The build emitted six generic `[api] Unexpected request failure` lines during static analysis but completed successfully.
- `npm run dev -- --webpack --hostname 127.0.0.1 --port 3100`: could not remain running because this checkout already has a Next dev server on port 3000. Browser inventory also reported that local browser access is unavailable in this chat, so no route was visually inspected.

## AI & Data settings copy

The current copy in the dashboard is:

> RepoTapestry sends your question and bounded code snippets from indexed files to your configured AI provider (up to 12 files, 1,200 lines, or about 40 KB). Environment and key files are excluded by path; other retrieved source code may contain sensitive information. Data retention and model training follow your provider's terms. Review your provider's data policy before running an investigation.

## Remaining follow-up

- Provide the missing Cline/Antigravity prompts and Stitch screenshots for a line-by-line audit and rendered visual comparison.
- Run the browser checks at 1920×938 and 1440×900, capture before/after screenshots, and exercise the interactions in a live authenticated session.
- Run one end-to-end investigation with a configured provider and indexed database; confirm the provider's actual retention policy before launch.
- Only the current indexed branch can be investigated; a different `ref` now returns 412 instead of silently using current-branch evidence. Supporting other branches requires indexing them first.
- Consider a durable queue if production hosting can terminate detached request processes.
- The shared working tree contains broad untracked application files, so this pass did not create commits that would accidentally capture the pre-existing application and repository work together with the investigation fixes.
