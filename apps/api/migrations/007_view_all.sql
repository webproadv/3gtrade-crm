-- "Vede tutti i record" per modulo: il profilo ignora la gerarchia dei ruoli per quel modulo
-- (usato dal Centralino, che deve vedere tutti i lead e tutte le agende).
ALTER TABLE profile_module_permissions ADD COLUMN can_view_all boolean NOT NULL DEFAULT false;
