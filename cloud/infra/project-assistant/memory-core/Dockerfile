FROM agentmemory/memory-core@sha256:97980abcb278659c0f1a1a6a4bb17a20f2e4f55388071d35b317d8133dc60bbc
COPY apply-router-patch.mjs router-patch.json LICENSE.upstream /app/orca-patch/
RUN node /app/orca-patch/apply-router-patch.mjs
COPY orca-semantic.ts /app/src/gateway/orca-semantic.ts
COPY verify-vector-store.mjs /app/orca-patch/verify-vector-store.mjs
