# Model adapter (P03)

`createMastraModelPort({ conversation, configuration })` binds one already-authorized business
conversation to the existing `ModelPort`. It does not authenticate users or persist messages.
Pass the stored `Conversation.threadId` and `resourceId`; never key either on the current speaker.
Each call uses a fresh Mastra Agent, the same bound thread/resource, and only the supplied input.
No framework storage, tools, automatic history, working memory or semantic recall is configured.

`parseModelConfiguration` requires an explicit Anthropic API key and model ID. Configuration is
server-only. The optional `transport` is for an internal HTTP fixture, never renderer input.
The provider endpoint is fixed to `https://api.anthropic.com`; redirects are refused. Set a
bounded timeout and extraction output budget as needed. P13 owns environment/config integration.

- `extract` processes one new user message plus the current context. It validates structured
  output, the base version, current-message sources and existing replacement/removal targets.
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
messages with the same role; additional history or tools fail closed before leaving the process.
Mastra's logger is disabled for this adapter so framework error details cannot expose prompts or
credentials. A transport failure aborts the framework call immediately: the pinned Mastra version
otherwise waits until the deadline after some HTTP failures, even with zero retries.

Build before running `node scripts/real-model.mjs`. The probe requires
`PROJECT_ASSISTANT_ANTHROPIC_API_KEY` and `PROJECT_ASSISTANT_MODEL`; missing configuration returns
`not-executed` with exit code 1. It runs nine extraction samples and two streaming calls using
synthetic data, prints every semantic result and usage, and records provider request hashes.
It does not write to the business database or MemoryCore. Unit tests use the real Mastra and
Anthropic SDK with fixture HTTP responses; they are not real-model semantic acceptance.
