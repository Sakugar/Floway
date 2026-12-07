-- Store cluster membership directly on ordinary upstream rows so any
-- non-cluster upstream kind can participate in a load-balance cluster.
-- Two-column invariant ((cluster_id IS NULL) === (cluster_weight IS NULL))
-- is enforced by the repository layer because SQLite ADD COLUMN cannot add a
-- cross-column CHECK constraint.

ALTER TABLE upstreams ADD COLUMN cluster_id TEXT NULL;
ALTER TABLE upstreams ADD COLUMN cluster_weight INTEGER NULL
  CHECK (cluster_weight IS NULL OR (typeof(cluster_weight) = 'integer' AND cluster_weight >= 0));

CREATE INDEX idx_upstreams_cluster_id ON upstreams (cluster_id) WHERE cluster_id IS NOT NULL;
