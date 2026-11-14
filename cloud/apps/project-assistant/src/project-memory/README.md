# Memory backends

[`MemoryPort`](../ports/memory.ts) defines the three storage operations used by synchronization and recall:

| Operation                       | Contract                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `write`                         | Store a record with its scope, sources, stable request ID and generation. Replaying the same write returns its observed IDs; conflicting content is rejected.                                     |
| `read({ kind: 'search', ... })` | Search within the authorized scope and return original records and sources, or an explicit degraded result.                                                                                       |
| `read({ kind: 'lookup', ... })` | Observe a specific write without performing another mutation. Return every observed duplicate ID, `not-observed`, or a failure. Absence now does not prove a timed-out write cannot arrive later. |
| `delete`                        | Check every target's scope, sources and generation before deleting. A timeout or uncertain outcome remains `unverifiable`.                                                                        |

Every operation accepts an `AbortSignal`. PostgreSQL retains the source data, access rules, synchronization bindings and version checks. Providers own their wire identifiers, encoding, indexing proof and remote inventory rules.

`MemoryBackend` packages the port with its advertised memory/semantic capabilities and a synchronous, local `fitsWrite` check. Discussion splitting uses this check to preserve complete quotations within the selected backend's encoded record limit. It never depends on a provider's envelope or character limit. A backend unable to fit one character and its source metadata fails explicitly.

## Select or replace a backend

`memory-backend.ts` owns configuration parsing and default provider construction. `PROJECT_ASSISTANT_MEMORY_PROVIDER=memory-core` selects the current implementation; omitting the provider keeps that default when memory credentials are configured. Unknown providers fail configuration validation.

Implement `MemoryPort` and return a `MemoryBackend` descriptor for another provider. Add its configuration variant and factory branch in `memory-backend.ts`. Synchronization, recall, conversations and generation require no provider-specific changes.

Applications can also inject the descriptor at startup, without TencentDB credentials:

```ts
await startServer(config, { memoryBackend })
```

`createProjectAssistantBackend({ pool, config, memoryBackend })` accepts the same descriptor. An injected backend takes precedence over configured memory. Its capability declarations and port control status reporting, synchronization and recall together.

`memory-port.test.ts` runs the same operation contract against the MemoryCore HTTP fixture and an independent in-process test backend. `memory-backend.postgres.test.ts` verifies injected startup, source checks, long queries, deletion, response-loss recovery and backend-specific discussion capacity against PostgreSQL. The in-process backend is test-only. Switching a development deployment uses fresh bindings and a rebuilt index; no old-provider index migration is provided.

## MemoryCore v3 adapter

`createMemoryCoreClient` implements `MemoryPort` and exposes adapter-specific health and capacity checks. It uses the MemoryCore conversation API. No new SDK, database, queue, or framework memory is introduced.

The original shared deployment still has embedding disabled and is unchanged. Semantic reads and writes remain unsupported unless the trusted configuration explicitly selects `semanticProtocol: 'orca-semantic-v1'`. The isolated client development instance uses the [pinned verified-vector extension](../../../../infra/project-assistant/memory-core/README.md) with real Ark embeddings. It proves persisted vectors and completed scoped retrieval, then applies the existing business source checks. Missing proof from an older server stays unsupported. Explicit `recallMode: 'keyword'` retains the original L0 path; a keyword pass does not satisfy A18.

## Configuration and identity

The factory takes trusted backend configuration: `url`, `apiKey`, `serviceId`, optional `teamPrefix`, `recallMode`, `semanticProtocol`, `timeoutMs` and `maxScanRecords`. HTTPS is accepted; plaintext HTTP is restricted to explicit loopback hosts for the development tunnel. Redirects, URL credentials, query strings and fragments are rejected. Errors never include response bodies, API keys or source content. A network error does not prove a mutation failed remotely.

The caller must authorize `MemoryScope` against the business database first. The adapter generates upstream scope rather than accepting caller-provided wire identifiers:

| Upstream field          | Mapping                                          |
| ----------------------- | ------------------------------------------------ |
| `team_id`               | configured prefix + project UUID                 |
| `user_id`               | authenticated subject UUID                       |
| `agent_id`              | `project-assistant:` + project UUID              |
| `session_id` for writes | `orca-memory:` + request UUID + `:` + generation |

The MemoryCore agent scope is the workspace, shared by its General conversation and every other room. General's assistant participant uses that same workspace identity; each newly created ordinary room uses `project-assistant:room:` + conversation UUID. Existing participant identities remain stable so persisted discussion provenance is not invalidated.

Cross-session keyword reads omit `session_id`, retain all three scope identifiers, and validate every returned source against the requested subject/project. The service-wide key is never an end-user authorization mechanism.

## Sources, reconciliation and deletion

One L0 message stores a strictly validated `orca-project-memory-v1` (confirmed context) or `orca-project-memory-v2` (discussion) JSON envelope containing scope, request ID, generation, the logical record and its sources/context versions. The returned `MemoryRecord.recordId` is the actual upstream L0 message ID. Unknown envelope fields, malformed sources and inconsistent available wire identifiers invalidate the entire recall. Upstream search omits scope/session fields in this version, so the stored envelope supplies provenance; it does not establish that a source version is still current. P07 must check current versions and tombstones against PostgreSQL before injection.

The entire envelope must fit the upstream 8192-character content limit. Oversize records return `unsupported` without truncation. Keyword queries accept 1–2048 characters and at most 100 results.

Before writing, the adapter reads the stable request session. Identical previously observed envelopes return all corresponding remote IDs; changed content under that session is rejected. `read({ kind: 'lookup', ... })` exposes this read without retrying a mutation. `not-observed` means nothing was observed now, not that a timed-out write can never complete. The upstream API generates new IDs for every add: concurrent or delayed writes can still duplicate. P07 must serialize per-project synchronization and reconcile duplicate bindings; this adapter does not claim atomic or exactly-once idempotency.

Deletion reads a bounded inventory, verifies **every** target's subject, project, source/version and generation, then groups target IDs by the original write session. Missing, malformed, foreign or newer-generation targets are rejected before any delete request. This is necessary because the deployed API requires the original session to delete an ID. A result count mismatch, network failure or timeout remains `unverifiable`; multiple session groups can be partially deleted. Repeating a completed deletion is not reported as another success if ownership cannot be established from the now-absent remote record. P07 retains the business tombstone and reconciles using the original write session.

Inventory reads are bounded by `maxScanRecords` (default and maximum 1000), 100 records per request. Exceeding the bound returns `unsupported`, not a partial success. An inconsistent or changing paginated inventory fails closed. The caller's abort signal bounds the overall operation; `timeoutMs` additionally bounds each request.

Only L0 record deletion is implemented. Derived atomic memories/summaries are not trusted or returned. The verified semantic path keeps derivation disabled. Confirmed context and completed discussion use separate source types; derived-layer deletion/rebuild remains separate acceptance work. Enabling a provider alone is insufficient.

## Real probe

After building the service, set these backend-only environment variables:

- `PROJECT_ASSISTANT_MEMORY_URL`
- `PROJECT_ASSISTANT_MEMORY_API_KEY`
- `PROJECT_ASSISTANT_MEMORY_SERVICE_ID`

Run `ORCA_BACKGROUND_LAUNCH=1 node scripts/real-memory.mjs --transport-only` from the service directory to verify the isolated transport path. The runner creates a random P04 team prefix and synthetic subject/project; it cleans only its own L0 records and checks they no longer appear in keyword search. It also checks the same isolated scope for L1 records, verifies every returned scope identifier, deletes only those records if present, and confirms L1 is empty at cleanup time. This does not prove future pipeline work or L2/L3 summaries cannot retain derived content. It checks serial replay/conflict, sources, cross-session reads, project/subject boundaries, invalid credentials, raw duplicate IDs and a real committed response deliberately discarded before the adapter receives it.

Without `--transport-only`, the script still exercises the transport but exits **1** with semantic recall `not-executed`; missing configuration also exits 1. Never interpret a transport-only pass as semantic integration. `test:real-memory` and its pre-build hook are registered by the integration owner.

The current upstream [v3 API reference](https://github.com/TencentCloud/TencentDB-Agent-Memory/blob/feat/server_team/MemoryCore/v3-api-memorycore-doc.md) is a discovery aid. The pinned deployment was probed separately: its search response shape and session-dependent deletion were measured rather than assumed from newer documentation.

## P07 durable synchronization and verified recall

P07 adds `createMemorySync`, `createMemorySyncWorker` and `createMemoryRecall`. They reuse the P04 client and P06 `context_sync_outbox`; context writes do not call MemoryCore or create a second outbox. The migration registry includes `005-project-memory.sql` and `009-discussion-memory.sql`. The runtime role needs its existing binding-table privileges plus SELECT on `memory_discussion_messages`. Service startup never applies migrations.

Migration `009-discussion-memory.sql` adds discussion bindings to the existing store. The worker discovers completed current-version turns from General and every ordinary room, including version zero, and persists stable bindings under the same workspace lease. Both user messages and cloud-agent replies are workspace context raw material. Discussion sources carry the original conversation, turn, attempt, message, author and text offsets; they remain unconfirmed quotations and never invent context entry IDs or save formal facts. Long messages are split without truncation or broken surrogate pairs, with every serialized envelope bounded by the upstream limit. Incomplete attempts and older context versions are excluded. Recall and final snapshot persistence independently compare each quoted segment with its original database message. Keyword transport and verified fixtures do not prove A18 semantic recall.

### Service wiring

Construct the existing MemoryCore adapter from backend configuration. Pass its port to synchronization and recall, and its local capacity check to synchronization:

```ts
const sync = createMemorySync({
  pool,
  memory: memoryBackend.port,
  fitsWrite: memoryBackend.fitsWrite
})
const recall = createMemoryRecall({ pool, memory: memoryBackend.port })
const worker = createMemorySyncWorker({ pool, sync, issuer })
```

- `sync.syncProject({ identity, projectId, signal })` returns `Result<{ kind: 'busy' } | { kind: 'processed', processed, status }>`. It is also useful for an explicit scoped retry. `processed` counts binding checkpoints, not remote calls or guaranteed physical deletions.
- `sync.status({ identity, projectId })` returns `Result` with current context version and `kind: 'pending' | 'degraded' | 'synced'`. Degraded state includes a bounded reason; `cleanup` separately reports obsolete bindings as pending, degraded, or `clear-at-last-check`. A synced L0 index says nothing about semantic capability. The authenticated `getMemoryStatus` operation exposes this state to the client; disabled memory is reported as unsupported.
- `worker.run(serviceAbortSignal)` starts polling only when explicitly invoked. `runOnce(signal)` exposes a bounded pass with per-project `Result` reports for lifecycle/telemetry integration. Defaults: 1-second polling and 10 projects per pass. It discovers committed outbox rows and unindexed completed discussion itself, ignores archived/revoked scopes, and reconstructs worker identity only from trusted configured issuer and persisted membership. Multiple workers compete through database claims.
- `recall.query({ identity, projectId, text, limit, signal })` returns `Result<MemoryRecall>`. After a successful Result, pass the complete `MemoryRecall` into P06 `assemble`, including its degraded marker. Handle authorization/cancellation errors as errors. Never replace these with an empty successful recall. The final P06 snapshot version recheck remains necessary after recall.

Default synchronization limits are 60-second claims, 10-second request signals, 100 bindings per project/pass, retry backoff starting at 1 second and capped at 60 seconds, and 60-second remote reconciliation. Configure these with `createMemorySync({ ..., config: { leaseMs, requestTimeoutMs, maxRecordsPerRun, retryDelayMs, recheckDelayMs } })`. Request timeout must be less than half the claim lifetime. The supplied P04 adapter honors cancellation; replacement transports must honor the request signal as well. The worker never holds a PostgreSQL transaction during remote calls.

### Ordering and recovery

Each project has one database lease with a monotonically increasing generation. Short claim-checked transactions lock the project before the claim row, renew before remote operations, and recheck expiry before committing binding state. A displaced or expired worker cannot acknowledge a write or release its successor's claim. Its remote operation may still finish: remote success does not grant local authority.

Preparing sources captures the latest immutable context and its existing outbox event. Previously untouched obsolete versions are coalesced into that current snapshot; original context and outbox history remain intact. Each entry/version receives one stable request UUID and stored payload, created atomically with the consumed-version marker. Retries use that payload and P04 session reconciliation, never a fresh request ID. All observed duplicate IDs bind to one logical entry; recall returns it once.

Obsolete bindings are processed before new writes. Failed cleanup delays new indexing, so repeated edits cannot keep adding new versions while an upstream inventory is already failing. Formal background remains saved and available independently. Remote response loss stays unverifiable until a subsequent session read observes the write or deletion. A missing record only describes that observation: retired bindings remain scheduled for reconciliation and cleanup if a displaced worker or delayed remote write appears later. This does not claim exactly-once delivery or permanent physical erasure from MemoryCore's derived layers.

The current business context is always the immediate deletion/version boundary. Recall checks membership before the remote query and again afterward, compares the current version, requires a persisted remote-ID binding, checks exact body and source provenance, and revalidates message-source visibility. Unknown records, mismatched bodies, foreign scopes, old versions and unbound/mixed-source summaries invalidate the whole recall. There is no local vector search or fallback that bypasses this boundary. Restoring old context creates a new version and new bindings.

### Verification boundary

`memory-sync.postgres.test.ts`, `memory-recall.postgres.test.ts` and `memory-sync-worker.postgres.test.ts` run migrations 001–005 in independent PostgreSQL databases with the existing non-owner runtime-role fixture. The HTTP side uses the real P04 adapter against its loopback MemoryCore fixture. Tests cover lost responses, duplicate bindings, deletion followed by late worker writes, lease takeover and rollback, bounded retries, cross-project/account isolation, delayed recall across an edit, revocation, worker discovery, old-database upgrade, and P06 input assembly in a new conversation.

These fixtures test persistence/transport, not actual vector ranking. Real client and external-service evidence is recorded separately in the P14 client records. The verified-vector extension covers confirmed L0 context; derived-memory deletion/rebuild, unconfirmed discussion recall and full A18/A19 acceptance remain incomplete. The original embedding-disabled shared instance remains unsupported and unchanged.

## Workspace agent and rooms

The dedicated workspace agent and General remain separate conversations. Their completed user and assistant messages use the same discussion-memory pipeline as ordinary rooms. PostgreSQL stores the original messages. The sync worker sends sourced discussion chunks to the configured MemoryCore service, and generation verifies recalled quotations against their original messages before using them. The workspace UUID and authenticated subject define memory scope; room and agent identities remain in source attribution.

An agent suggestion is unconfirmed discussion. It becomes formal context only through the existing confirmed extraction, manual save, or accepted proposal. Only discussions in the current context version are eligible; editing context invalidates older discussion recall while preserving the original chat history. MemoryCore indexes and recalls records; it does not run or schedule the agent.


## Workspace organization and panel authority

`MemoryBackend.workspaces` is an optional provider-neutral capability. MemoryCore enables it only with `PROJECT_ASSISTANT_MEMORY_ORGANIZATION_PROTOCOL=orca-workspace-v1`. Existing data-only backends and older Core deployments keep their existing contract.

Migration `012-workspace-memory.sql` enqueues existing Workspaces and captures project and member changes in the same business transaction. The worker reads complete desired snapshots, delivers them outside PostgreSQL transactions, and records acknowledged revisions, bounded failure reasons, attempts and retry time in `project_assistant.workspace_memory_sync`. Same-session advisory locks coordinate workers. A newer change cannot be acknowledged by an older snapshot. Startup resumes pending work, and a 30-second refresh reconciles account state and external metadata drift. Logout changes neither users nor memberships.

Workspace IDs remain `${teamPrefix}${projectId}`; Memory user IDs remain the trusted Auth subject; default Memory Agent IDs remain `project-assistant:${projectId}`. These are the IDs already attached to L0 records, source envelopes and bindings. Owner maps to Team admin, member maps to Team member. Account inactivity removes active grants without deleting memory or other Workspace relationships. Team and Agent ownership can follow an authoritative owner change. Existing private assets retain their original owner and visibility.

The default Agent is team-visible. Its automatic chat-memory asset remains private. The isolated panel connects through the Orca gateway, which checks the trusted account directory and current PostgreSQL membership on every request and again before releasing a response. All organization, ACL and data mutations through this gateway are denied. Panel roles cannot grant business access. L0 browsing forces the current caller's user namespace and validates persisted bindings and source visibility. It cannot read another member's private memory by submitting that member's user ID.

Shared Orca recall uses the current context's persisted source-author namespace while authorizing the current reader separately. Original source IDs and records stay unchanged, including when that author leaves. Confirmed context must match current bindings and exact sources. Discussion and message sources additionally require participation in the originating room before and after external I/O. `verifyMemoryRecords` repeats these checks during model-input assembly and final snapshot persistence. Removing the reader stops access immediately. Old context, unbound records and altered quotations are never accepted as shared memory.

Required server configuration for organization synchronization:

| Variable | Meaning |
| --- | --- |
| `PROJECT_ASSISTANT_MEMORY_ORGANIZATION_PROTOCOL` | `orca-workspace-v1`; requires the additive pinned Core overlay. |
| `PROJECT_ASSISTANT_AUTH_DIRECTORY_URL` | Trusted Supabase Auth base URL, including `/auth/v1` when accessed through its gateway. |
| `PROJECT_ASSISTANT_AUTH_DIRECTORY_API_KEY` | Server-only service-role credential for account status and profile lookup. Missing users and banned or deleted accounts are inactive. Directory failure denies access. |
| `PROJECT_ASSISTANT_MEMORY_PANEL_GATEWAY_KEY` | Separate server-only random credential of at least 32 characters. It must differ from the Core API key. Enables the read-only panel gateway. |
| `PROJECT_ASSISTANT_MEMORY_TEAM_PREFIX` | Optional existing Team prefix; defaults to `orca-project-assistant-`. Changing it changes identity bindings. |

The panel instance ID must equal the configured Memory service ID, and its gateway URL must end in `/internal/memory-panel` on this backend. This ID selects metadata within the already isolated deployment; it does not provide physical isolation. Core stays private. `GET <API_PREFIX>/memory-panel/session` accepts the existing Orca bearer session and returns only that user's normal-user panel login credential. This credential is sensitive and must not be logged. The panel does not receive Core or Auth administrator credentials.

Inspect `workspace_memory_sync` for recovery status, or invoke `workspaceMemory.runOnce(signal)` through the existing backend composition for a bounded retry. The same worker performs initial backfill and ongoing synchronization; there is no separate one-off writer.
