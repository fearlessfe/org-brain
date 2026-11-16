# Conversation continuity

PostgreSQL owns original messages, current formal context, checkpoint provenance and access checks. MemoryCore owns two L0 projections inside the same deployment: the existing current-context projection and an explicitly negotiated history projection. Derived task notes never write accepted context or credentials.

## Source and publication rules

The three implementation blockers are enforced as data rules:

1. **Server authority.** `project-context-input-v4` embeds a versioned checkpoint in the existing `input.messages` envelope. Before saving, the server reloads its ID, revision, conversation, epoch and completed-turn coverage, reads the uncovered original turns, and reconstructs the entire input, including plan instructions. `snapshot_checkpoints` preserves the server-side association. The strict snapshot top level stays unchanged.
2. **Late completions.** A durable completion event identifies the turn, current attempt and both original messages. Its cursor follows successful completion, rather than the question's sequence. Retried earlier questions therefore enter the next batch even after later questions have been summarized. Retrying an earlier question uses the already completed discussion available at execution time. It cannot include its own incomplete answer. Replacing or invalidating a completed attempt, withdrawing a source, or physically deleting one resets the source epoch and disables derived checkpoints.
3. **Historical originals.** History queries do not require the current context version. They require current project and conversation access, the current completed attempt, original messages, and no withdrawal tombstone. `getMessage` reads one known message with those present-day access checks. No repository, room, or credential-store scan is involved.

The immutable checkpoint records retain their parent, model/template version, input fingerprint, and the exact completion events added by that version. Citations must be original contiguous text, or a contiguous subquotation of a previously proven citation with the same message ID. This proves provenance, not semantic correctness. Goals/progress/next/open items remain derived notes; important values and paths retain exact quotations. There is no cross-room derived summary or automatic promotion of an assistant suggestion.

A completion trigger durably requests compaction inside the generation transaction, including completions written by a running older service. The worker claims a conversation, reads a bounded batch, releases the transaction, counts the actual model input and requests a separate structured summary. Publication checks the lease generation, source epoch and parent cursor under the project lock. Normal appends do not invalidate an in-flight summary. Cancelled, malformed, truncated, expired, or superseded results are not published.

## Bounds and failure behavior

Initial settings are operational starting values, not measured optimal values:

- Compact after 13 uncovered completed turns, or when a successful input reaches 75% of its configured budget.
- At most 16 turns per summary batch, with 16,000 counted input tokens and 2,400 output tokens. Oversized batches shrink by whole turns. A single oversized turn stays uncovered rather than being silently truncated.
- Read at most 100 uncovered complete turns plus one overflow sentinel, alongside the last two summarized exchanges in their original wording. The retained tail and uncovered turns are deduplicated; only uncovered turns determine overflow. Never remove uncovered history to make a continuation fit. Reduce optional recall first, then remove already summarized overlap by whole turns, oldest first. If uncovered history still cannot fit, allow one five-second wait for compaction. Repeated publications can be used within that same deadline. Cancellation reaches waiting and counting, and no late snapshot is saved. Snapshot reconstruction accepts only this bounded summarized tail and every uncovered turn.
- `PROJECT_ASSISTANT_MODEL_CONTEXT_TOKENS`, when set, caps input plus reserved output. Configure the actual provider/model window; the service does not guess an arbitrary model's window. The existing configured input limit still applies. Tool-enabled generation counts the actual credential tool definitions without invoking them or reading credentials.
- The remote query remains at most 2,048 characters and 20 candidates per projection. It combines the question, checkpoint task and recent user requirements. PostgreSQL loads bindings only for returned IDs, with an extra row to detect ambiguous matches. Pending work no longer gates all recall. Unknown, stale, withdrawn, duplicate or unverifiable candidates are never used.
- Backfill advances durable completion-event pages of 10. History synchronization leases up to four chunks at a time. Writes reconcile by original session; deletion is successful only after a subsequent lookup observes absence. Uncertain outcomes remain retryable.

The saved input inspector shows coverage, task notes, exact quotations, originating context versions and source links. Completed turns can reopen their input through `getTurnSnapshot`. New clients fall back to the older bounded source browser only when direct message lookup is unsupported. Access failures never fall back to a cached original.

Withdrawal policies apply below the API: PostgreSQL hides withdrawn messages and dependent snapshots from runtime readers, and the discussion view excludes their entire completed turn. This also protects old SQL readers. Active generation checks snapshot source visibility on heartbeat and before publishing a checkpoint or final answer. Withdrawal serializes with generation through the project lock.

## Enablement and rollback

Migrations 15 and 16 are additive; migrations 13 and 14 retain their existing checksums. Provision the runtime role's normal table/sequence grants for the new objects using the existing deployment procedure. The role must remain distinct from the schema owner and must not bypass row policies.

The feature is off unless a workspace is enabled:

```sql
INSERT INTO project_assistant.long_conversation_workspaces(project_id, enabled)
VALUES ('762062b0-441e-4e1e-a4cf-27c05c6a8f28', true)
ON CONFLICT (project_id) DO UPDATE SET enabled = EXCLUDED.enabled;
```

For history, build the MemoryCore Dockerfile in `cloud/infra/project-assistant/memory-core` and configure `PROJECT_ASSISTANT_MEMORY_HISTORY_PROTOCOL=orca-history-v1` alongside the existing verified semantic protocol. The client first requires the internal history capability advertising `separate-l0-store`. An old peer or unsupported store receives no history write, query or search through the legacy paths. The new L0 file, `orca-history-v1.sqlite`, lives under the existing MemoryCore data directory; retain it and its WAL in backups. It is not registered as a legacy metadata asset or fed to the extraction pipeline.

For feature rollback, set `long_conversation_workspaces.enabled=false`. Generation returns to the existing context/history path, compaction and new history writes pause, and checkpoint/history data remain. Keep the history backend configured so withdrawal cleanup can continue. Source withdrawal policies and read-side checks remain active. Unsetting the history protocol also stops that worker, including remote cleanup, while PostgreSQL continues to deny withdrawn history.

A running old API can continue using its original wire shapes. Older binaries with the previous exact migration-count startup guard cannot be restarted against an extended registry. Deploy a compatible startup-guard build before extending the registry when such a binary must remain restartable; otherwise roll back the feature switch in the new build. This build validates the complete known migration prefix and tolerates later additive registry entries. Migration execution itself still refuses a mismatched or unknown registry.

No rollout to the existing cowith deployment is performed by these changes. Do not restore or depend on the retired 18807 system.

## Verification

With an isolated `PROJECT_ASSISTANT_TEST_DATABASE_URL` and `ORCA_BACKGROUND_LAUNCH=1`, run:

```text
pnpm --dir cloud --filter @orca-cloud/project-assistant test
pnpm --dir cloud --filter @orca-cloud/project-assistant typecheck
pnpm tc
pnpm run check:code-quality:changed
```

The PostgreSQL tests cover 113 turns with repeated compaction, late retries, worker exclusion, restart, source invalidation, stream fencing, forged snapshots, context-version changes, overflow/cancellation, 1,002 bindings, partial indexing, checkpoint backfill and mixed-version degradation. `test:real-continuity` uses the configured real model to summarize three synthetic phases and then answer “continue,” including a budget/framework change and recall timeout. It requires model credentials only in the environment.

In the MemoryCore candidate image, run `node --import tsx /app/orca-patch/verify-vector-store.mjs` and `verify-history-store.mjs`. These exercise the real SQLite/vector implementation, including a 1,002-record scope, legacy/history isolation, reopening, source-only embeddings and deletion. Electron evidence uses hidden Playwright CDP, isolated profiles, the actual renderer, light/dark screenshots, and source navigation; no test window may be revealed.

Automatic neighbor expansion, cross-room summary derivation, periodic full semantic re-summarization, L1–L3 and Wiki are not part of this implementation. A withdrawal resets the epoch and rebuilds from accessible originals in bounded batches. Provenance checks cannot establish that every model paraphrase is accurate; the formal context and original quotations remain available for verification.
