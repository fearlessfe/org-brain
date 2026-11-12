CREATE TABLE project_assistant.context_proposals (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  turn_id uuid NOT NULL UNIQUE REFERENCES project_assistant.turns(id),
  message_id uuid NOT NULL REFERENCES project_assistant.messages(id),
  base_version bigint NOT NULL CHECK (base_version BETWEEN 0 AND 9007199254740991),
  patch jsonb NOT NULL CHECK (jsonb_typeof(patch) = 'array'),
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'conflicted')),
  position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  FOREIGN KEY (project_id, base_version) REFERENCES project_assistant.context_versions(project_id, version)
);
CREATE INDEX context_proposals_project_position ON project_assistant.context_proposals(project_id, position);
