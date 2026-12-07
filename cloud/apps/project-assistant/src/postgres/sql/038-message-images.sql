CREATE TABLE project_assistant.message_images (
  id uuid PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES project_assistant.messages(id),
  position integer NOT NULL CHECK (position >= 0 AND position < 4),
  media_type text NOT NULL CHECK (media_type IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp')),
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 3500000),
  data bytea NOT NULL CHECK (octet_length(data) = byte_size),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (message_id, position)
);
CREATE INDEX message_images_message ON project_assistant.message_images(message_id, position);
CREATE TRIGGER committed_message_image_immutable BEFORE UPDATE ON project_assistant.message_images
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_message_history();
ALTER TABLE project_assistant.final_model_requests
  DROP CONSTRAINT IF EXISTS final_model_requests_request_body_check;
ALTER TABLE project_assistant.final_model_requests
  ADD CONSTRAINT final_model_requests_request_body_check CHECK (octet_length(request_body) <= 24000000);
