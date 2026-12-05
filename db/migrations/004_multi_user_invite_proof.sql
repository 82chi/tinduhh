CREATE TABLE tinduh.invite_provisions (
  invitation_hash text PRIMARY KEY REFERENCES tinduh.invitations(token_hash),
  marker text NOT NULL UNIQUE,
  identity_id uuid UNIQUE
);
ALTER TABLE tinduh.invite_provisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tinduh.invite_provisions FORCE ROW LEVEL SECURITY;

CREATE FUNCTION tinduh.invite_target(p_hash text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT email FROM tinduh.invitations WHERE token_hash=p_hash AND expires_at>now() AND revoked_at IS NULL AND consumed_at IS NULL $$;

CREATE FUNCTION tinduh.reserve_invite_identity(p_hash text, address text)
RETURNS TABLE(marker text, identity_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tinduh-invite-provision'),hashtext(address));
  IF tinduh.invite_target(p_hash) IS DISTINCT FROM address OR EXISTS (SELECT FROM tinduh.app_users WHERE email=address) THEN RETURN; END IF;
  IF EXISTS (SELECT FROM tinduh.invite_provisions p WHERE p.invitation_hash=p_hash) THEN
    RETURN QUERY SELECT p.marker,p.identity_id FROM tinduh.invite_provisions p WHERE p.invitation_hash=p_hash;
    RETURN;
  END IF;
  IF EXISTS (SELECT FROM neon_auth."user" n WHERE lower(n.email)=address) THEN RETURN; END IF;
  RETURN QUERY INSERT INTO tinduh.invite_provisions AS p (invitation_hash,marker)
    VALUES (p_hash,'tinduh-invite-'||gen_random_uuid()::text) RETURNING p.marker,p.identity_id;
END $$;

CREATE FUNCTION tinduh.bind_invite_identity(p_hash text, address text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$ DECLARE result uuid; BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tinduh-invite-provision'),hashtext(address));
  IF tinduh.invite_target(p_hash) IS DISTINCT FROM address THEN RETURN NULL; END IF;
  UPDATE tinduh.invite_provisions p SET identity_id=n.id FROM neon_auth."user" n
    WHERE p.invitation_hash=p_hash AND lower(n.email)=address AND n.banned IS NOT TRUE
      AND coalesce(n.role,'user')='user'
      AND (p.identity_id=n.id OR (p.identity_id IS NULL AND p.marker=n.name))
    RETURNING p.identity_id INTO result;
  RETURN result;
END $$;

CREATE FUNCTION tinduh.carry_invite_identity(old_hash text, new_hash text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $$ UPDATE tinduh.invite_provisions p SET invitation_hash=n.token_hash
  FROM tinduh.invitations n JOIN tinduh.invitations o ON n.email=o.email
  WHERE p.invitation_hash=old_hash AND o.token_hash=old_hash AND n.token_hash=new_hash
    AND n.issued_by=tinduh.actor_id() AND o.issued_by=tinduh.actor_id() AND tinduh.actor_is_owner()
    AND o.revoked_at IS NOT NULL AND o.consumed_at IS NULL $$;

CREATE OR REPLACE FUNCTION tinduh.consume_invite(p_hash text, address text, subject uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$ BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tinduh-invite-provision'),hashtext(address));
  PERFORM FROM tinduh.invitations i JOIN tinduh.invite_provisions p ON p.invitation_hash=i.token_hash
    WHERE i.token_hash=p_hash AND i.email=address AND i.expires_at>clock_timestamp()
      AND i.revoked_at IS NULL AND i.consumed_at IS NULL AND p.identity_id=subject FOR UPDATE OF i;
  IF NOT FOUND OR NOT EXISTS (SELECT FROM neon_auth."user" n WHERE n.id=subject AND lower(n.email)=address
    AND n."emailVerified" AND n.banned IS NOT TRUE AND coalesce(n.role,'user')='user'
    AND tinduh.credential_version(n.id) IS NOT NULL) THEN RETURN false; END IF;
  INSERT INTO tinduh.app_users (user_id,email,role,verified_at) VALUES(subject,address,'member',now()) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE tinduh.invitations SET consumed_at=now() WHERE token_hash=p_hash;
  RETURN true;
END $$;

CREATE FUNCTION tinduh.owner_member_directory()
RETURNS TABLE(id uuid, email text, joined_at timestamptz, suspended boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$ SELECT u.user_id,u.email,u.verified_at,u.suspended_at IS NOT NULL FROM tinduh.app_users u
  WHERE u.role='member' AND tinduh.actor_is_owner() ORDER BY u.verified_at DESC,u.user_id $$;

REVOKE EXECUTE ON FUNCTION tinduh.invite_identity(text,text) FROM tinduh_runtime;
REVOKE ALL ON FUNCTION tinduh.invite_target(text), tinduh.reserve_invite_identity(text,text),
  tinduh.bind_invite_identity(text,text), tinduh.carry_invite_identity(text,text), tinduh.owner_member_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tinduh.invite_target(text), tinduh.reserve_invite_identity(text,text),
  tinduh.bind_invite_identity(text,text), tinduh.carry_invite_identity(text,text), tinduh.owner_member_directory() TO tinduh_runtime;
