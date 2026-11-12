# MemoryCore v3 adapter

`createMemoryCoreClient` implements the P00 `MemoryPort` and adds `health` and `reconcileWrite`. It uses the deployed `agentmemory/memory-core:1.0.0-beta.1` conversation API. No new SDK, database, queue, or framework memory is introduced.

The verified deployment has embedding disabled, provider `none`, no model and no embedding API key/base URL. **Semantic recall is not implemented or verified.** The default `recallMode: 'semantic'` returns `{ kind: 'degraded', reason: 'unsupported', records: [] }`. Only explicitly selecting `recallMode: 'keyword'` enables L0 keyword search. A successful keyword test does not satisfy A18.

## Configuration and identity

The factory takes trusted backend configuration: `url`, `apiKey`, `serviceId`, optional `teamPrefix`, `recallMode`, `timeoutMs` and `maxScanRecords`. HTTPS is accepted; plaintext HTTP is restricted to explicit loopback hosts for the development tunnel. Redirects, URL credentials, query strings and fragments are rejected. Errors never include response bodies, API keys or source content. A network error does not prove a mutation failed remotely.

The caller must authorize `MemoryScope` against the business database first. The adapter generates upstream scope rather than accepting caller-provided wire identifiers:

| Upstream field          | Mapping                                          |
| ----------------------- | ------------------------------------------------ |
| `team_id`               | configured prefix + project UUID                 |
| `user_id`               | authenticated subject UUID                       |
| `agent_id`              | `project-assistant:` + project UUID              |
| `session_id` for writes | `orca-memory:` + request UUID + `:` + generation |

Cross-session keyword reads omit `session_id`, retain all three scope identifiers, and validate every returned source against the requested subject/project. The service-wide key is never an end-user authorization mechanism.

## Sources, reconciliation and deletion

One L0 message stores a strictly validated `orca-project-memory-v1` JSON envelope containing scope, request ID, generation, the logical record and its sources/context versions. The returned `MemoryRecord.recordId` is the actual upstream L0 message ID. Unknown envelope fields, malformed sources and inconsistent available wire identifiers invalidate the entire recall. Upstream search omits scope/session fields in this version, so the stored envelope supplies provenance; it does not establish that a source version is still current. P07 must check current versions and tombstones against PostgreSQL before injection.

The entire envelope must fit the upstream 8192-character content limit. Oversize records return `unsupported` without truncation. Keyword queries accept 1–2048 characters and at most 100 results.

Before writing, the adapter reads the stable request session. Identical previously observed envelopes return all corresponding remote IDs; changed content under that session is rejected. `reconcileWrite` exposes this read without retrying a mutation. `not-observed` means nothing was observed now, not that a timed-out write can never complete. The upstream API generates new IDs for every add: concurrent or delayed writes can still duplicate. P07 must serialize per-project synchronization and reconcile duplicate bindings; this adapter does not claim atomic or exactly-once idempotency.

Deletion reads a bounded inventory, verifies **every** target's subject, project, source/version and generation, then groups target IDs by the original write session. Missing, malformed, foreign or newer-generation targets are rejected before any delete request. This is necessary because the deployed API requires the original session to delete an ID. A result count mismatch, network failure or timeout remains `unverifiable`; multiple session groups can be partially deleted. Repeating a completed deletion is not reported as another success if ownership cannot be established from the now-absent remote record. P07 retains the business tombstone and reconciles using the original write session.

Inventory reads are bounded by `maxScanRecords` (default and maximum 1000), 100 records per request. Exceeding the bound returns `unsupported`, not a partial success. An inconsistent or changing paginated inventory fails closed. The caller's abort signal bounds the overall operation; `timeoutMs` additionally bounds each request.

Only L0 record deletion is implemented. Derived atomic memories/summaries are not trusted or returned. Enabling semantic recall later requires a real embedding provider, provenance-capable retrieval and deletion/rebuild validation for derived layers; enabling a provider alone is insufficient.

## Real probe

After building the service, set these backend-only environment variables:

- `PROJECT_ASSISTANT_MEMORY_URL`
- `PROJECT_ASSISTANT_MEMORY_API_KEY`
- `PROJECT_ASSISTANT_MEMORY_SERVICE_ID`

Run `ORCA_BACKGROUND_LAUNCH=1 node scripts/real-memory.mjs --transport-only` from the service directory to verify the isolated transport path. The runner creates a random P04 team prefix and synthetic subject/project; it cleans only its own L0 records and checks they no longer appear in keyword search. It also checks the same isolated scope for L1 records, verifies every returned scope identifier, deletes only those records if present, and confirms L1 is empty at cleanup time. This does not prove future pipeline work or L2/L3 summaries cannot retain derived content. It checks serial replay/conflict, sources, cross-session reads, project/subject boundaries, invalid credentials, raw duplicate IDs and a real committed response deliberately discarded before the adapter receives it.

Without `--transport-only`, the script still exercises the transport but exits **1** with semantic recall `not-executed`; missing configuration also exits 1. Never interpret a transport-only pass as semantic integration. `test:real-memory` and its pre-build hook are registered by the integration owner.

The current upstream [v3 API reference](https://github.com/TencentCloud/TencentDB-Agent-Memory/blob/feat/server_team/MemoryCore/v3-api-memorycore-doc.md) is a discovery aid. The pinned deployment was probed separately: its search response shape and session-dependent deletion were measured rather than assumed from newer documentation.

## P07 durable synchronization and verified recall

P07 adds `createMemorySync`, `createMemorySyncWorker` and `createMemoryRecall`. They reuse the P04 client and P06 `context_sync_outbox`; context writes do not call MemoryCore or create a second outbox. The integration owner must register `005-project-memory.sql` after migrations 001–004 and grant the existing runtime role SELECT/INSERT/UPDATE on its three tables. No protocol, shared port, manifest, lockfile, global migration registry or service lifecycle is changed by this module.

The current contract requires every `MemorySource` to have a real `entryId`. This implementation indexes only committed context entries, including entries confirmed from a user message. It does **not** turn unconfirmed discussion, proposals, or assistant suggestions into formal facts, and it does not implement independent discussion recall. That needs a future source-contract/P06 extension and P08 integration. Keyword transport and a verified input fixture do not prove A18 semantic recall.

### Service wiring

Construct the existing MemoryCore adapter from backend configuration. Pass its exact instance to both factories:

```ts
const sync = createMemorySync({ pool, memory })
const recall = createMemoryRecall({ pool, memory })
const worker = createMemorySyncWorker({ pool, sync, issuer })
```

- `sync.syncProject({ identity, projectId, signal })` returns `Result<{ kind: 'busy' } | { kind: 'processed', processed, status }>`. It is also useful for an explicit scoped retry. `processed` counts binding checkpoints, not remote calls or guaranteed physical deletions.
- `sync.status({ identity, projectId })` returns `Result` with current context version and `kind: 'pending' | 'degraded' | 'synced'`. Degraded state includes a bounded reason; `cleanup` separately reports obsolete bindings as pending, degraded, or `clear-at-last-check`. A synced L0 index says nothing about semantic capability.
- `worker.run(serviceAbortSignal)` starts polling only when explicitly invoked. `runOnce(signal)` exposes a bounded pass with per-project `Result` reports for lifecycle/telemetry integration. Defaults: 1-second polling and 10 projects per pass. It discovers committed outbox rows itself, ignores archived/revoked scopes, and reconstructs worker identity only from trusted configured issuer and persisted membership. Multiple workers compete through database claims.
- `recall.query({ identity, projectId, text, limit, signal })` returns `Result<MemoryRecall>`. After a successful Result, pass the complete `MemoryRecall` into P06 `assemble`, including its degraded marker. Handle authorization/cancellation errors as errors. Never replace these with an empty successful recall. The final P06 snapshot version recheck remains necessary after recall.

Default synchronization limits are 60-second claims, 10-second request signals, 100 bindings per project/pass, retry backoff starting at 1 second and capped at 60 seconds, and 60-second remote reconciliation. Configure these with `createMemorySync({ ..., config: { leaseMs, requestTimeoutMs, maxRecordsPerRun, retryDelayMs, recheckDelayMs } })`. Request timeout must be less than half the claim lifetime. The supplied P04 adapter honors cancellation; replacement transports must honor the request signal as well. The worker never holds a PostgreSQL transaction during remote calls.

### Ordering and recovery

Each project has one database lease with a monotonically increasing generation. Short claim-checked transactions lock the project before the claim row, renew before remote operations, and recheck expiry before committing binding state. A displaced or expired worker cannot acknowledge a write or release its successor's claim. Its remote operation may still finish: remote success does not grant local authority.

Preparing sources captures the latest immutable context and its existing outbox event. Previously untouched obsolete versions are coalesced into that current snapshot; original context and outbox history remain intact. Each entry/version receives one stable request UUID and stored payload, created atomically with the consumed-version marker. Retries use that payload and P04 session reconciliation, never a fresh request ID. All observed duplicate IDs bind to one logical entry; recall returns it once.

Obsolete bindings are processed before new writes. Failed cleanup delays new indexing, so repeated edits cannot keep adding new versions while an upstream inventory is already failing. Formal background remains saved and available independently. Remote response loss stays unverifiable until a subsequent session read observes the write or deletion. A missing record only describes that observation: retired bindings remain scheduled for reconciliation and cleanup if a displaced worker or delayed remote write appears later. This does not claim exactly-once delivery or permanent physical erasure from MemoryCore's derived layers.

The current business context is always the immediate deletion/version boundary. Recall checks membership before the remote query and again afterward, compares the current version, requires a persisted remote-ID binding, checks exact body and source provenance, and revalidates message-source visibility. Unknown records, mismatched bodies, foreign scopes, old versions and unbound/mixed-source summaries invalidate the whole recall. There is no local vector search or fallback that bypasses this boundary. Restoring old context creates a new version and new bindings.

### Verification boundary

`memory-sync.postgres.test.ts`, `memory-recall.postgres.test.ts` and `memory-sync-worker.postgres.test.ts` run migrations 001–005 in independent PostgreSQL databases with the existing non-owner runtime-role fixture. The HTTP side uses the real P04 adapter against its loopback MemoryCore fixture. Tests cover lost responses, duplicate bindings, deletion followed by late worker writes, lease takeover and rollback, bounded retries, cross-project/account isolation, delayed recall across an edit, revocation, worker discovery, old-database upgrade, and P06 input assembly in a new conversation.

These are local persistence/transport tests. Real MemoryCore semantic recall, derived-memory deletion/rebuild, unconfirmed discussion recall, real GLM responses, production lifecycle wiring, desktop integration and full A18/A19 acceptance remain unexecuted. The deployed embedding-disabled instance must remain reported as unsupported; no shared instance setting is changed here.
