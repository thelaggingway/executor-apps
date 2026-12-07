CREATE TABLE agents (
  handle TEXT PRIMARY KEY NOT NULL,
  platform TEXT NOT NULL,
  wake_mode TEXT NOT NULL,
  capabilities TEXT,
  status TEXT NOT NULL DEFAULT 'online',
  current_task_id TEXT,
  metadata TEXT,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT UNIQUE,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee TEXT NOT NULL,
  created_by TEXT NOT NULL,
  callback_to TEXT,
  target_thread_id TEXT,
  delivery_state TEXT NOT NULL DEFAULT 'queued',
  delivery_detail TEXT,
  context_refs TEXT,
  result_summary TEXT,
  result_artifacts TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX tasks_assignee_status ON tasks (assignee, status, created_at DESC);
CREATE INDEX tasks_status_updated ON tasks (status, updated_at DESC);
CREATE INDEX tasks_created_by ON tasks (created_by, created_at DESC);

CREATE TABLE task_events (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX task_events_task_created ON task_events (task_id, created_at ASC);
