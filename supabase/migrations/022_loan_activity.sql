CREATE TABLE public.loan_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES public.loans(id),
  actor_id uuid NOT NULL REFERENCES public.users(id),
  actor_role text NOT NULL CHECK (actor_role = 'lender'),
  kind text NOT NULL CHECK (kind IN ('payment_extension', 'early_payoff')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  principal_paid integer NOT NULL CHECK (principal_paid >= 0),
  interest_paid integer NOT NULL CHECK (interest_paid >= 0),
  old_due_date date,
  new_due_date date,
  interest_added integer NOT NULL DEFAULT 0 CHECK (interest_added >= 0),
  interest_saved integer NOT NULL DEFAULT 0 CHECK (interest_saved >= 0),
  remaining_balance integer NOT NULL CHECK (remaining_balance >= 0)
);

CREATE INDEX loan_activity_by_loan ON public.loan_activity (loan_id, id DESC);
ALTER TABLE public.loan_activity ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.loan_activity FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.loan_activity TO service_role;

ALTER FUNCTION public.record_partial_payment_with_extension(uuid,uuid,integer,date,timestamptz,text)
  RENAME TO apply_partial_payment_with_extension;

CREATE FUNCTION public.record_partial_payment_with_extension(
  p_lender_id uuid, p_loan_id uuid, p_amount integer, p_new_due date,
  p_received_at timestamptz, p_note text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_commitment_id uuid;
  v_old_due date;
  v_old_paid bigint;
  v_result jsonb;
  v_remaining integer;
  v_interest_paid integer;
BEGIN
  PERFORM 1 FROM public.loans WHERE id = p_loan_id FOR UPDATE;
  SELECT id, coalesce(actual_yield, 0) INTO v_commitment_id, v_old_paid
    FROM public.funding_commitments WHERE loan_id = p_loan_id AND lender_id = p_lender_id FOR UPDATE;
  PERFORM 1 FROM public.loan_schedule WHERE loan_id = p_loan_id ORDER BY installment_number FOR UPDATE;
  SELECT max(due_date) INTO v_old_due FROM public.loan_schedule WHERE loan_id = p_loan_id
    AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0);

  v_result := public.apply_partial_payment_with_extension(
    p_lender_id, p_loan_id, p_amount, p_new_due, p_received_at, p_note
  );
  SELECT coalesce(actual_yield, 0) - v_old_paid INTO v_interest_paid
    FROM public.funding_commitments WHERE id = v_commitment_id;
  SELECT coalesce(sum(greatest(0, total_due - coalesce(total_paid, 0))), 0) INTO v_remaining
    FROM public.loan_schedule WHERE loan_id = p_loan_id AND status NOT IN ('paid', 'waived');
  INSERT INTO public.loan_activity (loan_id, actor_id, actor_role, kind, principal_paid, interest_paid,
    old_due_date, new_due_date, interest_added, remaining_balance)
  VALUES (p_loan_id, p_lender_id, 'lender', 'payment_extension', p_amount - v_interest_paid, v_interest_paid,
    v_old_due, p_new_due, (v_result->>'extra_interest')::integer, v_remaining);
  RETURN v_result;
END;
$$;

CREATE FUNCTION public.record_early_payoff_activity(
  p_lender_id uuid, p_loan_id uuid, p_amount integer, p_as_of date,
  p_received_at timestamptz, p_note text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_loan public.loans%ROWTYPE;
  v_commitment public.funding_commitments%ROWTYPE;
  v_row public.loan_schedule%ROWTYPE;
  v_due date;
  v_principal integer;
  v_interest integer;
  v_scheduled integer;
  v_saved integer;
  v_discount_left integer;
  v_discount integer;
  v_principal_paid integer;
  v_interest_paid integer;
BEGIN
  SELECT * INTO v_loan FROM public.loans WHERE id = p_loan_id FOR UPDATE;
  SELECT * INTO v_commitment FROM public.funding_commitments
    WHERE loan_id = p_loan_id AND lender_id = p_lender_id FOR UPDATE;
  IF v_commitment.id IS NULL OR v_loan.payment_channel IS DISTINCT FROM 'instapay'
    OR v_loan.status NOT IN ('active', 'repaying', 'defaulted') THEN
    RAISE EXCEPTION 'Loan cannot be paid off here' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM public.loan_schedule WHERE loan_id = p_loan_id ORDER BY installment_number FOR UPDATE;
  SELECT max(due_date),
    sum(greatest(0, principal_due - coalesce(principal_paid, 0))),
    sum(greatest(0, interest_due - coalesce(interest_paid, 0))),
    sum(total_due - coalesce(total_paid, 0))
  INTO v_due, v_principal, v_interest, v_scheduled
  FROM public.loan_schedule WHERE loan_id = p_loan_id AND status NOT IN ('paid', 'waived')
    AND total_due > coalesce(total_paid, 0);
  IF v_due IS NULL THEN
    RAISE EXCEPTION 'Loan is already paid' USING ERRCODE = 'P0001';
  END IF;
  v_saved := least(v_interest, round(v_principal * greatest(0, coalesce(v_loan.interest_rate, 0))
    * greatest(0, v_due - p_as_of) / 365));
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> v_scheduled - v_saved
    OR v_scheduled <> v_principal + v_interest THEN
    RAISE EXCEPTION 'The early payoff changed. Refresh the loan and check the amount again.' USING ERRCODE = 'P0001';
  END IF;
  v_discount_left := v_saved;

  FOR v_row IN
    SELECT * FROM public.loan_schedule WHERE loan_id = p_loan_id AND status NOT IN ('paid', 'waived')
      AND total_due > coalesce(total_paid, 0)
    ORDER BY installment_number DESC
  LOOP
    v_principal_paid := greatest(0, v_row.principal_due - coalesce(v_row.principal_paid, 0));
    v_interest_paid := greatest(0, v_row.interest_due - coalesce(v_row.interest_paid, 0));
    v_discount := least(v_discount_left, v_interest_paid);
    v_discount_left := v_discount_left - v_discount;
    v_interest_paid := v_interest_paid - v_discount;
    UPDATE public.loan_schedule SET status = 'paid', total_due = v_row.total_due - v_discount,
      interest_due = v_row.interest_due - v_discount, total_paid = v_row.total_due - v_discount,
      principal_paid = coalesce(v_row.principal_paid, 0) + v_principal_paid,
      interest_paid = coalesce(v_row.interest_paid, 0) + v_interest_paid,
      paid_at = p_received_at, payment_note = p_note
    WHERE id = v_row.id;
    IF v_principal_paid + v_interest_paid > 0 THEN
      INSERT INTO public.yield_distributions (commitment_id, schedule_id, principal_return, interest_return, total_return)
      VALUES (v_commitment.id, v_row.id, v_principal_paid, v_interest_paid, v_principal_paid + v_interest_paid);
    END IF;
  END LOOP;

  UPDATE public.loans SET status = 'completed', total_repayment = greatest(0, coalesce(total_repayment, 0) - v_saved)
    WHERE id = p_loan_id;
  UPDATE public.funding_commitments SET status = 'completed',
    expected_yield = greatest(0, coalesce(expected_yield, 0) - round(v_saved * coalesce(share_percent, 100) / 100)),
    actual_yield = coalesce(actual_yield, 0) + v_interest - v_saved
    WHERE id = v_commitment.id;
  INSERT INTO public.loan_activity (loan_id, actor_id, actor_role, kind, principal_paid, interest_paid,
    old_due_date, interest_saved, remaining_balance)
  VALUES (p_loan_id, p_lender_id, 'lender', 'early_payoff', v_principal, v_interest - v_saved, v_due, v_saved, 0);

  RETURN jsonb_build_object('success', true, 'applied', p_amount, 'interest_saved', v_saved, 'loan_status', 'completed');
END;
$$;

REVOKE ALL ON FUNCTION public.apply_partial_payment_with_extension(uuid,uuid,integer,date,timestamptz,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_partial_payment_with_extension(uuid,uuid,integer,date,timestamptz,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_early_payoff_activity(uuid,uuid,integer,date,timestamptz,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_partial_payment_with_extension(uuid,uuid,integer,date,timestamptz,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_early_payoff_activity(uuid,uuid,integer,date,timestamptz,text) TO service_role;
