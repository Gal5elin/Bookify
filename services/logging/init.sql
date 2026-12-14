CREATE TABLE logs (
  id UUID PRIMARY KEY,
  logged_at TIMESTAMPTZ NOT NULL,
  level VARCHAR(5) NOT NULL CHECK (level IN ('INFO', 'WARN', 'ERROR')),
  url VARCHAR(2000),
  correlation_id VARCHAR(100),
  service VARCHAR(100) NOT NULL,
  message TEXT NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX logs_logged_at_idx ON logs(logged_at);
CREATE INDEX logs_correlation_id_idx ON logs(correlation_id);
