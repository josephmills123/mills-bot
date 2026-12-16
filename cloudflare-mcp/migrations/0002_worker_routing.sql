ALTER TABLE tasks ADD COLUMN assigned_worker TEXT NOT NULL DEFAULT 'both';
ALTER TABLE tasks ADD COLUMN worker TEXT;
CREATE INDEX IF NOT EXISTS idx_tasks_assignment_status ON tasks(assigned_worker, status, created_at);
