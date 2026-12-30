# TencentDB-Agent-Memory

Deploy the published `agentmemory/memory-core`, `memory-hub` and `memory-proxy` images at the digests in `compose.fragment.yaml`. There are no source patches, builds or replacement entrypoints. The Proxy also mounts a read-only Node.js configuration check.

Core stays on a private Docker network without a gateway bearer key because the standard Proxy authenticates users through Core using normal user keys. Do not publish Core's port. Initialize the administrator once through `/v3/internal/meta/user/init-admin`, then configure the cloud service's `PROJECT_ASSISTANT_TENCENT_ADMIN_USER_KEY` and a stable encryption seed. User keys returned by the standard user creation API are encrypted in PostgreSQL.

Mount a private Core YAML/JSON config at `ORCA_TENCENT_CORE_CONFIG` and a Proxy config at `ORCA_TENCENT_PROXY_CONFIG`. The Proxy image runs as UID 10001, GID 999: its configuration must be readable and its data volume writable by that user. Check the effective storage backend after startup; a health response alone does not prove persistent storage.

Enable `auth`, `sessionInit.headerAutoSelect` and the `skill`/`tdai-memory` extractors. Keep the following settings in the private Proxy configuration. The stock Proxy inserts scene summaries and profiles after the application checks visibility. Those summaries can retain withdrawn material, so every read must go through the application's authorized tools.

```yaml
tdai:
  enabled: true
  memory:
    enabled: true
    writeL0: true
    inject: false
    recallL1: false
    injectL2L3: false
```

Deploy `verify-proxy-config.cjs` alongside the Compose fragment and use the parent `compose.yaml`. Recreate the Proxy when upgrading so it receives the new mount and `NODE_OPTIONS`. Node loads the check before the Proxy starts and on each health check. Startup fails if any of the three injection flags is missing or differs from boolean `false`, or if the configuration cannot be read. Replace the configuration and recreate the container together. A health check alone cannot stop an already running process.

Confirm that the Proxy is healthy after each change. Preserve the remaining private settings. `coreSkill.serviceToken` and `tdai.apiKey` are empty. Both endpoints point at private Core. Set `sessionInit.headerAutoSelect.onMismatch` to `form`, not the unsupported value `error`. Configure persistent SQLite Proxy storage in `/data/proxy`. For a privately supplied model, assign `claude-code` to an official `custom_unified` upstream group through Hub or `/v3/meta/instance-upstream/groups/*`; use the same Anthropic-compatible URL and server API key as the cloud agent. This selects the official self-paid upstream path and skips platform credit reporting.

Cloud answers and their token counts use `/claude-code/default/v1/messages` and `/messages/count_tokens`. The adapter supplies the standard user key and conversation/team/agent/task headers. Read tools use the registered session and official user key; the model cannot choose another workspace or service endpoint. Each workspace shares one Team, Agent and Task; each room has a separate session. The shared Task allows official L1 recall across rooms without removing the workspace boundary. Structured context extraction and history checkpoint models call the model upstream directly so their internal JSON is not recorded as user conversation.

The official Proxy owns memory capture and extraction. The model can request recall through read tools. The cloud agent registers three standard read APIs (`atomic/search`, `conversation/search`, `scenario/read`) through the official Proxy memory bridge; it does not implement retrieval or storage. Orca does not maintain a second memory engine, mirror conversations to Core, run its own recall algorithm, or patch official HTTP routes. Business snapshots describe the input before the Proxy; they do not claim to contain the final memory-enriched request. Connection status is not an indexing or extraction guarantee.

The deployed default uses official BM25 retrieval with `embedding.provider: none`. Embedding-based semantic recall is not advertised. A supported OpenAI-compatible embedding endpoint can be configured directly in Core later. Ark's multimodal endpoint requires a different request shape and is not configured through a custom bridge.

The previous custom wiki/repository synchronization and memory panel gateway are retired. Manage optional assets in the official Hub. Business message withdrawal, room deletion and context changes do not themselves erase memory captured by the official service; use the official memory lifecycle operations when memory deletion is needed.

For acceptance, complete a cloud answer, read the resulting conversation from Core, then ask a new room in the same workspace about the prior fact. Clear saved project context first and confirm the new turn snapshot has empty history. Verify the tool calls and the original answer. Withdraw the source, then repeat the question in another empty room while Core still contains the fact. Check that neither the authorized tool results nor the answer reveal it. Do not infer successful capture or recall from `/health` or an identity mapping alone.

## Connecting a repository from the workspace agent

Apply migration 022 and grant the runtime role SELECT, INSERT and UPDATE on
`project_assistant.code_graph_bindings`. The official Hub image serves the panel on
port 8125 alongside Knowledge on port 8424. The cloud service derives that internal
panel address for the standard deployment. Set `PROJECT_ASSISTANT_TENCENT_PANEL_URL`
to the panel origin if the deployment uses a different address or port.

In the workspace agent chat, the workspace owner can ask “Connect
https://git.example.com/team/project.git on branch main”. The agent queues the
request. The cloud worker resumes queued work after restart, registers the
repository in Hub, waits for indexing, then allocates the graph and verifies that
the workspace agent can see it. Ask the agent to list repositories for the current
status. A failed index can be retried by requesting the same repository and branch
after correcting repository access. Code questions use Hub's explore API with the
current user's key and the workspace agent's current assignments, including graphs
assigned through Hub. A private repository can use an SSH deploy key: ask the agent
for the Hub public key, grant that key read access in the Git host, then connect
the repository's SSH URL and branch.
