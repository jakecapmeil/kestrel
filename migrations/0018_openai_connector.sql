CREATE TABLE openai_clients (
  id TEXT PRIMARY KEY,
  redirects TEXT NOT NULL UNIQUE
);

CREATE TABLE openai_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES openai_clients(id),
  resource TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  state TEXT,
  challenge TEXT,
  person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
  code_hash TEXT UNIQUE,
  access_hash TEXT UNIQUE,
  refresh_hash TEXT UNIQUE,
  access_expires_at INTEGER,
  expires_at INTEGER NOT NULL
);

CREATE INDEX openai_grants_person ON openai_grants(person_id);
CREATE INDEX openai_grants_expires ON openai_grants(expires_at);
