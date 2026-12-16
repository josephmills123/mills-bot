-- Adds a per-process lease owner so concurrent controller/worker sessions cannot overwrite each other's checkpoints.
ALTER TABLE tasks ADD COLUMN worker_id TEXT;
