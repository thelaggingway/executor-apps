-- Human-gated approval continuity. Records the pending step and its scope; never stores
-- credentials, protected input values, or anything that could be replayed as authority.

CREATE TABLE task_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  assignee TEXT NOT NULL,
  step TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  input_fingerprint TEXT,
  scope TEXT NOT NULL,
  grant_ref TEXT,
  request_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  resuming_by TEXT,
  resume_claimed_at INTEGER,
  decision_actor TEXT,
  decision_note TEXT,
  decided_at INTEGER,
  outcome TEXT,
  expires_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX task_approvals_one_pending ON task_approvals (task_id, attempt) WHERE state = 'pending';
CREATE INDEX task_approvals_task ON task_approvals (task_id, attempt, created_at DESC);
CREATE INDEX task_approvals_state_expiry ON task_approvals (state, expires_at ASC);

CREATE TABLE task_approval_events (
  id TEXT PRIMARY KEY NOT NULL,
  approval_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX task_approval_events_approval ON task_approval_events (approval_id, created_at ASC);
