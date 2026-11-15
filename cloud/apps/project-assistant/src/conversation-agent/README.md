# Model adapter (P03)

`createMastraModelPort({ conversation, configuration })` binds one already-authorized business
conversation to the existing `ModelPort`. It does not authenticate users or persist messages.
Pass the stored `Conversation.threadId` and `resourceId`; never key either on the current speaker.
Each call uses a fresh Mastra Agent, the same bound thread/resource, and only the supplied input.
No framework storage, automatic history, working memory or semantic recall is configured. The
default route has no tools. An opted-in Cloud Agent chat can receive the two credential tools
described below; extraction and other conversations retain the original text-only boundary.

`parseModelConfiguration` requires an explicit Anthropic API key and model ID. Configuration is
server-only. The optional `transport` is for an internal HTTP fixture, never renderer input.
The optional server-only `baseUrl` defaults to `https://api.anthropic.com/v1`. It accepts an
HTTPS API root or a prefix ending in `/v1`; trailing slashes are removed and `/v1` is appended
when absent. Credentials, query strings and fragments in the URL are rejected. Generation and
token counting use the same prefix; redirects and requests to other endpoints are refused.
The default request timeout is 120 seconds and extraction output budget is 4,000 tokens, including
provider reasoning tokens. Both remain configurable, bounded at 300 seconds and 8,000 tokens.
P13 owns environment/config integration.

- `extract` processes one new user message plus the current context. It validates structured
  output, the base version, current-message sources and existing replacement/removal targets.
  Its versioned system prompt includes a JSON Schema generated from the same Zod schema used for
  validation, so compatible gateways that ignore `output_config` still receive the complete format.
  Schema conversion uses the existing Mastra API; framework prompt injection remains disabled.
  Its successful result contains `{ extraction, usage }`, per the integrated internal port.
  It neither commits facts nor emits a saved receipt; P08 owns those decisions and transactions.
- `countTokens` uses Anthropic's token-count endpoint with the same system/message blocks as
  generation. Failure returns an error, never a guessed token count.
- `stream` returns deltas and a terminal result with usage. `length` is distinct from `complete`.
  Cancellation, timeout, transport failure, invalid output and missing stream completion cannot
  become a successful terminal result. Retries are disabled; P05 owns explicit attempts.
- `authorMessage(message)` serializes server-authored identity, message ID and original text as
  JSON. P06 should use it while assembling the persisted snapshot. The streaming adapter never
  adds speaker wrappers or other text after the snapshot has been recorded.

At the final HTTP boundary, the adapter checks system text, every message block, model and
output limit against `snapshot.input`. It permits the provider's lossless grouping of consecutive
messages with the same role; additional history or unregistered tools fail closed before leaving the process.
Mastra's logger is disabled for this adapter so framework error details cannot expose prompts or
credentials. A transport failure aborts the framework call immediately: the pinned Mastra version
otherwise waits until the deadline after some HTTP failures, even with zero retries.

## Cloud credential tools

`orca_request_secret` opens an owner-only transient form; `orca_use_secret` requests approval for
one isolated sandbox invocation. The backend binds both tools to the current generation claim.
Credential values travel through dedicated authenticated operations into an AES-GCM encrypted
store, never through messages, snapshots, tool arguments, receipts or discussion memory. Tools
return only status and credential name. Execution is unavailable without a configured isolated
executor; it never falls back to running arbitrary commands under the shared API identity.

The credential route has its own strict transport guard. Tool definitions are derived using the
pinned Anthropic schema compatibility layer. Continuations must retain the exact original snapshot
prefix and contain only independently observed provider blocks plus receipts recorded by executed
tools. Thinking blocks and their signatures are preserved; forged receipts or extra text fail closed.
Each provider request has its own deadline, while interactive requests expire after five minutes.
The generation lease remains active during the wait. A process restart interrupts the attempt;
stale requests cannot save credentials or replay approved commands. Clients explicitly negotiate
this route before setting `submitTurn.secretInteractions`; older clients receive no new SSE events.

The BigModel Anthropic-compatible gateway rejects the command schema's Unicode property escapes.
After validating the SDK request against the complete tool catalog, the adapter moves only that
known pattern into a description for `open.bigmodel.cn`. Credential-name patterns, other schema
fields, system/messages and all authoritative Zod checks remain intact. Real-provider verification
must cover a tool call followed by its receipt and final response; text-only streaming is insufficient.

Build before running `node scripts/real-model.mjs`. The probe requires
`PROJECT_ASSISTANT_ANTHROPIC_API_KEY` and `PROJECT_ASSISTANT_MODEL`; missing configuration returns
`not-executed` with exit code 1. It runs nine extraction samples and two streaming calls using
synthetic data, prints every semantic result and usage, and records provider request hashes.
An extraction transport or validation error stops the remaining extraction samples, while token
counting and streaming are still checked. Response diagnostics contain only status, stop reason,
usage and request hashes; provider error bodies and credentials are not logged.
It does not write to the business database or MemoryCore. Unit tests use the real Mastra and
Anthropic SDK with fixture HTTP responses; they are not real-model semantic acceptance.

For the BigModel Anthropic-compatible endpoint, set `PROJECT_ASSISTANT_ANTHROPIC_BASE_URL` to
`https://open.bigmodel.cn/api/anthropic` and `PROJECT_ASSISTANT_MODEL` to `glm-5.3`, with the
corresponding BigModel key in `PROJECT_ASSISTANT_ANTHROPIC_API_KEY`. The resulting message URL is
`https://open.bigmodel.cn/api/anthropic/v1/messages`. Protocol compatibility still requires real
verification of structured output, streaming and `/messages/count_tokens`; a working chat response
alone does not pass P03. If token counting fails, the probe reports streaming as not executed
instead of fabricating a snapshot budget. No BigModel credentials are bundled with the project.
Extraction explicitly selects the SDK's `outputFormat` mode so an unfamiliar model name does not
silently switch the request to tool use. Responses must still pass the existing schema and source checks.
GLM-5.3 uses mandatory reasoning; the earlier probe-only 1,500-token cap truncated a real extraction.
The probe now uses the same bounded output budget and timeout as the adapter. A truncated response
still fails even if its partial JSON happens to validate.
