import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import type { LoanSummary, PendingBorrowerRequest } from '@lendflow/shared'
import { ProgressRing } from '@/components/shared/ProgressRing'
import { formatCents, formatDate } from '@/lib/utils'
import { loanTitle } from '@/lib/loan-label'

type LoanLike = {
  id: string
  currency?: string
  status: string
  funding_percent?: number
  purpose: string
  purpose_description?: string | null
  loan_kind?: string | null
  product_name?: string | null
}

interface Props {
  loan: LoanLike
  summary: LoanSummary
  pending?: PendingBorrowerRequest[]
  /** Compact variant for the dashboard list: small ring, whole card is a link. */
  compact?: boolean
  /** Full variant only: action buttons rendered inside the card. */
  actions?: React.ReactNode
  /** Receipt the borrower attached to their latest pending ask, if known. */
  receiptUrl?: string | null
}

export function dueText(summary: LoanSummary): string {
  const due = summary.nextDue
  if (!due) return ''
  if (summary.overdue) return `${summary.overdue.days} day${summary.overdue.days === 1 ? '' : 's'} overdue`
  if (due.daysTo === 0) return 'Due today'
  return `Due in ${due.daysTo} day${due.daysTo === 1 ? '' : 's'}`
}

export function pendingText(pending: PendingBorrowerRequest[] | undefined, currency?: string): string | null {
  const ask = pending?.find(p => p.kind === 'pay_in_full') ?? pending?.find(p => p.kind === 'interest_only') ?? pending?.[0]
  if (!ask) return null
  return `Waiting for your lender to confirm${ask.amount ? ` ${formatCents(ask.amount, currency)}` : ''}`
}

function ringTone(summary: LoanSummary) {
  return summary.state === 'paid_off' ? 'paid' : summary.state === 'overdue' ? 'overdue' : 'primary'
}

export function LoanSummaryCard({ loan, summary, pending, compact = false, actions, receiptUrl }: Props) {
  const money = (cents: number) => formatCents(cents, loan.currency)
  const waiting = pendingText(pending, loan.currency)

  // No ring until a lender has funded the loan.
  if (summary.state === 'pending') {
    if (!['approved', 'funding', 'fully_funded'].includes(loan.status)) return null
    const funded = loan.status === 'funding' && typeof loan.funding_percent === 'number'
      ? ` ${Math.round(loan.funding_percent)}% funded.`
      : ''
    return (
      <div className="card-base p-5">
        <p className="font-medium">Waiting for funding</p>
        <p className="text-sm text-muted-foreground mt-1">
          We will show your balance once a lender funds this.{funded}
        </p>
      </div>
    )
  }

  const paidOff = summary.state === 'paid_off'
  const overdue = summary.overdue
  const due = summary.nextDue
  const soon = !overdue && due && due.daysTo >= 0 && due.daysTo <= 3
  const dueClass = overdue ? 'text-accent font-semibold' : soon ? 'text-amber-600 font-semibold' : 'text-muted-foreground'

  const lateNote = overdue && (
    <div className="mt-1 space-y-0.5 text-xs">
      {overdue.lateFees > 0 && <p className="text-accent">Includes {money(overdue.lateFees)} late fee</p>}
      {overdue.graceLeft !== null && (
        <p className="text-muted-foreground">
          {overdue.graceLeft > 0
            ? `${overdue.graceLeft} day${overdue.graceLeft === 1 ? '' : 's'} left before a late fee`
            : 'A late fee applies after today'}
        </p>
      )}
    </div>
  )

  if (compact) {
    return (
      <Link to={`/borrower/loans/${loan.id}`} className="flex min-h-11 items-center gap-3 card-base interactive-card p-4">
        <ProgressRing value={summary.progressPct} size={56} stroke={6} tone={ringTone(summary)} />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-sm break-words">{loanTitle(loan)}</p>
          {paidOff ? (
            <p className="text-xs text-green-700 mt-0.5">Paid off</p>
          ) : (
            <>
              <p className="num text-sm mt-0.5 break-words tabular-nums">{money(summary.payoffToday)} <span className="text-xs text-muted-foreground">to pay off today</span></p>
              {due && <p className={`text-xs mt-0.5 ${dueClass}`}>{dueText(summary)} · {formatDate(due.date)}</p>}
            </>
          )}
          {waiting && <p className="text-xs text-muted-foreground mt-0.5">{waiting}</p>}
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
      </Link>
    )
  }

  return (
    <section className="card-base p-5 md:p-6 grid gap-5 md:grid-cols-2" aria-label="Loan summary">
      <div className="flex items-center gap-4">
        <ProgressRing value={summary.progressPct} size={96} tone={ringTone(summary)} className="md:hidden" />
        <ProgressRing value={summary.progressPct} size={128} stroke={10} tone={ringTone(summary)} className="hidden md:inline-flex" />
        <div className="min-w-0">
          {paidOff ? (
            <>
              <p className="caps">Paid off</p>
              <p className="num mt-1 text-2xl break-words tabular-nums">{money(summary.paid)} paid</p>
              <p className="text-xs text-muted-foreground mt-1 break-words">
                {money(summary.interestPaid)} interest
                {summary.lastPaidAt ? ` · closed ${formatDate(summary.lastPaidAt)}` : ''}
              </p>
            </>
          ) : (
            <>
              <p className="caps">Remaining balance</p>
              <p className="num mt-1 text-2xl md:text-3xl break-words tabular-nums">{money(summary.payoffToday)}</p>
              <p className="text-xs text-muted-foreground mt-1 break-words">
                Pay off today · Principal left {money(summary.principalRemaining)} · Paid {money(summary.paid)}
              </p>
              {summary.scheduledRemaining !== summary.payoffToday && (
                <p className="text-xs text-muted-foreground mt-0.5 break-words">Scheduled: {money(summary.scheduledRemaining)}</p>
              )}
            </>
          )}
        </div>
      </div>

      <div className="space-y-3">
        {!paidOff && due && (
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Next payment</p>
                <p className="text-sm">{formatDate(due.date)}</p>
                <p className={`text-sm ${dueClass}`}>{dueText(summary)}</p>
              </div>
              <p className="num text-xl break-words text-right tabular-nums">{money(due.amount)}</p>
            </div>
            {due.paidSoFar > 0 && (
              <p className="text-xs text-muted-foreground mt-1">{money(due.paidSoFar)} of {money(due.totalDue)} paid</p>
            )}
            {overdue && <p className="text-xs text-accent mt-1">Overdue amount {money(overdue.amount)}</p>}
            {lateNote}
          </div>
        )}
        {waiting && (
          <div className="rounded-lg bg-muted px-3 py-2 text-sm flex items-center gap-3">
            <span className="min-w-0 break-words">{waiting}</span>
            {receiptUrl && (
              <a href={receiptUrl} target="_blank" rel="noreferrer" className="shrink-0">
                <img src={receiptUrl} alt="Receipt you attached" className="h-10 w-10 rounded object-cover" />
              </a>
            )}
          </div>
        )}
        {actions}
      </div>
    </section>
  )
}
