-- Lead in chiamata: un solo operatore alla volta. Il blocco scade da solo se la scheda di chiamata non lo rinnova.
CREATE TABLE lead_locks (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id   uuid NOT NULL,
  user_id   uuid NOT NULL,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, lead_id)
);
ALTER TABLE lead_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE lead_locks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON lead_locks
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
