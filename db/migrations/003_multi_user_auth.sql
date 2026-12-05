CREATE FUNCTION tinduh.invite_identity(p_hash text, address text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT tinduh.valid_invite(p_hash, address)
  AND EXISTS (SELECT FROM neon_auth."user" n WHERE lower(n.email) = address AND n.banned IS NOT TRUE)
  AND NOT EXISTS (SELECT FROM tinduh.app_users WHERE email = address) $$;

CREATE FUNCTION tinduh.login_version(address text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT tinduh.credential_version(u.user_id) FROM tinduh.app_users u
      WHERE u.email = address AND u.suspended_at IS NULL $$;

CREATE FUNCTION tinduh.open_proven_session(subject uuid, address text, p_hash text, version text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ WITH inserted AS (
  INSERT INTO tinduh.app_sessions
    SELECT p_hash, u.user_id, version, now() + interval '30 days'
    FROM tinduh.app_users u JOIN neon_auth."user" n ON n.id = u.user_id
    JOIN neon_auth.account a ON a."userId" = n.id AND a."providerId" = 'credential'
    WHERE u.user_id = subject AND u.email = address AND lower(n.email) = address
      AND u.suspended_at IS NULL AND n.banned IS NOT TRUE AND md5(a.password) = version
    FOR SHARE OF u, n, a
    RETURNING 1
  ) SELECT EXISTS (SELECT FROM inserted) $$;

REVOKE EXECUTE ON FUNCTION tinduh.open_app_session(uuid,text,text) FROM tinduh_runtime;
REVOKE ALL ON FUNCTION tinduh.invite_identity(text,text), tinduh.login_version(text),
  tinduh.open_proven_session(uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tinduh.invite_identity(text,text), tinduh.login_version(text),
  tinduh.open_proven_session(uuid,text,text,text) TO tinduh_runtime;
REVOKE UPDATE ON tinduh.user_request_receipts FROM tinduh_runtime;
