CREATE SCHEMA IF NOT EXISTS tinduh;

CREATE TABLE tinduh.words (
  id text PRIMARY KEY CHECK (octet_length(id) BETWEEN 1 AND 1024),
  normalized_word text NOT NULL UNIQUE CHECK (octet_length(normalized_word) BETWEEN 1 AND 1024),
  word text NOT NULL,
  ipa text NOT NULL DEFAULT '',
  cefr text CHECK (cefr IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')),
  sources text[] NOT NULL CHECK (cardinality(sources) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tinduh.word_senses (
  word_id text NOT NULL REFERENCES tinduh.words(id),
  sense_key text NOT NULL CHECK (octet_length(sense_key) BETWEEN 1 AND 1024),
  position integer NOT NULL CHECK (position >= 0),
  pos text NOT NULL,
  synonyms text[] NOT NULL,
  definition text NOT NULL,
  meaning text NOT NULL,
  example text NOT NULL,
  translation text NOT NULL,
  example_source text,
  example_type text CHECK (example_type IN ('verified_quote', 'inspired', 'original')),
  PRIMARY KEY (word_id, sense_key)
);
CREATE INDEX word_senses_order ON tinduh.word_senses (word_id, position);

CREATE TABLE tinduh.word_progress (
  word_id text PRIMARY KEY REFERENCES tinduh.words(id),
  prestige_number integer NOT NULL CHECK (prestige_number >= 1),
  status text NOT NULL CHECK (status IN ('UNSEEN','NOPE','DOPE')),
  last_seen_at timestamptz,
  last_answered_round integer CHECK (last_answered_round >= 1)
);
CREATE INDEX word_progress_order ON tinduh.word_progress (last_seen_at NULLS FIRST, word_id);

CREATE TABLE tinduh.study_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  checkpoint_revision integer NOT NULL DEFAULT 0 CHECK (checkpoint_revision BETWEEN 0 AND revision),
  checkpoint jsonb,
  audio_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO tinduh.study_state (singleton) VALUES (true);

CREATE TABLE tinduh.prestige_stamps (
  prestige_number integer PRIMARY KEY CHECK (prestige_number >= 1),
  completed_at timestamptz NOT NULL,
  word_count integer NOT NULL CHECK (word_count > 0)
);

CREATE TABLE tinduh.request_receipts (
  id uuid PRIMARY KEY,
  fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
  revision integer NOT NULL UNIQUE,
  happened_at timestamptz NOT NULL,
  command jsonb,
  outcome jsonb
);
CREATE INDEX request_receipts_replay ON tinduh.request_receipts (revision) WHERE command IS NOT NULL;

CREATE TABLE tinduh.owner_sessions (
  token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),
  owner_id text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX owner_sessions_expiry ON tinduh.owner_sessions (expires_at);
