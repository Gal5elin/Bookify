CREATE TABLE services (
  id UUID PRIMARY KEY,
  provider_id UUID NOT NULL,
  name VARCHAR(200) NOT NULL,
  price NUMERIC(10,2) NOT NULL CHECK (price > 0),
  duration INTEGER NOT NULL CHECK (duration > 0 AND duration <= 1440),
  image_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX services_provider_id_idx ON services(provider_id);
