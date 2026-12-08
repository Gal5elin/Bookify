CREATE TABLE slots (
  id UUID PRIMARY KEY,
  service_id UUID NOT NULL,
  provider_id UUID NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'blocked', 'reserved')),
  booking_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (starts_at < ends_at),
  CHECK ((status = 'reserved' AND booking_id IS NOT NULL) OR (status <> 'reserved' AND booking_id IS NULL))
);
CREATE INDEX slots_provider_starts_idx ON slots(provider_id, starts_at);
CREATE INDEX slots_service_id_idx ON slots(service_id);
