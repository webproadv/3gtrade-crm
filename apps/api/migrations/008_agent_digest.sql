-- Riepilogo serale degli appuntamenti inviato agli agenti: una riga per agente e giorno, così non parte due volte.
CREATE TABLE agent_digest_log (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  agent_id  uuid NOT NULL,               -- record del modulo Agents
  for_date  date NOT NULL,               -- giorno degli appuntamenti (fuso Europe/Rome)
  status    text NOT NULL,               -- sent | skipped | failed
  attempts  integer NOT NULL DEFAULT 0,
  error     text,
  sent_at   timestamptz,
  PRIMARY KEY (tenant_id, agent_id, for_date)
);
ALTER TABLE agent_digest_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_digest_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON agent_digest_log
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
