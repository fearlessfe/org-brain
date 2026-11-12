CREATE TABLE project_assistant.memory_sync_claims (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  owner uuid NOT NULL,
  generation bigint NOT NULL CHECK (generation BETWEEN 1 AND 9007199254740991),
  lease_until timestamptz NOT NULL
);

CREATE TABLE project_assistant.memory_sync_versions (
  outbox_id uuid PRIMARY KEY REFERENCES project_assistant.context_sync_outbox(id),
  project_id uuid NOT NULL,
  subject uuid NOT NULL,
  context_version bigint NOT NULL,
  entry_count integer NOT NULL CHECK (entry_count BETWEEN 0 AND 500),
  UNIQUE (project_id, subject, context_version),
  FOREIGN KEY (project_id, context_version) REFERENCES project_assistant.context_versions(project_id, version),
  FOREIGN KEY (project_id, subject) REFERENCES project_assistant.project_members(project_id, subject)
);

CREATE TABLE project_assistant.memory_bindings (
  id uuid PRIMARY KEY,
  outbox_id uuid NOT NULL REFERENCES project_assistant.memory_sync_versions(outbox_id),
  project_id uuid NOT NULL,
  subject uuid NOT NULL,
  context_version bigint NOT NULL,
  entry_id uuid NOT NULL,
  record jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'synced', 'unverifiable', 'retired')),
  remote_ids text[] NOT NULL DEFAULT '{}',
  failure_reason text CHECK (failure_reason IN ('unverified', 'unsupported', 'unavailable', 'timeout', 'invalid-source')),
  attempts bigint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 9007199254740991),
  checked_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT '-infinity',
  UNIQUE (project_id, subject, context_version, entry_id),
  FOREIGN KEY (project_id, subject, context_version)
    REFERENCES project_assistant.memory_sync_versions(project_id, subject, context_version),
  CHECK (record->>'recordId' = id::text),
  CHECK (jsonb_array_length(record->'sources') = 1),
  CHECK (record->'sources'->0->>'subject' = subject::text),
  CHECK (record->'sources'->0->>'projectId' = project_id::text),
  CHECK (record->'sources'->0->>'entryId' = entry_id::text),
  CHECK ((record->'sources'->0->>'contextVersion')::bigint = context_version),
  CHECK (state <> 'synced' OR cardinality(remote_ids) > 0),
  CHECK (state <> 'retired' OR cardinality(remote_ids) = 0)
);
CREATE INDEX memory_bindings_due ON project_assistant.memory_bindings(project_id, next_attempt_at, context_version);
CREATE INDEX memory_bindings_remote_ids ON project_assistant.memory_bindings USING gin(remote_ids);
