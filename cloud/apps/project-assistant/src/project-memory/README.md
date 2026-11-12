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
