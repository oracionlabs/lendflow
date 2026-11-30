ALTER TABLE loans ADD COLUMN interest_extension jsonb;

-- Borrowers can update their own loan rows through PostgREST. Keep this setting
-- writable only by the backend, which checks the lender's commitment.
CREATE FUNCTION protect_interest_extension() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('postgres', 'service_role') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.interest_extension IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW.interest_extension IS NOT DISTINCT FROM OLD.interest_extension THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only the backend can change interest extension settings' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER protect_interest_extension
BEFORE INSERT OR UPDATE OF interest_extension ON loans
FOR EACH ROW EXECUTE FUNCTION protect_interest_extension();
