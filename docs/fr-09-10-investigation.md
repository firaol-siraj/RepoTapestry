# Investigation and source evidence

## Architecture audit

The existing investigation service owns the run lifecycle, report persistence,
provider integration, and follow-up routes. Repository indexing already stores
source text and a symbol graph. The dashboard already provides a report view
and an excerpt viewer. These components remain the basis of the feature.

The previous retrieval path searched for a few words and discarded oversized
files. It did not pass prior investigation context to the model. Citation
validation checked source text, but graph evidence was not included in the
generation context.

## Implementation

- Interpret question terms and use symbol locations and confirmed graph sites
  to select bounded, numbered source windows. Text search supplies additional
  candidates.
- Read graph and source rows in a repeatable-read transaction. Graph evidence
  is used only for the matching current revision. Source rows must match the
  investigation commit.
- Re-fetch source for contextual follow-ups using the previous question and
  cited paths. A new subject starts with the new question.
- Validate citation ranges and quotes against the retrieved windows. Verify
  relationship citations against the graph site and direction. Display
  inferred and missing evidence separately.
- Store the citation type and relationship in two additive columns. The viewer
  shows the repository, commit, range and evidence type, and links to the
  GitHub commit when a full SHA is available.
- Route handlers schedule work with Next.js `after` and a 300-second duration
  allowance. Status transitions prevent duplicate workers and cancelled runs
  from publishing results.

## Deployment and limitations

Apply the additive Prisma migration and generate the client before deploying.
The index currently retains source rows for the latest commit only. An older
run whose source has been replaced cannot retrieve new evidence for that
commit. Existing saved excerpts remain available.

Next.js `after` is best-effort and does not provide durable retries. A deployment
that requires guaranteed completion across process restarts needs a durable
worker. Static relationship verification depends on the graph parser's
coverage. Citation checks establish source provenance and check selected
relationship language, but cannot prove every natural-language claim.

## Verification

The focused source-selection tests cover ranking, original line numbers,
relationship direction, follow-ups and insufficient evidence. The opt-in
PostgreSQL integration test uses a dedicated database and a stub AI provider.
Set both `DATABASE_URL` and `INVESTIGATION_PG_TEST_URL` to the same dedicated test
database, configure `AI_PROVIDER=stub` and `AI_MODEL`, then run
`node --import tsx --conditions=react-server tests/postgres/investigation.integration.test.ts`.

## Claim verification

Verified answers and steps are rendered by the server from literal source
quotes or confirmed, direction-checked graph edges. The model's free-form
answer and step descriptions are never used as verified statements. Model
interpretations require exact cited premises and appear as inferred, with links
to the relevant excerpts. Older answers without a claim basis are shown as
unverified. This conservative approach limits the kinds of statements that can
appear as verified.

The PostgreSQL integration test requires `NODE_ENV=test`, matching
`DATABASE_URL` and `INVESTIGATION_PG_TEST_URL`, a loopback host, and the exact
database name `repotapestry_investigation_test`. It checks the connected database
name before creating fixtures. Cleanup is limited to the generated fixture IDs.
