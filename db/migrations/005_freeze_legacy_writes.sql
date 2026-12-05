CREATE FUNCTION tinduh.reject_legacy_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$ BEGIN
  RAISE EXCEPTION 'Tinduh has switched to account-scoped storage' USING ERRCODE = '55000';
END $$;

DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['study_state','word_progress','prestige_stamps','request_receipts','owner_sessions'] LOOP
    EXECUTE format('CREATE TRIGGER freeze_legacy_writes BEFORE INSERT OR UPDATE OR DELETE ON tinduh.%I FOR EACH STATEMENT EXECUTE FUNCTION tinduh.reject_legacy_write()', name);
  END LOOP;
END $$;
