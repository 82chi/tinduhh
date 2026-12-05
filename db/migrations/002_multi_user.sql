DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tinduh_runtime') THEN
    CREATE ROLE tinduh_runtime NOLOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

CREATE TABLE tinduh.app_users (
  user_id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email))),
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  verified_at timestamptz,
  suspended_at timestamptz,
  CHECK (role = 'owner' OR verified_at IS NOT NULL),
  CHECK (role <> 'owner' OR suspended_at IS NULL)
);
CREATE UNIQUE INDEX app_single_owner ON tinduh.app_users (role) WHERE role = 'owner';

CREATE TABLE tinduh.user_study_state (
  user_id uuid PRIMARY KEY REFERENCES tinduh.app_users,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  checkpoint_revision integer NOT NULL DEFAULT 0 CHECK (checkpoint_revision BETWEEN 0 AND revision),
  checkpoint jsonb,
  audio_enabled boolean NOT NULL DEFAULT true,
  catalog_revision integer NOT NULL DEFAULT 0 CHECK (catalog_revision >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tinduh.user_word_progress (
  user_id uuid NOT NULL REFERENCES tinduh.app_users,
  word_id text NOT NULL REFERENCES tinduh.words,
  prestige_number integer NOT NULL CHECK (prestige_number >= 1),
  status text NOT NULL CHECK (status IN ('UNSEEN','NOPE','DOPE')),
  last_seen_at timestamptz,
  last_answered_round integer CHECK (last_answered_round >= 1),
  PRIMARY KEY (user_id, word_id)
);
CREATE INDEX user_word_progress_order ON tinduh.user_word_progress (user_id, last_seen_at NULLS FIRST, word_id);
CREATE TABLE tinduh.user_prestige_stamps (
  user_id uuid NOT NULL REFERENCES tinduh.app_users,
  prestige_number integer NOT NULL CHECK (prestige_number >= 1),
  completed_at timestamptz NOT NULL,
  word_count integer NOT NULL CHECK (word_count > 0),
  PRIMARY KEY (user_id, prestige_number)
);
CREATE TABLE tinduh.user_request_receipts (
  user_id uuid NOT NULL REFERENCES tinduh.app_users,
  id uuid NOT NULL,
  fingerprint text NOT NULL CHECK (length(fingerprint) = 64),
  revision integer NOT NULL,
  happened_at timestamptz NOT NULL,
  command jsonb,
  outcome jsonb,
  PRIMARY KEY (user_id, id),
  UNIQUE (user_id, revision)
);
CREATE INDEX user_request_receipts_replay ON tinduh.user_request_receipts (user_id, revision) WHERE command IS NOT NULL;

CREATE TABLE tinduh.app_sessions (
  token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),
  user_id uuid NOT NULL REFERENCES tinduh.app_users,
  credential_version text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX app_sessions_account ON tinduh.app_sessions (user_id, expires_at);
CREATE TABLE tinduh.invitations (
  token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),
  email text NOT NULL CHECK (email = lower(btrim(email))),
  issued_by uuid NOT NULL REFERENCES tinduh.app_users,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '72 hours'),
  revoked_at timestamptz,
  consumed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours')
);
CREATE INDEX invitations_email ON tinduh.invitations (email, expires_at);
CREATE TABLE tinduh.catalog_batches (
  revision integer PRIMARY KEY CHECK (revision > 0),
  added_ids text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tinduh.auth_rate_limits (
  bucket text NOT NULL,
  subject_hash text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL,
  PRIMARY KEY (bucket, subject_hash, window_start)
);

CREATE FUNCTION tinduh.actor_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT nullif(current_setting('tinduh.user_id', true), '')::uuid $$;
CREATE FUNCTION tinduh.actor_is_owner() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT EXISTS (SELECT FROM tinduh.app_users WHERE user_id = tinduh.actor_id() AND role = 'owner' AND suspended_at IS NULL) $$;

-- Only the verified session path sets actor_id, and only within a transaction.
ALTER TABLE tinduh.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.app_users FORCE ROW LEVEL SECURITY;
CREATE POLICY read_self ON tinduh.app_users FOR SELECT TO tinduh_runtime USING (user_id = tinduh.actor_id());
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['user_study_state','user_word_progress','user_prestige_stamps','user_request_receipts'] LOOP
    EXECUTE format('ALTER TABLE tinduh.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE tinduh.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY account_rows ON tinduh.%I FOR ALL TO tinduh_runtime USING (user_id = tinduh.actor_id()) WITH CHECK (user_id = tinduh.actor_id())', table_name);
  END LOOP;
END $$;
ALTER TABLE tinduh.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.app_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE tinduh.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.auth_rate_limits FORCE ROW LEVEL SECURITY;
ALTER TABLE tinduh.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_invites ON tinduh.invitations FOR ALL TO tinduh_runtime USING (issued_by = tinduh.actor_id() AND tinduh.actor_is_owner()) WITH CHECK (issued_by = tinduh.actor_id() AND tinduh.actor_is_owner());

ALTER TABLE tinduh.words ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.word_senses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.catalog_batches ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['words','word_senses','catalog_batches'] LOOP
    EXECUTE format('CREATE POLICY catalog_read ON tinduh.%I FOR SELECT TO tinduh_runtime USING (tinduh.actor_id() IS NOT NULL)', table_name);
    EXECUTE format('CREATE POLICY catalog_write ON tinduh.%I FOR ALL TO tinduh_runtime USING (tinduh.actor_is_owner()) WITH CHECK (tinduh.actor_is_owner())', table_name);
  END LOOP;
END $$;

CREATE FUNCTION tinduh.credential_version(subject uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT md5(a.password) FROM neon_auth.account a WHERE a."userId" = subject AND a."providerId" = 'credential' AND a.password IS NOT NULL $$;

CREATE FUNCTION tinduh.active_session(p_hash text) RETURNS TABLE(user_id uuid, role text, email text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT u.user_id, u.role, u.email FROM tinduh.app_sessions s JOIN tinduh.app_users u USING (user_id)
      JOIN neon_auth."user" n ON n.id = u.user_id
      WHERE s.token_hash = p_hash AND s.expires_at > now() AND u.suspended_at IS NULL AND n.banned IS NOT TRUE
        AND s.credential_version = tinduh.credential_version(u.user_id)
      FOR SHARE OF u, s, n $$;

CREATE FUNCTION tinduh.open_app_session(subject uuid, address text, p_hash text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ WITH inserted AS (
  INSERT INTO tinduh.app_sessions
    SELECT u.user_id_hash, u.user_id, u.version, now() + interval '30 days'
    FROM (SELECT p_hash AS user_id_hash, a.user_id, tinduh.credential_version(a.user_id) AS version
          FROM tinduh.app_users a JOIN neon_auth."user" n ON n.id = a.user_id
          WHERE a.user_id = subject AND a.email = address AND lower(n.email) = address
            AND a.suspended_at IS NULL AND n.banned IS NOT TRUE FOR SHARE OF a, n) u
    WHERE u.version IS NOT NULL RETURNING 1
  ) SELECT EXISTS (SELECT FROM inserted) $$;

CREATE FUNCTION tinduh.close_app_session(p_hash text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ DELETE FROM tinduh.app_sessions WHERE token_hash = p_hash $$;

CREATE FUNCTION tinduh.valid_invite(p_hash text, address text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT EXISTS (SELECT FROM tinduh.invitations WHERE token_hash = p_hash AND email = address
  AND expires_at > now() AND revoked_at IS NULL AND consumed_at IS NULL) $$;

CREATE FUNCTION tinduh.consume_invite(p_hash text, address text, subject uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$ BEGIN
  PERFORM FROM tinduh.invitations WHERE token_hash = p_hash AND email = address AND expires_at > clock_timestamp()
    AND revoked_at IS NULL AND consumed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM neon_auth."user" n WHERE n.id = subject AND lower(n.email) = address
    AND n."emailVerified" AND n.banned IS NOT TRUE AND tinduh.credential_version(n.id) IS NOT NULL) THEN RETURN false; END IF;
  INSERT INTO tinduh.app_users (user_id,email,role,verified_at) VALUES (subject,address,'member',now()) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE tinduh.invitations SET consumed_at = now() WHERE token_hash = p_hash;
  RETURN true;
END $$;

CREATE FUNCTION tinduh.change_member_status(subject uuid, suspended boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$ BEGIN
  IF NOT EXISTS (SELECT FROM tinduh.app_users WHERE user_id = tinduh.actor_id() AND role = 'owner' AND suspended_at IS NULL) THEN RETURN false; END IF;
  UPDATE tinduh.app_users SET suspended_at = CASE WHEN suspended THEN now() END WHERE user_id = subject AND role = 'member';
  IF NOT FOUND THEN RETURN false; END IF;
  DELETE FROM tinduh.app_sessions WHERE user_id = subject;
  RETURN true;
END $$;

CREATE FUNCTION tinduh.auth_attempt(kind text, subject text, max_hits integer) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ INSERT INTO tinduh.auth_rate_limits AS r VALUES (kind, subject, date_bin('15 min', now(), '2000-01-01'::timestamptz), 1)
      ON CONFLICT (bucket, subject_hash, window_start) DO UPDATE SET hits = least(r.hits + 1, 10000)
      RETURNING hits <= max_hits $$;

GRANT USAGE ON SCHEMA tinduh TO tinduh_runtime;
GRANT SELECT ON tinduh.app_users TO tinduh_runtime;
GRANT SELECT, INSERT, UPDATE ON tinduh.user_study_state, tinduh.user_word_progress, tinduh.user_request_receipts TO tinduh_runtime;
GRANT SELECT, INSERT, DELETE ON tinduh.user_prestige_stamps TO tinduh_runtime;
GRANT SELECT, INSERT, UPDATE ON tinduh.invitations TO tinduh_runtime;
GRANT SELECT, INSERT ON tinduh.catalog_batches TO tinduh_runtime;
GRANT SELECT, INSERT, UPDATE ON tinduh.words TO tinduh_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON tinduh.word_senses TO tinduh_runtime;
REVOKE ALL ON FUNCTION tinduh.credential_version(uuid), tinduh.active_session(text), tinduh.open_app_session(uuid,text,text),
  tinduh.close_app_session(text), tinduh.valid_invite(text,text), tinduh.consume_invite(text,text,uuid),
  tinduh.change_member_status(uuid,boolean), tinduh.auth_attempt(text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tinduh.active_session(text), tinduh.open_app_session(uuid,text,text), tinduh.close_app_session(text),
  tinduh.valid_invite(text,text), tinduh.consume_invite(text,text,uuid), tinduh.change_member_status(uuid,boolean),
  tinduh.auth_attempt(text,text,integer) TO tinduh_runtime;

DO $$ DECLARE subject uuid := current_setting('tinduh.migrate_owner_id')::uuid;
      address text := current_setting('tinduh.migrate_owner_email');
BEGIN
  IF NOT EXISTS (SELECT FROM neon_auth."user" n WHERE n.id = subject AND lower(n.email) = address AND n.banned IS NOT TRUE)
     OR (SELECT count(*) FROM neon_auth."user" n WHERE lower(n.email) = address) <> 1
     OR tinduh.credential_version(subject) IS NULL
     OR EXISTS (SELECT FROM tinduh.owner_sessions WHERE owner_id <> subject::text)
     OR (SELECT count(*) FROM tinduh.study_state) <> 1 THEN
    RAISE EXCEPTION 'Owner identity or legacy state could not be uniquely verified';
  END IF;
  INSERT INTO tinduh.app_users (user_id,email,role) VALUES (subject,address,'owner');
  INSERT INTO tinduh.user_study_state (user_id,revision,checkpoint_revision,checkpoint,audio_enabled,updated_at)
    SELECT subject,revision,checkpoint_revision,checkpoint,audio_enabled,updated_at FROM tinduh.study_state;
  INSERT INTO tinduh.user_word_progress SELECT subject, p.* FROM tinduh.word_progress p;
  INSERT INTO tinduh.user_prestige_stamps SELECT subject, p.* FROM tinduh.prestige_stamps p;
  INSERT INTO tinduh.user_request_receipts SELECT subject, p.* FROM tinduh.request_receipts p;
  INSERT INTO tinduh.app_sessions SELECT token_hash, subject, tinduh.credential_version(subject), expires_at
    FROM tinduh.owner_sessions WHERE owner_id = subject::text AND expires_at > now();
END $$;
