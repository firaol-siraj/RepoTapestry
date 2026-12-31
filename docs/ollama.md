# Local Ollama

RepoTapestry calls the native Ollama chat API from the Next.js server. The model
must already be installed on the Ollama server. No API key is needed. The
application and Ollama must share a network namespace for the loopback URL to
work. Repository excerpts are sent to the configured endpoint.

## Configure and restart

From the project directory, open the existing local environment file. Keep its
database and authentication settings intact. Replace any existing AI settings
with these values.

```bash
cd ~/repotapestry
nano .env.local
```

```dotenv
AI_PROVIDER="ollama"
AI_MODEL="qwen2.5-coder:3b"
OLLAMA_BASE_URL="http://127.0.0.1:11434"
AI_TIMEOUT_MS="180000"
AI_MAX_OUTPUT_TOKENS="4096"
```

Stop the running development server with Ctrl+C, then start it again.

```bash
npm run dev
```

In another terminal, check the server and installed model.

```bash
curl --fail --silent --show-error http://127.0.0.1:11434/api/version
curl --fail --silent --show-error http://127.0.0.1:11434/api/tags | jq '.models[].name'
```

The dashboards check the model listing with a three-second timeout. Operational
means the server responded and listed the configured model. A generation request
can still fail, for example due to resource limits. Refresh the page after
restoring availability. OpenAI and Anthropic require `AI_API_KEY`; their
configuration status does not make a paid request.

## Run an investigation and a follow-up

Sign in to RepoTapestry, select a workspace with an indexed repository, and
open Investigations. Submit a question, wait for the answer, and use the
follow-up composer to ask “How does it handle the next step?” Open each citation
in the source viewer. The API commands below provide the same workflow.
They require Bash, curl, and jq. Use an account with access to the repository
and AI Investigations enabled. Set the workspace ID and repository full name
from your own workspace.

```bash
BASE=http://localhost:3000
WORKSPACE='replace-with-workspace-id'
REPO='owner/repository'
COOKIE=$(mktemp)
REPORT=$(mktemp)
read -r -p 'RepoTapestry email: ' EMAIL
read -r -s -p 'Password: ' PASSWORD
printf '\n'
printf '%s\n%s\n' "$EMAIL" "$PASSWORD" |
  jq -Rn '[inputs] | {email: .[0], password: .[1]}' |
  curl --fail --silent --show-error -c "$COOKIE" \
    -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data-binary @- -o /dev/null "$BASE/api/auth/sign-in/email"
unset PASSWORD
```

Create the investigation and poll for completion. If a request fails, inspect
the error in the dashboard before retrying.

```bash
set -o pipefail
ID=$(jq -n --arg workspaceId "$WORKSPACE" --arg repo "$REPO" \
  --arg question 'How does this repository initialize its main service?' \
  '{workspaceId: $workspaceId, repo: $repo, question: $question}' |
  curl --fail --silent --show-error -b "$COOKIE" \
    -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data-binary @- "$BASE/api/investigations" | jq -er '.investigation.id')

wait_for_investigation() {
  local id=$1 status
  for attempt in $(seq 1 120); do
    curl --fail --silent --show-error -b "$COOKIE" \
      "$BASE/api/investigations/$id" > "$REPORT" || return 1
    status=$(jq -er '.investigation.status' "$REPORT") || return 1
    case "$status" in
      ANSWERED) return 0 ;;
      FAILED|CANCELLED) jq '.investigation.errorMessage' "$REPORT"; return 1 ;;
    esac
    sleep 3
  done
  echo 'Polling timed out; check the dashboard.' >&2
  return 1
}
wait_for_investigation "$ID"
```

After the first run is answered, submit a contextual follow-up and wait again.

```bash
FOLLOWUP=$(jq -n --arg workspaceId "$WORKSPACE" \
  '{workspaceId: $workspaceId, question: "How does it handle errors in that flow?"}' |
  curl --fail --silent --show-error -b "$COOKIE" \
    -H "Origin: $BASE" -H 'Content-Type: application/json' \
    --data-binary @- "$BASE/api/investigations/$ID/follow-up" | jq -er '.investigation.id')
wait_for_investigation "$FOLLOWUP"
```

## Inspect evidence

The report file contains the latest response. Check the provider, the basis
of each verified answer, and the separately classified markers. A run can
legitimately have no verified answer when evidence is insufficient.

```bash
jq '.investigation | {status, modelProvider, modelName, commit, parentId,
  shortAnswer, steps, markers, citations}' "$REPORT"
INDEX=$(jq -er '.investigation.citations[0].index' "$REPORT")
curl --fail --silent --show-error -b "$COOKIE" \
  "$BASE/api/investigations/$FOLLOWUP/citations/$INDEX" | jq '.citation'
```

For a source citation, compare its snippet and line range with the same file
at the reported commit. In the dashboard, open the citation and follow the
source link. If you have a local clone containing that commit, you can also
inspect the cited lines directly.

```bash
LOCAL_CLONE='/path/to/local/clone'
SHA=$(jq -er '.investigation.citations[0].commitSha' "$REPORT")
FILE=$(jq -er '.investigation.citations[0].filePath' "$REPORT")
START=$(jq -er '.investigation.citations[0].startLine' "$REPORT")
END=$(jq -er '.investigation.citations[0].endLine' "$REPORT")
git -C "$LOCAL_CLONE" show "$SHA:$FILE" | sed -n "${START},${END}p"
```

Check that SOURCE observations match the cited text and RELATIONSHIP claims
match the displayed confirmed edge. Interpretations belong under inferred,
and missing evidence under not found. Review the follow-up's parent and
citations as well. If there are no citations, skip the citation commands and
ask a question about an indexed symbol. Remove the temporary session and
response files when finished.

```bash
rm -f "$COOKIE" "$REPORT"
unset COOKIE REPORT
```

## Investigation generation limits

Start with `OLLAMA_CONTEXT_TOKENS=4096` and
`OLLAMA_INVESTIGATION_OUTPUT_TOKENS=1024`. The investigation checks
`/api/show` for the model's supported context, requests the smaller of that
limit and the configured window, and conservatively budgets input at half the
window. It reserves 256 tokens for chat formatting and space for output.
UTF-8 byte counts provide a conservative estimate for Qwen's byte-level
tokenizer. The output limit also respects `AI_MAX_OUTPUT_TOKENS`.

Selected chunks retain their paths and original line numbers. The report
records omitted chunks or relationships. If the strongest chunk cannot fit,
the run fails with advice to narrow the question or scope. Larger contexts
consume additional RAM and can slow CPU inference. The local request timeout
defaults to 180000 ms and is capped at 240000 ms. The route requests a
300-second execution window, subject to the hosting platform's limits.

For a real check, restart Next.js, investigate a specific symbol in an indexed
repository, inspect the report's source citations and uncertainty markers, and
follow up. Look for `[investigation] Generation started` and either
`Generation completed` or `Stage failed` in the server log. Failure logs
include a category and HTTP status where available. Check Ollama's own logs
for runner details. A successful short chat alone does not verify this flow.
