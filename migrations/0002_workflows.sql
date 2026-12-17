PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS workflows (
 id TEXT PRIMARY KEY,
 owner_uid TEXT NOT NULL REFERENCES user_profiles(uid) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 1000),
 definition_json TEXT NOT NULL CHECK(length(definition_json) <= 65536),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_workflows_owner_updated ON workflows(owner_uid,updated_at DESC);
CREATE TABLE IF NOT EXISTS workflow_executions (
 id TEXT PRIMARY KEY,
 workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
 owner_uid TEXT NOT NULL REFERENCES user_profiles(uid) ON DELETE CASCADE,
 status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
 input_json TEXT NOT NULL DEFAULT '{}',
 output_json TEXT,
 error_code TEXT,
 error_message TEXT,
 started_at TEXT,
 finished_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_owner ON workflow_executions(owner_uid,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_executions_workflow ON workflow_executions(workflow_id,created_at DESC);

CREATE TABLE IF NOT EXISTS workflow_node_runs (
 id TEXT PRIMARY KEY,
 execution_id TEXT NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
 node_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','skipped')),
 input_json TEXT NOT NULL DEFAULT '{}',
 output_json TEXT,
 error_message TEXT,
 started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 finished_at TEXT,
 UNIQUE(execution_id,node_id)
);
CREATE INDEX IF NOT EXISTS idx_workflow_node_runs_execution ON workflow_node_runs(execution_id);
