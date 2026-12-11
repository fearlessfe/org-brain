# Versioned project context and request snapshots

P06 owns manual context changes and immutable provider input snapshots. P08 adds extraction from the current user message and candidate confirmation. P07 owns MemoryCore synchronization, and P05 owns generation leases. The existing project, conversation, receipt and transaction implementations enforce authorization and idempotency.

`createContextDomain({ pool, recordChange, memoryEnabled })` exposes `getMemoryStatus`, `getContext`, `patchContext`, `restoreContext`, `getSnapshot`, `listProposals` and `resolveProposal` using the public operation inputs. `createContextRoutes({ domain, authBoundary })` registers those authenticated routes; the service owner mounts it in the application. `recordChange` accepts `{ client, projectId, kind: 'context' | 'proposal' }` and returns `Promise<void>`; production integration must inject P12's `recordProjectChange`. Omitting it is only for isolated P06 tests, not evidence of complete realtime delivery.

Migration `003-project-context.sql` follows P05's `002-generation.sql`. It backfills version zero, creates it transactionally for future projects, protects version/snapshot history against update or delete, and retains the current-version foreign key. The registry and runtime grants are applied explicitly by the integration owner; service startup never migrates.

## Transaction callbacks for P05

- `applyContextPatch({ client, identity, projectId, expectedVersion, patch, recordChange? }): Promise<ContextVersion>`.
- `persistContextSnapshot({ client, identity, snapshot }): Promise<Snapshot>`.
- `getContextVersion({ client, identity, projectId, version? }): Promise<ContextVersion>`.

These functions never open another transaction. P05 acquires the project lock before turn/attempt locks and validates membership, active attempt, worker generation, cancellation and lease in that same transaction before calling them. P06 repeats the project/source/context checks. The snapshot writer compares the current database context version and full context with the assembled snapshot, rejecting intervening edits. P05 owns deduplication of generated patches and the final completion check; standalone calls to these callbacks do not prove lease/cancellation safety.

Every manual patch/restore commits its version, current pointer, operation receipt, and one `context_sync_outbox` row together. The outbox has a stable UUID, project/version, actor, all-prior-version invalidation boundary, and removed entry IDs. P07 can read the immutable context version by foreign key and add its processing state in its own migration. Failed notification recording also rolls back the entire change. Restoring a version creates a new version and preserves entry IDs.

Manual sources require no external record. Message sources must be actual user messages in this project and a conversation visible to the caller. Assistant suggestions cannot be presented as user authorization. Plan sources use P09 readPlanVersion with the same transaction client and target project. The source must name a real immutable version in that project, visible to the authenticated actor. The section is the user-provided source label; it is not interpreted as permission or proof of a verbatim quotation. Only an explicit patch/restore or the claim-protected generation patch path changes context; saving a plan alone does not adopt its suggestions.

## Snapshot assembly

`createContextSnapshotPort({ model, conversation?, readProject, readCompletedTurns, readPlanVersion?, verifyMemoryRecords? })` implements the existing `ContextSnapshotPort`. Use exported `CONTEXT_TEMPLATE_VERSION` (`project-context-input-v5`; legacy `project-context-input-v3` remains supported for historical snapshot replay).

- `model` supplies the existing `ModelPort.countTokens`.
- `readProject({ identity, projectId }): Promise<Project>` wraps `requireProject` in a short `domainTransaction`.
- `readCompletedTurns({ identity, conversationId, contextVersion, beforeSequence, limit }): Promise<Message[]>` wraps P05's transaction-scoped reader. Only DB-proven complete turns at the current context version are eligible.
- `verifyMemoryRecords({ identity, projectId, version, records })` verifies unconfirmed quotations against original completed messages. Discussion recall is rejected when this reader is absent; persistence repeats the check under the project lock.
- `readPlanVersion({ identity, planId, version }): Promise<PlanVersion>` is required only when a plan is explicitly selected. Missing support fails closed. The returned record must equal the supplied plan.

Do not keep a database transaction open across token counting or model calls. Assemble first, then persist through P05's claim-checked transaction, then stream the persisted input. The final snapshot write checks the version again because an edit may occur while the provider counts tokens.

`Snapshot.history` preserves the requested same-conversation messages for audit. **It is not the list injected into the model.** `Snapshot.input.messages` is authoritative: only exact matches to eligible DB messages, paired as complete user/assistant turns, enter this list. Current-turn duplicates, unfinished turns, altered messages and older-version turns are excluded. The current message is added exactly once. Raw conversation history remains readable through the normal message API.

The system message contains application rules. Project name/current context, the explicitly selected historical plan and memory are encoded as project data; author-tagged messages reuse P03's `authorMessage`. Memory records with a wrong project or version, removed entry or mismatched source are excluded with an `invalid-source` degradation marker. `verifyMemoryRecords` checks persisted bindings, original source authors and the current reader's source permissions during assembly and final persistence. Without this callback, assembly accepts only the caller's confirmed context sources and rejects discussion.

The context budget counts full current context plus fixed application framing using the provider counter. Total input is counted separately. Oversized mandatory context/current message/selected plan fails with `input-too-large`. Optional memory is trimmed from the end before removing oldest complete history turns. The final provider input, SHA-256, actual count and counter version are saved. Counter failure, inconsistent counter versions and cancellation fail closed; no character-based estimate is used. Output is explicitly bounded to 16,000 tokens. Limits are caller-supplied and must be wired to server configuration.

Tests exercise actual PostgreSQL migrations/runtime permissions and P03's real SDK transport boundary with synthetic model responses. These do not prove deployed Auth, real GLM generation, P07 memory sync, P12 realtime or desktop UI integration.

## Extraction and candidate confirmation

`extractTurnContext` runs inside the existing runner preparation stage. It calls P03 structured extraction with only the current user message and current context. Automatic saves require an explicit model disposition, clear user intent, no tentative wording, and change text found verbatim in the current message. Unverifiable paraphrases become candidates. Model output cannot change the submitted generation mode.

Context writes and candidate creation use P05 claim-protected commits. An edit during extraction converts the stale patch into a pending candidate. Accepting a candidate requires both its base version and the caller's expected version to match current context. Otherwise its status becomes `conflicted`, and context remains unchanged. Accept and reject use operation receipts. Repeated acceptance does not duplicate context or memory outbox rows.

Migration `007-context-proposals.sql` adds candidate storage. Pending candidate objects never enter snapshots or memory sync. Their original completed discussion may be recalled separately as an explicitly unconfirmed quotation. Preparation rereads context, eligible history, and the selected plan after extraction, so a same-turn plan uses the newly saved version. A failed answer retains an already saved context. Retrying a turn skips an extraction whose context, candidate, or no-change effect was committed. Migration `008-extraction-completion.sql` lets P05 persist a no-change result with the same claim and lease checks. A failed answer followed by a manual edit cannot cause retry to reinterpret the old user message.

`context-saved` is a committed P05 event. The transaction saves context, its memory outbox row, the event, and its effect receipt together. Save failure or a stopped, expired, replaced, or revoked claim cannot leave a successful effect or candidate.

The automatic-save policy is deliberately conservative. Real model semantic evaluation and hidden Electron interaction remain separate acceptance work. Local SDK responses prove request structure and transaction behavior, not language-model accuracy.

The production generation worker supplies the authorized conversation to the snapshot assembler. The reserved workspace-agent resource selects additional context-management instructions. Ordinary rooms keep their existing instructions. Both paths retain the same sourced-memory checks, token budget, extraction rules, and committed context receipts.
