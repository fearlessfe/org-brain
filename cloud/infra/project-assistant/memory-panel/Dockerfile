FROM agentmemory/memory-hub@sha256:ac144f03b4acf1526335e2199b067ce65fc0f623094e34735a78e477f2105b46
COPY apply-panel-patch.mjs /app/orca-patch/apply-panel-patch.mjs
RUN node /app/orca-patch/apply-panel-patch.mjs
WORKDIR /app/panel
ENV PORT=8125 KNOWLEDGE_LLM_BINDING_SYNC=false
ENTRYPOINT ["node", "dist/index.js"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8125)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
