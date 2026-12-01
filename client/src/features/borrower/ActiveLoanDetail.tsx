import { LoanActivity } from '@/components/shared/LoanActivity'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import { useRef, useState } from 'react'
import api from '@/lib/api'
import { formatCents, formatDate, formatPercent, useCurrencySymbol } from '@/lib/utils'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { CreditGradeBadge } from '@/components/shared/CreditGradeBadge'
import { TableSkeleton, LoanSummarySkeleton } from '@/components/shared/LoadingSkeleton'
import { LoanSummaryCard } from './LoanSummaryCard'
import { toast } from 'sonner'
import type { Loan, LoanScheduleItem } from '@lendflow/shared'
import {
  addCalendarDays, daysBetween, fixedInterestExtensionDate,
  interestExtensionError, lastOpenPrincipalDue, manilaToday, quoteAdvance, quoteAsOfToday, quoteExtensionInterest, summarizeLoan,
} from '@lendflow/shared'
import { loanTitle, scheduleDisplayStatus } from '@/lib/loan-label'
import { CalendarClock, CheckCircle, Clock, AlertCircle, XCircle } from 'lucide-react'
import { Modal } from '@/components/shared/Modal'
import { fileToReceiptDataUrl } from '@/lib/receipt'

const CANCEL_REASONS = [
  'No longer need the funds',
  'Found alternative financing',
  'Terms not suitable',
  'Taking too long',
  'Other',
]

const CANCELLABLE = ['draft', 'submitted', 'under_review', 'approved', 'funding', 'fully_funded']

function ScheduleStatusIcon({ status }: { status: string }) {
  if (status === 'paid') return <CheckCircle className="h-4 w-4 text-green-600" />
  if (status === 'late' || status === 'missed') return <AlertCircle className="h-4 w-4 text-red-600" />
  return <Clock className="h-4 w-4 text-muted-foreground" />
}

export function ActiveLoanDetail() {
  const symbol = useCurrencySymbol()
  const { id } = useParams<{ id: string }>()
  const qc = useQueryClient()
  const [payAmount, setPayAmount] = useState<number | null>(null)
  const [payMode, setPayMode] = useState<'installment' | 'custom' | 'payoff'>('installment')
  const [paying, setPaying] = useState(false)
  const [showCancel, setShowCancel] = useState(false)
  const [cancelReason, setCancelReason] = useState(CANCEL_REASONS[0])
  const [cancelOther, setCancelOther] = useState('')
  const [extendDate, setExtendDate] = useState('')
  const [extensionStep, setExtensionStep] = useState<'options' | 'request' | 'interest' | null>(null)
  const extensionButton = useRef<HTMLButtonElement>(null)
  const [showPayFull, setShowPayFull] = useState(false)
  const [interestDueDate, setInterestDueDate] = useState('')
  const [payNote, setPayNote] = useState('')
  const [payReceipt, setPayReceipt] = useState<string | null>(null)
  const [receiptBusy, setReceiptBusy] = useState(false)

  const closeExtension = () => {
    setExtensionStep(null)
    setInterestDueDate('')
    setPayNote('')
    setPayReceipt(null)
    extensionButton.current?.focus()
  }

  const { data: loanPayload, isLoading: loanLoading, isError: loanError, refetch: refetchLoan } = useQuery({
    queryKey: ['loan', id],
    queryFn: async () => {
      const { data } = await api.get<{ loan: Loan; instapay_qr?: string | null; grace_period_days?: number }>(`/api/loans/${id}`)
      return data
    },
  })
  const loanData = loanPayload?.loan
  const instapayQr = loanPayload?.instapay_qr

  const { data: schedule, isLoading: schedLoading } = useQuery({
    queryKey: ['loan-schedule', id],
    queryFn: async () => {
      const { data } = await api.get<{ schedule: LoanScheduleItem[] }>(`/api/loans/${id}/schedule`)
      return data.schedule
    },
  })

  const { data: payoffData } = useQuery({
    queryKey: ['payoff-quote', id],
    queryFn: async () => {
      const { data } = await api.get<{ payoff_amount: number; interest_saved: number }>(`/api/loans/${id}/payoff-quote`)
      return data
    },
    enabled: !!loanData && ['active', 'repaying'].includes(loanData.status),
  })

  const { data: walletData } = useQuery({
    queryKey: ['wallet'],
    queryFn: async () => {
      const { data } = await api.get<{ wallet: { available_balance: number } }>('/api/wallet')
      return data.wallet
    },
  })

  const nextDue = schedule?.find(s => !['paid', 'waived'].includes(s.status))


  const handlePayment = async () => {
    if (!nextDue) return
    setPaying(true)
    try {
      const amount = payMode === 'payoff'
        ? (payoffData?.payoff_amount ?? 0)
        : payMode === 'custom'
          ? (payAmount ?? 0)
          : nextDue.total_due + nextDue.late_fee

      await api.post(`/api/loans/${id}/payments`, { schedule_id: nextDue.id, amount, advance: payMode === 'payoff' })
      qc.invalidateQueries({ queryKey: ['loan-schedule', id] })
      qc.invalidateQueries({ queryKey: ['wallet'] })
      qc.invalidateQueries({ queryKey: ['payoff-quote', id] })
      toast.success('Payment successful!')
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Payment failed'
      toast.error(msg)
    } finally {
      setPaying(false)
    }
  }

  const { data: asks } = useQuery({
    queryKey: ['loan-requests', id],
    queryFn: async () => {
      const { data } = await api.get<{ requests: Array<{ id: string; receipt_url?: string | null; kind: 'extension' | 'interest_only' | 'pay_in_full'; requested_due_date: string | null; amount: number | null; status: string }> }>(`/api/loans/${id}/requests`)
      return data.requests ?? []
    },
    enabled: !!loanData && ['active', 'repaying'].includes(loanData.status),
  })

  const ask = useMutation({
    mutationFn: (body: { kind: 'extension' | 'interest_only' | 'pay_in_full'; due_date?: string; note?: string; receipt_url?: string }) =>
      api.post(`/api/loans/${id}/requests`, body),
    onSuccess: (_res, body) => {
      qc.invalidateQueries({ queryKey: ['loan-requests', id] })
      qc.invalidateQueries({ queryKey: ['borrower-requests'] })
      setExtendDate('')
      if (body.kind !== 'pay_in_full') closeExtension()
      setShowPayFull(false)
      setInterestDueDate('')
      setPayNote('')
      setPayReceipt(null)
      toast.success(
        body.kind === 'pay_in_full'
          ? 'Sent to your lender. The loan closes only after they confirm the payment.'
          : body.kind === 'interest_only'
            ? 'Sent to your lender. Interest and the new due date wait on their confirmation.'
            : 'Sent to your lender',
      )
    },
    onError: (err: unknown) => {
      toast.error((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not send that')
    },
  })

  const payInterest = useMutation({
    mutationFn: (due_date: string) => api.post(`/api/loans/${id}/payments`, { interest_only: true, due_date }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loan', id] })
      qc.invalidateQueries({ queryKey: ['loan-schedule', id] })
      qc.invalidateQueries({ queryKey: ['wallet'] })
      closeExtension()
      toast.success('Interest paid. The principal due date moved.')
    },
    onError: (err: unknown) => {
      toast.error((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Payment failed')
    },
  })

  const payFull = useMutation({
    mutationFn: () => api.post(`/api/loans/${id}/payments`, { pay_in_full: true }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loan', id] })
      qc.invalidateQueries({ queryKey: ['loan-schedule', id] })
      qc.invalidateQueries({ queryKey: ['wallet'] })
      setShowPayFull(false)
      toast.success('Paid in full.')
    },
    onError: (err: unknown) => {
      toast.error((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Payment failed')
    },
  })

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const reason = cancelReason === 'Other' ? cancelOther.trim() : cancelReason
      await api.post(`/api/loans/${id}/cancel`, { reason })
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['loan', id] })
      qc.invalidateQueries({ queryKey: ['borrower-loans'] })
      setShowCancel(false)
      toast.success('Loan cancelled')
    },
    onError: (err: unknown) => {
      toast.error((err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Failed to cancel')
    },
  })

  if (loanLoading) return <div className="max-w-4xl mx-auto space-y-4"><LoanSummarySkeleton /><TableSkeleton rows={3} /></div>

  if (loanError || !loanData) {
    return (
      <div className="max-w-4xl mx-auto card-base p-5 space-y-3">
        <p className="font-medium">Could not load your loan. Try again.</p>
        <button type="button" onClick={() => refetchLoan()} className="min-h-11 rounded-lg border px-4 text-sm font-medium">Retry</button>
      </div>
    )
  }

  const loan = loanData
  const summary = summarizeLoan(loan, schedule ?? [], undefined, loanPayload?.grace_period_days)
  const pendingAsks = (asks ?? []).filter(row => row.status === 'pending')
  const pendingReceipt = pendingAsks.find(row => row.receipt_url)?.receipt_url ?? null
  const fmt = (cents: number): string => formatCents(cents, loan.currency)

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="page-heading break-words">{loanTitle(loan)}</h1>
          <p className="text-sm text-muted-foreground">
            {[
              loan.loan_kind === 'product' ? 'Product' : 'Cash',
              loan.interest_rate && loan.interest_rate > 0 ? formatPercent(loan.interest_rate) : null,
              loan.maturity_date ? `due ${formatDate(loan.maturity_date)}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
          <div className="flex items-center gap-3 mt-1 flex-wrap">
            <StatusBadge status={loan.status} />
            <CreditGradeBadge grade={loan.admin_override_grade ?? loan.ai_credit_grade} />
          </div>
        </div>
        <div className="sm:text-right space-y-2">
          <p className="text-2xl sm:text-3xl font-bold break-words">{fmt(loan.approved_amount ?? 0)}</p>
          <p className="text-sm text-muted-foreground">
            {loan.repayment_type === 'dated'
              ? `${schedule?.length ?? loan.term_months} payments on specific dates`
              : `${loan.term_months} month term`}
          </p>
          {CANCELLABLE.includes(loan.status) && !showCancel && (
            <button
              onClick={() => setShowCancel(true)}
              className="flex min-h-11 items-center gap-1.5 rounded-lg border border-destructive/40 px-3 text-xs font-medium text-destructive hover:bg-destructive/5 transition-colors sm:ml-auto"
            >
              <XCircle className="h-3.5 w-3.5" /> Cancel Loan
            </button>
          )}
        </div>
      </div>

      {['active', 'repaying', 'completed'].includes(loan.status) && (
        <LoanSummaryCard loan={loan} summary={summary} pending={pendingAsks} receiptUrl={pendingReceipt} />
      )}

      {showCancel && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 space-y-4">
          <div>
            <p className="font-semibold text-destructive">Cancel this loan</p>
            <p className="text-xs text-muted-foreground mt-0.5">Please tell us why you're cancelling.</p>
          </div>
          <div className="space-y-3">
            <select
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value)}
              className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
            >
              {CANCEL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            {cancelReason === 'Other' && (
              <textarea
                value={cancelOther}
                onChange={e => setCancelOther(e.target.value)}
                rows={2}
                placeholder="Please describe your reason…"
                className="w-full rounded-lg border bg-background px-3 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive resize-none"
              />
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              onClick={() => cancelMutation.mutate()}
              disabled={cancelMutation.isPending || (cancelReason === 'Other' && !cancelOther.trim())}
              className="min-h-11 rounded-lg bg-destructive px-4 text-sm font-semibold text-white hover:bg-destructive/90 disabled:opacity-50 transition-colors"
            >
              {cancelMutation.isPending ? 'Cancelling…' : 'Confirm Cancellation'}
            </button>
            <button
              onClick={() => { setShowCancel(false); setCancelReason(CANCEL_REASONS[0]); setCancelOther('') }}
              className="min-h-11 rounded-lg border px-4 text-sm font-medium hover:bg-muted transition-colors"
            >
              Keep Loan
            </button>
          </div>
        </div>
      )}

      {['active', 'repaying', 'completed'].includes(loan.status) && (
        <>
          {nextDue && loan.status !== 'completed' && (() => {
            const open = (schedule ?? []).filter(row => !['paid', 'waived'].includes(row.status))
            const asOf = manilaToday()
            const today = quoteAsOfToday(open, loan.interest_rate ?? 0, asOf)
            const interestLeft = today?.interest_today ?? 0
            const remainingPrincipal = open.reduce((sum, row) => sum + Math.max(0, row.principal_due - (row.principal_paid ?? 0)), 0)
            const principalLeft = today?.principal ?? remainingPrincipal
            const last = open[open.length - 1]
            const currentPrincipalDue = lastOpenPrincipalDue(open)
            const extensionRule = loan.interest_extension
            const fixedDue = currentPrincipalDue ? fixedInterestExtensionDate(extensionRule, currentPrincipalDue) : null
            const newInterestDue = fixedDue ?? interestDueDate
            const canExtendByPayingInterest = Boolean(currentPrincipalDue) && extensionRule?.mode !== 'disabled'
            const pendingExtension = asks?.find(row => row.kind === 'extension' && row.status === 'pending')
            const pendingInterest = asks?.find(row => row.kind === 'interest_only' && row.status === 'pending')
            const pendingFull = asks?.find(row => row.kind === 'pay_in_full' && row.status === 'pending')
            const fullAmount = summary.payoffToday
            const { days: extraDays, interest: extra } = quoteExtensionInterest(remainingPrincipal, loan.interest_rate ?? 0, last.due_date, extendDate)
            const instapay = loan.payment_channel === 'instapay'
            const canRequestExtension = instapay && !pendingExtension
            const canPayInterest = interestLeft > 0 && canExtendByPayingInterest && !(instapay && pendingInterest)
            const validDue = currentPrincipalDue && !interestExtensionError(extensionRule, currentPrincipalDue, newInterestDue)
            const rollDays = validDue ? daysBetween(currentPrincipalDue, newInterestDue) : 0
            const { interest: newInterest } = quoteExtensionInterest(remainingPrincipal, loan.interest_rate ?? 0, asOf, newInterestDue)
            const earliestDue = currentPrincipalDue ? addCalendarDays(currentPrincipalDue, 1) : undefined
            return (
              <>
                <div className="card-base p-5 space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {(canRequestExtension || canPayInterest) && (
                      <button
                        ref={extensionButton}
                        type="button"
                        aria-label="Loan extension options"
                        title="Loan extension options"
                        aria-haspopup="dialog"
                        onClick={() => setExtensionStep('options')}
                        className="inline-flex size-11 items-center justify-center rounded-lg border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <CalendarClock className="size-5" aria-hidden="true" />
                      </button>
                    )}
                    {fullAmount > 0 && (instapay && pendingFull ? (
                      <p className="text-sm">Waiting for your lender to confirm the pay-off of {fmt(pendingFull.amount ?? fullAmount)}.</p>
                    ) : (
                      <button type="button" onClick={() => setShowPayFull(true)} className="button-primary flex flex-col items-center justify-center gap-0.5 px-4 py-2 leading-tight">
                        <span>Pay now</span>
                        <span className="num text-[11px] font-normal opacity-80">{fmt(fullAmount)}</span>
                      </button>
                    ))}
                  </div>
                  {pendingExtension && (
                    <p className="text-sm">Waiting for your lender to confirm {pendingExtension.requested_due_date ? formatDate(pendingExtension.requested_due_date) : 'the new date'}.</p>
                  )}
                  {instapay && pendingInterest && (
                    <p className="text-sm">Waiting for your lender to record {fmt(pendingInterest.amount ?? interestLeft)}.</p>
                  )}
                  {today && (
                    <p className="text-sm text-muted-foreground">
                      If paid today, interest {fmt(today.interest_today)} and the full payment is {fmt(today.payment_today)}.
                      {today.days_from_due > 0
                        ? ` ${today.days_from_due} days past ${formatDate(today.due_date)}.`
                        : today.days_from_due < 0
                          ? ` That is ${fmt(today.scheduled_payment - today.payment_today)} less than the ${fmt(today.scheduled_payment)} due ${formatDate(today.due_date)}.`
                          : ' Today is the due date.'}
                    </p>
                  )}
                </div>
                <Modal open={showPayFull && fullAmount > 0} onClose={() => setShowPayFull(false)} labelledBy="pay-full-title">
                  <h2 id="pay-full-title" className="font-serif text-[27px] leading-tight tracking-tight">Pay now</h2>
                  <p className="caps mt-6">Payment if today</p>
                  <p className="num mt-2 text-[44px] leading-none">{fmt(fullAmount)}</p>
                  <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-border pt-4">
                    <div>
                      <dt className="text-xs text-muted-foreground">Principal</dt>
                      <dd className="num mt-1 text-xl">{fmt(principalLeft)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Interest</dt>
                      <dd className="num mt-1 text-xl">{fmt(interestLeft)}</dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-[13.5px] text-muted-foreground">
                    {instapay
                      ? 'Send this amount to your lender. Add a note or receipt screenshot (Messenger, GCash, bank app). The loan stays open until they confirm.'
                      : 'This closes the loan at the amount calculated through today.'}
                  </p>
                  {instapay && (
                    <>
                      <label className="caps mt-6 block" htmlFor="pay-full-note">Note</label>
                      <input
                        id="pay-full-note"
                        value={payNote}
                        onChange={e => setPayNote(e.target.value)}
                        placeholder="Reference number, Messenger, GCash…"
                        className="mt-2 min-h-11 w-full border border-border bg-background px-3 text-sm"
                      />
                      <label className="caps mt-5 block" htmlFor="pay-full-receipt">Receipt</label>
                      <input
                        id="pay-full-receipt"
                        type="file"
                        accept="image/*"
                        className="mt-2 w-full text-sm"
                        onChange={async e => {
                          const file = e.target.files?.[0]
                          if (!file) { setPayReceipt(null); return }
                          setReceiptBusy(true)
                          try {
                            setPayReceipt(await fileToReceiptDataUrl(file))
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : 'Could not attach that image')
                            setPayReceipt(null)
                          } finally {
                            setReceiptBusy(false)
                          }
                        }}
                      />
                      {payReceipt && <img src={payReceipt} alt="Receipt" className="mt-3 max-h-40 w-full border border-border object-contain" />}
                    </>
                  )}
                  <div className="mt-6 flex items-center gap-4">
                    <button type="button" onClick={() => { setShowPayFull(false); setPayNote(''); setPayReceipt(null) }} className="min-h-12 px-1.5 text-sm font-semibold">Cancel</button>
                    <button
                      type="button"
                      disabled={receiptBusy || (instapay ? ask.isPending : payFull.isPending || (!instapay && (walletData?.available_balance ?? 0) < fullAmount))}
                      onClick={() => instapay
                        ? ask.mutate({ kind: 'pay_in_full', note: payNote || undefined, receipt_url: payReceipt || undefined })
                        : payFull.mutate()}
                      className="button-primary flex-1"
                    >
                      {(instapay ? ask.isPending : payFull.isPending) ? 'Sending…' : instapay ? `Ask to confirm · ${fmt(fullAmount)}` : `Pay now · ${fmt(fullAmount)}`}
                    </button>
                  </div>
                </Modal>
                <Modal open={extensionStep !== null} onClose={closeExtension} labelledBy="extension-action-title">
                  {extensionStep === 'request' && canRequestExtension ? (
                    <>
                      <h2 id="extension-action-title" className="font-serif text-[27px] leading-tight tracking-tight">Request an extension</h2>
                      <p className="mt-2 text-[13.5px] text-muted-foreground">
                        The principal stays. Extra days add interest, and your lender confirms the new date.
                        {last ? ` The current full payment is due ${formatDate(last.due_date)}.` : ''}
                      </p>
                      <label className="caps mt-6 block" htmlFor="extend-date">New due date</label>
                      <input
                        id="extend-date"
                        type="date"
                        autoFocus
                        value={extendDate}
                        min={last?.due_date}
                        onChange={e => setExtendDate(e.target.value)}
                        className="mt-2 min-h-11 w-full border border-border bg-background px-3 text-sm"
                      />
                      {extraDays > 0 && (
                        <p className="mt-3 text-sm">{extraDays} more days adds {fmt(extra)} of interest.</p>
                      )}
                      <div className="mt-6 flex items-center gap-4">
                        <button type="button" onClick={() => setExtensionStep('options')} className="min-h-12 px-1.5 text-sm font-semibold">Back</button>
                        <button
                          type="button"
                          disabled={ask.isPending || extraDays <= 0}
                          onClick={() => ask.mutate({ kind: 'extension', due_date: extendDate })}
                          className="button-primary flex-1"
                        >
                          {ask.isPending ? 'Sending…' : 'Request extension'}
                        </button>
                      </div>
                    </>
                  ) : extensionStep === 'interest' && canPayInterest ? (
                    <>
                      <h2 id="extension-action-title" className="font-serif text-[27px] leading-tight tracking-tight">Pay interest</h2>
                      <p className="mt-2 text-[13.5px] text-muted-foreground">
                        Pays the interest through today and moves the principal of {fmt(principalLeft)} to a later due date.
                        {instapay ? ' Your lender records it when the money arrives.' : ''}
                      </p>
                      <p className="caps mt-6">Interest to pay today</p>
                      <p className="num mt-2 text-[44px] leading-none">{fmt(interestLeft)}</p>
                      {fixedDue ? (
                        <p className="mt-6 text-sm">New due date: {formatDate(fixedDue)}</p>
                      ) : (
                        <>
                          <label className="caps mt-6 block" htmlFor="interest-due-date">New due date</label>
                          <input
                            id="interest-due-date"
                            type="date"
                            autoFocus
                            value={interestDueDate}
                            min={earliestDue}
                            onChange={e => setInterestDueDate(e.target.value)}
                            className="mt-2 min-h-11 w-full border border-border bg-background px-3 text-sm"
                          />
                        </>
                      )}
                      {!fixedDue && rollDays > 0 && (
                        <p className="mt-3 text-sm">Principal moves {rollDays} days, to {formatDate(newInterestDue)}.</p>
                      )}
                      {validDue && (
                        <p className="mt-3 text-sm">
                          New interest added to your loan: <strong>{fmt(newInterest)}</strong>.
                          {instapay && ' Estimated through the new due date. The amount is recalculated when your lender records the payment.'}
                        </p>
                      )}
                      {instapay && (
                        <>
                          <label className="caps mt-6 block" htmlFor="pay-interest-note">Note</label>
                          <input
                            id="pay-interest-note"
                            value={payNote}
                            onChange={e => setPayNote(e.target.value)}
                            placeholder="Reference number, Messenger, GCash…"
                            className="mt-2 min-h-11 w-full border border-border bg-background px-3 text-sm"
                          />
                          <label className="caps mt-5 block" htmlFor="pay-interest-receipt">Receipt</label>
                          <input
                            id="pay-interest-receipt"
                            type="file"
                            accept="image/*"
                            className="mt-2 w-full text-sm"
                            onChange={async e => {
                              const file = e.target.files?.[0]
                              if (!file) { setPayReceipt(null); return }
                              setReceiptBusy(true)
                              try {
                                setPayReceipt(await fileToReceiptDataUrl(file))
                              } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Could not attach that image')
                                setPayReceipt(null)
                              } finally {
                                setReceiptBusy(false)
                              }
                            }}
                          />
                          {payReceipt && <img src={payReceipt} alt="Receipt" className="mt-3 max-h-40 w-full border border-border object-contain" />}
                        </>
                      )}
                      <div className="mt-6 flex items-center gap-4">
                        <button type="button" autoFocus={Boolean(fixedDue)} onClick={() => { setExtensionStep('options'); setInterestDueDate(''); setPayNote(''); setPayReceipt(null) }} className="min-h-12 px-1.5 text-sm font-semibold">Back</button>
                        <button
                          type="button"
                          disabled={receiptBusy || !validDue || (instapay ? ask.isPending : payInterest.isPending || (!instapay && (walletData?.available_balance ?? 0) < interestLeft))}
                          onClick={() => instapay
                            ? ask.mutate({ kind: 'interest_only', due_date: newInterestDue, note: payNote || undefined, receipt_url: payReceipt || undefined })
                            : payInterest.mutate(newInterestDue)}
                          className="button-primary flex-1"
                        >
                          {(instapay ? ask.isPending : payInterest.isPending) ? 'Sending…' : `Pay interest · ${fmt(interestLeft)}`}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <h2 id="extension-action-title" className="font-serif text-[27px] leading-tight tracking-tight">Loan extension options</h2>
                      <div className="mt-5 grid gap-2">
                        {canPayInterest && (
                          <button
                            type="button"
                            autoFocus
                            onClick={() => setExtensionStep('interest')}
                            className="flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm font-medium hover:bg-muted"
                          >
                            <span>Pay interest and extend</span>
                            <span className="num text-muted-foreground">{fmt(interestLeft)}</span>
                          </button>
                        )}
                        {canRequestExtension && (
                          <button
                            type="button"
                            autoFocus={!canPayInterest}
                            onClick={() => setExtensionStep('request')}
                            className="min-h-11 rounded-lg border px-3 py-2 text-left text-sm font-medium hover:bg-muted"
                          >
                            Request extension
                          </button>
                        )}
                      </div>
                      <button type="button" onClick={closeExtension} className="mt-3 min-h-11 px-1.5 text-sm font-semibold">
                        Cancel
                      </button>
                    </>
                  )}
                </Modal>
              </>
            )
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="card-base p-4">
              <p className="text-xs text-muted-foreground">{loan.repayment_type === 'dated' ? 'Next payment' : 'Monthly Payment'}</p>
              <p className="text-xl font-bold mt-1">{fmt(loan.repayment_type === 'dated' ? (summary.nextDue?.amount ?? 0) : (loan.monthly_payment ?? 0))}</p>
              {loan.repayment_type === 'dated' && nextDue && (
                <p className="text-xs text-muted-foreground mt-1">{formatDate(nextDue.due_date)}</p>
              )}
            </div>
            <div className="card-base p-4">
              <p className="text-xs text-muted-foreground">Interest Rate</p>
              <p className="text-xl font-bold mt-1">{formatPercent(loan.interest_rate ?? 0)}</p>
            </div>
            <div className="card-base p-4">
              <p className="text-xs text-muted-foreground">Total Repayment</p>
              <p className="text-xl font-bold mt-1">{fmt(loan.total_repayment ?? 0)}</p>
            </div>
          </div>

          {nextDue && loan.status !== 'completed' && loan.payment_channel === 'instapay' && (
            <div className="card-base p-5 space-y-3">
              <p className="font-semibold">Pay with InstaPay</p>
              {(() => {
                const advance = quoteAdvance(schedule ?? [], loan.interest_rate ?? 0)
                const early = advance && advance.days_early > 0 && advance.interest_saved > 0
                return (
                  <p className="text-sm text-muted-foreground">
                    {early
                      ? `Pay ${fmt(advance.payoff_amount)} today and the interest drops by ${fmt(advance.interest_saved)}. Waiting until ${formatDate(advance.due_date)} keeps the full ${fmt(advance.scheduled_amount)}.`
                      : `Send ${fmt(nextDue.total_due + nextDue.late_fee)} to your lender by ${formatDate(nextDue.due_date)}.`}
                    {' '}The money does not go through this app. Your lender records it when it arrives.
                  </p>
                )
              })()}
              {instapayQr && <img src={instapayQr} alt="Lender InstaPay QR" className="w-56 rounded-xl border bg-white" />}
            </div>
          )}

          {nextDue && loan.status !== 'completed' && loan.payment_channel !== 'instapay' && (
            <div className="card-base p-5 space-y-4">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="font-semibold">Next Payment Due</p>
                  <p className="text-sm text-muted-foreground">{formatDate(nextDue.due_date)}</p>
                </div>
                <p className="text-2xl font-bold break-words">{fmt(nextDue.total_due + nextDue.late_fee)}</p>
              </div>

              {nextDue.late_fee > 0 && (
                <div className="rounded-md bg-red-50 border border-red-200 p-3 text-sm text-red-700">
                  Includes late fee of {fmt(nextDue.late_fee)}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {(['installment', 'custom', 'payoff'] as const).map(mode => (
                    <button
                      key={mode}
                      onClick={() => setPayMode(mode)}
                      className={`min-h-11 rounded-md px-3 text-xs font-medium transition-colors ${payMode === mode ? 'bg-primary text-primary-foreground' : 'border hover:bg-accent'}`}
                    >
                      {mode === 'installment' ? 'Pay installment' : mode === 'custom' ? 'Custom amount' : 'Pay off loan'}
                    </button>
                  ))}
                </div>

                {payMode === 'custom' && (
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 text-muted-foreground text-sm">{symbol}</span>
                    <input
                      type="number"
                      value={payAmount ? payAmount / 100 : ''}
                      onChange={e => setPayAmount(Math.round(parseFloat(e.target.value) * 100))}
                      placeholder="Enter amount"
                      className="w-full rounded-md border bg-background pl-7 pr-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                )}

                {payMode === 'payoff' && payoffData && (
                  <div className="rounded-md bg-green-50 border border-green-200 p-3 text-sm">
                    <p className="font-medium text-green-800">Pay {fmt(payoffData.payoff_amount)} to close your loan</p>
                    <p className="text-green-700 mt-0.5">
                      {payoffData.interest_saved > 0
                        ? `Paying early removes ${fmt(payoffData.interest_saved)} of interest.`
                        : 'The interest stays as scheduled.'}
                    </p>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <button
                    onClick={handlePayment}
                    disabled={paying || (payMode === 'custom' && !payAmount) || (walletData?.available_balance ?? 0) < (payMode === 'payoff' ? (payoffData?.payoff_amount ?? 0) : payMode === 'custom' ? (payAmount ?? 0) : nextDue.total_due + nextDue.late_fee)}
                    className="min-h-11 rounded-lg bg-primary px-6 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-50 transition-colors"
                  >
                    {paying ? 'Processing…' : 'Make Payment'}
                  </button>
                  <p className="text-xs text-muted-foreground">
                    Wallet balance: {fmt(walletData?.available_balance ?? 0)}
                  </p>
                </div>
              </div>
            </div>
          )}

        </>
      )}

      {loan.status === 'rejected' && loan.rejection_reason && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4">
          <p className="font-medium text-red-800">Application Rejected</p>
          <p className="text-sm text-red-700 mt-1">{loan.rejection_reason}</p>
        </div>
      )}

      {['active', 'repaying', 'completed', 'defaulted'].includes(loan.status) && (
        <LoanActivity loanId={loan.id} currency={loan.currency} statement={loan.status === 'completed'} />
      )}

      <section>
        <h2 className="text-lg font-semibold mb-3">Payment Schedule</h2>
        {schedLoading ? <TableSkeleton /> : (
          <div className="card-base overflow-hidden">
            <div className="md:hidden divide-y divide-border">
              {schedule?.map(row => (
                <div key={row.id} className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <p className="font-medium">#{row.installment_number} · {formatDate(row.due_date)}</p>
                    <ScheduleStatusIcon status={scheduleDisplayStatus(row)} />
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">Principal</p>
                      <p className="font-mono">{fmt(row.principal_due)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Interest</p>
                      <p className="font-mono">{fmt(row.interest_due)}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Total</p>
                      <p className="font-mono font-medium">{fmt(row.total_due)}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 border-b border-border">
                <tr>
                  <th className="text-left p-3 font-medium">#</th>
                  <th className="text-left p-3 font-medium">Due Date</th>
                  <th className="text-right p-3 font-medium">Principal</th>
                  <th className="text-right p-3 font-medium">Interest</th>
                  <th className="text-right p-3 font-medium">Total</th>
                  <th className="text-center p-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {schedule?.map(row => (
                  <tr key={row.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3 text-muted-foreground">{row.installment_number}</td>
                    <td className="p-3">{formatDate(row.due_date)}</td>
                    <td className="p-3 text-right font-mono">{fmt(row.principal_due)}</td>
                    <td className="p-3 text-right font-mono">{fmt(row.interest_due)}</td>
                    <td className="p-3 text-right font-mono font-medium">{fmt(row.total_due)}</td>
                    <td className="p-3">
                      <div className="flex justify-center"><ScheduleStatusIcon status={scheduleDisplayStatus(row)} /></div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </section>

      {loan.ai_reasoning && (
        <section>
          <h2 className="text-lg font-semibold mb-3">Credit Assessment</h2>
          <div className="card-base p-5 space-y-3">
            <div className="flex items-center gap-3">
              <CreditGradeBadge grade={loan.admin_override_grade ?? loan.ai_credit_grade} />
              {loan.ai_confidence && (
                <span className="text-sm text-muted-foreground">Confidence: {(loan.ai_confidence * 100).toFixed(0)}%</span>
              )}
            </div>
            <p className="text-sm">{loan.ai_reasoning}</p>
            {loan.ai_risk_factors && loan.ai_risk_factors.length > 0 && (
              <div>
                <p className="text-xs font-medium text-muted-foreground mb-1">Risk Factors</p>
                <ul className="space-y-1">
                  {loan.ai_risk_factors.map((f, i) => (
                    <li key={i} className="text-xs flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500 flex-shrink-0" />
                      {f}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
