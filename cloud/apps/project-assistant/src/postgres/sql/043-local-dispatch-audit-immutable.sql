CREATE TRIGGER local_dispatch_audit_events_immutable
  BEFORE UPDATE OR DELETE ON project_assistant.local_dispatch_audit_events
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
