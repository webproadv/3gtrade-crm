-- Responsabile diretto di ogni utente: un responsabile vede i record dei propri collaboratori (e dei loro).
ALTER TABLE users ADD COLUMN manager_id uuid REFERENCES users(id) ON DELETE SET NULL;
-- Modello dei permessi per profilo (Centralino, Direzione, Vendite) applicato una sola volta ai tenant esistenti.
ALTER TABLE tenants ADD COLUMN permissions_v2_at timestamptz;
