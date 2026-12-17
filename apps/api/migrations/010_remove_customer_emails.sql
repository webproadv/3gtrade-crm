-- Il CRM non invia più email ai clienti né email automatiche dai workflow.
-- Restano solo i riepiloghi appuntamenti agli agenti (agent_digest).
UPDATE workflows
   SET actions = COALESCE((SELECT jsonb_agg(a) FROM jsonb_array_elements(actions) a WHERE a->>'type' <> 'send_email'), '[]'::jsonb),
       updated_at = now()
 WHERE actions @> '[{"type":"send_email"}]'::jsonb;
DELETE FROM workflows WHERE jsonb_array_length(actions) = 0;
UPDATE record_emails SET status = 'discarded' WHERE status IN ('draft', 'queued', 'failed');
