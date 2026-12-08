CREATE TABLE bookings (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL,
  service_id UUID NOT NULL,
  slot_id UUID NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'failed', 'cancelled')),
  note VARCHAR(2000),
  notification_status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending', 'sent', 'failed', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX bookings_user_created_idx ON bookings(user_id, created_at DESC);
CREATE INDEX bookings_slot_id_idx ON bookings(slot_id);
