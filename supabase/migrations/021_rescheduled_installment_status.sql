CREATE FUNCTION public.refresh_rescheduled_installment_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.due_date > (now() AT TIME ZONE 'Asia/Manila')::date
    AND NEW.total_due > coalesce(NEW.total_paid, 0)
    AND NEW.status NOT IN ('paid', 'waived') THEN
    IF NEW.status IN ('due', 'late', 'missed') THEN
      NEW.status := CASE WHEN coalesce(NEW.total_paid, 0) > 0 THEN 'partial' ELSE 'upcoming' END;
      NEW.days_late := 0;
    ELSIF NEW.due_date IS DISTINCT FROM OLD.due_date THEN
      NEW.days_late := 0;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refresh_rescheduled_installment_status
BEFORE UPDATE OF due_date, status ON public.loan_schedule
FOR EACH ROW EXECUTE FUNCTION public.refresh_rescheduled_installment_status();

UPDATE public.loan_schedule AS installment
SET status = CASE WHEN coalesce(installment.total_paid, 0) > 0 THEN 'partial' ELSE 'upcoming' END,
    days_late = 0
FROM public.loans AS loan
WHERE loan.id = installment.loan_id
  AND loan.status IN ('active', 'repaying')
  AND installment.status IN ('due', 'late', 'missed')
  AND installment.due_date > (now() AT TIME ZONE 'Asia/Manila')::date
  AND installment.total_due > coalesce(installment.total_paid, 0);
