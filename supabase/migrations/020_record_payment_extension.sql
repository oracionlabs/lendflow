CREATE FUNCTION public.record_partial_payment_with_extension(
  p_lender_id uuid,
  p_loan_id uuid,
  p_amount integer,
  p_new_due date,
  p_received_at timestamptz,
  p_note text
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_loan public.loans%ROWTYPE;
  v_commitment public.funding_commitments%ROWTYPE;
  v_row public.loan_schedule%ROWTYPE;
  v_outstanding bigint;
  v_current_due date;
  v_last_id uuid;
  v_days integer;
  v_left integer := p_amount;
  v_paid integer;
  v_interest_paid integer;
  v_principal_paid integer;
  v_recorded_interest integer := 0;
  v_principal_remaining bigint;
  v_extra_interest integer;
BEGIN
  SELECT * INTO v_loan FROM public.loans WHERE id = p_loan_id FOR UPDATE;
  SELECT * INTO v_commitment FROM public.funding_commitments
    WHERE loan_id = p_loan_id AND lender_id = p_lender_id FOR UPDATE;
  IF v_commitment.id IS NULL OR v_loan.id IS NULL THEN
    RAISE EXCEPTION 'Loan not found' USING ERRCODE = 'P0001';
  END IF;
  IF v_loan.payment_channel IS DISTINCT FROM 'instapay' OR v_loan.status NOT IN ('active', 'repaying') THEN
    RAISE EXCEPTION 'This loan cannot be extended here' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM public.loan_schedule WHERE loan_id = p_loan_id ORDER BY installment_number FOR UPDATE;
  SELECT sum(total_due - coalesce(total_paid, 0)), max(due_date)
    INTO v_outstanding, v_current_due FROM public.loan_schedule
    WHERE loan_id = p_loan_id AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0);
  IF p_amount IS NULL OR p_amount <= 0 OR v_outstanding IS NULL OR p_amount >= v_outstanding THEN
    RAISE EXCEPTION 'Only a partial payment can extend the due date' USING ERRCODE = 'P0001';
  END IF;
  IF p_new_due IS NULL OR p_new_due <= v_current_due THEN
    RAISE EXCEPTION 'Choose a date after the current final due date' USING ERRCODE = 'P0001';
  END IF;
  v_days := p_new_due - v_current_due;

  FOR v_row IN
    SELECT * FROM public.loan_schedule WHERE loan_id = p_loan_id
      AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0)
    ORDER BY installment_number
  LOOP
    EXIT WHEN v_left = 0;
    v_paid := least(v_left, v_row.total_due - coalesce(v_row.total_paid, 0));
    v_interest_paid := least(v_paid, greatest(0, v_row.interest_due - coalesce(v_row.interest_paid, 0)));
    v_principal_paid := v_paid - v_interest_paid;
    UPDATE public.loan_schedule SET
      total_paid = coalesce(v_row.total_paid, 0) + v_paid,
      principal_paid = coalesce(v_row.principal_paid, 0) + v_principal_paid,
      interest_paid = coalesce(v_row.interest_paid, 0) + v_interest_paid,
      status = CASE WHEN coalesce(v_row.total_paid, 0) + v_paid >= v_row.total_due THEN 'paid' ELSE 'partial' END,
      paid_at = p_received_at,
      payment_note = p_note
    WHERE id = v_row.id;
    INSERT INTO public.yield_distributions (commitment_id, schedule_id, principal_return, interest_return, total_return)
      VALUES (v_commitment.id, v_row.id, v_principal_paid, v_interest_paid, v_paid);
    v_recorded_interest := v_recorded_interest + v_interest_paid;
    v_left := v_left - v_paid;
  END LOOP;

  SELECT sum(greatest(0, principal_due - coalesce(principal_paid, 0))) INTO v_principal_remaining
    FROM public.loan_schedule WHERE loan_id = p_loan_id
      AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0);
  SELECT id INTO v_last_id FROM public.loan_schedule WHERE loan_id = p_loan_id
    AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0)
    ORDER BY due_date DESC, installment_number DESC LIMIT 1;
  v_extra_interest := round(coalesce(v_principal_remaining, 0) * greatest(0, coalesce(v_loan.interest_rate, 0)) * v_days / 365);
  UPDATE public.loan_schedule SET
    due_date = due_date + v_days,
    interest_due = interest_due + CASE WHEN id = v_last_id THEN v_extra_interest ELSE 0 END,
    total_due = total_due + CASE WHEN id = v_last_id THEN v_extra_interest ELSE 0 END
  WHERE loan_id = p_loan_id AND status NOT IN ('paid', 'waived') AND total_due > coalesce(total_paid, 0);

  UPDATE public.loans SET maturity_date = p_new_due,
    total_repayment = coalesce(total_repayment, 0) + v_extra_interest, status = 'repaying'
  WHERE id = p_loan_id;
  UPDATE public.funding_commitments SET actual_yield = coalesce(actual_yield, 0) + v_recorded_interest,
    expected_yield = coalesce(expected_yield, 0) + round(v_extra_interest * coalesce(share_percent, 100) / 100),
    status = 'repaying'
  WHERE id = v_commitment.id;

  RETURN jsonb_build_object('success', true, 'applied', p_amount, 'extra_interest', v_extra_interest,
    'new_due_date', p_new_due, 'loan_status', 'repaying');
END;
$$;

REVOKE ALL ON FUNCTION public.record_partial_payment_with_extension(uuid, uuid, integer, date, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_partial_payment_with_extension(uuid, uuid, integer, date, timestamptz, text) TO service_role;
