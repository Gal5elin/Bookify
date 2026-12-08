CREATE TABLE providers (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL,
  name VARCHAR(200) NOT NULL,
  description VARCHAR(2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX providers_user_id_idx ON providers(user_id);
CREATE TABLE provider_contacts (
  id UUID PRIMARY KEY,
  provider_id UUID NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  type VARCHAR(10) NOT NULL CHECK (type IN ('email', 'phone', 'web')),
  value VARCHAR(254) NOT NULL
);
CREATE INDEX provider_contacts_provider_id_idx ON provider_contacts(provider_id);
