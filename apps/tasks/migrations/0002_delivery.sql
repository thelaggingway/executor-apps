ALTER TABLE tasks ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN origin_thread_id TEXT;
ALTER TABLE tasks ADD COLUMN intent TEXT;
ALTER TABLE tasks ADD COLUMN route TEXT;
ALTER TABLE tasks ADD COLUMN review TEXT;

CREATE TABLE deliveries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  attempt INTEGER NOT NULL,
  kind TEXT NOT NULL,
  recipient TEXT NOT NULL,
  thread_id TEXT,
  summary TEXT NOT NULL,
  task_status TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  acknowledged_at INTEGER
);
CREATE INDEX delivery_inbox ON deliveries(recipient,seq);
CREATE INDEX delivery_recovery ON deliveries(state,updated_at);
CREATE INDEX delivery_history ON deliveries(task_id,attempt);

-- Preserve historical results for polling only. Never replay an old assignment.
INSERT INTO deliveries(token,task_id,attempt,kind,recipient,summary,task_status,state,created_at,updated_at)
SELECT 'legacy-' || id,id,1,CASE status WHEN 'blocked' THEN 'blocked' ELSE 'completed' END,
       COALESCE(callback_to,created_by),COALESCE(result_summary,''),status,'historical',updated_at,updated_at
FROM tasks WHERE status IN ('blocked','done','failed') ORDER BY updated_at,id;

CREATE TABLE usage_pools (
  name TEXT PRIMARY KEY NOT NULL, remaining REAL NOT NULL CHECK(remaining >= 0),
  units TEXT NOT NULL, observed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  resets_at INTEGER
);
CREATE TABLE inbound_receipts (
  source TEXT NOT NULL, event_id TEXT NOT NULL, task_id TEXT NOT NULL,
  PRIMARY KEY(source,event_id)
);
