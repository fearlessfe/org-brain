FROM agentmemory/memory-core@sha256:97980abcb278659c0f1a1a6a4bb17a20f2e4f55388071d35b317d8133dc60bbc
COPY apply-router-patch.mjs router-patch.json LICENSE.upstream /app/orca-patch/
RUN node /app/orca-patch/apply-router-patch.mjs
COPY orca-semantic.ts /app/src/gateway/orca-semantic.ts
COPY verify-vector-store.mjs /app/orca-patch/verify-vector-store.mjs
COPY apply-workspace-patch.mjs workspace-patch.json owner-patch.json /app/orca-patch/
RUN node /app/orca-patch/apply-workspace-patch.mjs
COPY orca-workspace.ts /app/src/gateway/orca-workspace.ts
COPY verify-workspace-store.mjs /app/orca-patch/verify-workspace-store.mjs
COPY apply-history-patch.mjs history-patch.json /app/orca-patch/
RUN node /app/orca-patch/apply-history-patch.mjs
COPY orca-history.ts /app/src/gateway/orca-history.ts
COPY verify-history-store.mjs /app/orca-patch/verify-history-store.mjs
