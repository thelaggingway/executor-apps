-- Bounded worker ownership. A claim or resume grants a deadline and progress renews it.
-- Silence past the deadline only makes the attempt inspectable: nothing here reassigns
-- work, relaunches a worker or confirms a remote stop.
ALTER TABLE tasks ADD COLUMN progress_evidence TEXT;
ALTER TABLE tasks ADD COLUMN progress_at INTEGER;
ALTER TABLE tasks ADD COLUMN progress_deadline INTEGER;

CREATE INDEX tasks_progress_deadline ON tasks (status, progress_deadline);

-- Existing in-progress attempts predate deadlines. Bound them from their last local
-- update so they surface for inspection instead of staying invisible forever.
UPDATE tasks SET progress_deadline = updated_at + 900000
WHERE status = 'in_progress' AND progress_deadline IS NULL;
