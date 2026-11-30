import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import api from '@/lib/api'
import { useAuth } from '@/context/AuthContext'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { EmptyState } from '@/components/shared/EmptyState'
import { formatCents, formatDate, useCurrency } from '@/lib/utils'
import { borrowerLoanSummary, loanTitle } from '@/lib/loan-label'
import { LoanSummaryCard } from './LoanSummaryCard'
import { LoanSummarySkeleton } from '@/components/shared/LoadingSkeleton'
import { BorrowerTotals } from './BorrowerTotals'
import type { BorrowerLoanScheduleEmbed, Loan, PendingBorrowerRequest } from '@lendflow/shared'

interface BorrowerLoan extends Loan {
  funding_commitments?: { users?: { name?: string } | { name?: string }[] | null }[]
  loan_schedule?: BorrowerLoanScheduleEmbed[]
  pending_requests?: PendingBorrowerRequest[]
}
import { Search, ArrowRight, Clock, ChevronRight } from 'lucide-react'

export function BorrowerDashboard() {
  useCurrency() // subscribe to currency changes
  const { user } = useAuth()

  const { data: loans, isLoading, isError, refetch } = useQuery({
    queryKey: ['borrower-loans'],
    queryFn: async () => {
      const { data } = await api.get<{ loans: BorrowerLoan[] }>('/api/loans')
      return data.loans
    },
  })

  const activeLoans = loans?.filter(l => ['active', 'repaying', 'approved', 'funding', 'fully_funded'].includes(l.status)) ?? []
  const pendingApps = loans?.filter(l => ['submitted', 'under_review'].includes(l.status)) ?? []
  const pastLoans = loans?.filter(l => ['completed', 'rejected', 'cancelled', 'defaulted'].includes(l.status)) ?? []

  const summaries = activeLoans.map(loan => ({ loan, summary: borrowerLoanSummary(loan) }))
  const nextPayment = summaries
    .filter(item => item.summary.nextDue)
    .sort((a, b) => a.summary.nextDue!.date.localeCompare(b.summary.nextDue!.date))[0]
  const single = summaries.length === 1 && summaries[0].summary.state !== 'pending'
  const daysLeft = nextPayment?.summary.nextDue?.daysTo ?? null

  return (
    <div className="mx-auto max-w-4xl space-y-7 px-6 md:px-0">
      {/* Greeting */}
      <div>
        <h1 className="page-heading">Hi, {user?.name?.split(' ')[0]} 👋</h1>
        <p className="text-sm text-muted-foreground mt-1.5">
          {loans?.length === 0 ? 'Ready to find a lender?' : 'What you still owe, what you have paid, and what is late.'}
        </p>
      </div>

      {!!loans?.length && <BorrowerTotals loans={loans} />}

      {isError && (
        <div className="card-base p-5 space-y-3">
          <p className="font-medium">Could not load your loans. Try again.</p>
          <button type="button" onClick={() => refetch()} className="min-h-11 rounded-lg border px-4 text-sm font-medium">Retry</button>
        </div>
      )}

      {isLoading && <LoanSummarySkeleton />}

      {/* Next payment card (several loans only; a single loan gets the full summary below) */}
      {nextPayment && daysLeft !== null && !single && (
        <Link to={`/borrower/loans/${nextPayment.loan.id}`}
          className={`block rounded-2xl p-5 md:p-6 text-white shadow-card-md active:scale-[0.99] transition-transform ${
            nextPayment.summary.overdue ? 'bg-red-500' : daysLeft <= 3 ? 'bg-amber-500' : 'bg-gradient-to-br from-primary to-violet-700'
          }`}>
          <p className="text-xs text-white/80 font-medium uppercase tracking-wide">
            {nextPayment.summary.overdue
              ? `${nextPayment.summary.overdue.days} day${nextPayment.summary.overdue.days === 1 ? '' : 's'} overdue`
              : daysLeft === 0 ? 'Payment due today' : `Payment in ${daysLeft} day${daysLeft !== 1 ? 's' : ''}`}
          </p>
          <p className="text-3xl sm:text-4xl font-bold mt-1 tabular-nums break-words">{formatCents(nextPayment.summary.nextDue!.amount, nextPayment.loan.currency)}</p>
          <div className="flex items-center justify-between mt-2 gap-3">
            <p className="text-sm text-white/80 break-words">
              {loanTitle(nextPayment.loan)} · due {formatDate(nextPayment.summary.nextDue!.date)}
            </p>
            <ArrowRight className="h-4 w-4 text-white/60 shrink-0" />
          </div>
        </Link>
      )}

      {single && (
        <Link to={`/borrower/loans/${summaries[0].loan.id}`} className="block">
          <LoanSummaryCard loan={summaries[0].loan} summary={summaries[0].summary} pending={summaries[0].loan.pending_requests} />
        </Link>
      )}

      {/* CTA — Find a Lender */}
      {!isLoading && !pendingApps.length && (
        <Link to="/borrower/lenders"
          className="flex items-center justify-between rounded-2xl p-5 hover:brightness-105 transition-all active:scale-[0.99]"
          style={{ background: 'hsl(var(--lime))' }}>
          <div>
            <p className="font-semibold text-foreground">Find a Lender</p>
            <p className="text-sm text-foreground/70 mt-0.5">Browse available lenders and their terms</p>
          </div>
          <div className="h-10 w-10 rounded-full bg-black/10 flex items-center justify-center">
            <Search className="h-5 w-5 text-foreground" />
          </div>
        </Link>
      )}

      {/* Pending applications */}
      {pendingApps.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold text-sm">Applications</h2>
            <Link to="/borrower/loans" className="text-xs text-primary">View all</Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {pendingApps.map(loan => (
              <Link key={loan.id} to={`/borrower/loans/${loan.id}`}
                className="flex items-center justify-between gap-3 card-base interactive-card p-4">
                <div className="min-w-0">
                  <p className="font-medium text-sm break-words">{loanTitle(loan)}</p>
                  <p className="text-xs text-muted-foreground">{formatCents(loan.amount_requested, loan.currency)} · {loan.term_months}mo</p>
                  {/* Status bar */}
                  {['submitted', 'under_review'].includes(loan.status) && (
                    <div className="flex items-center gap-1 mt-1.5">
                      <Clock className="h-3 w-3 text-amber-500" />
                      <span className="text-[11px] text-amber-600 font-medium capitalize">{loan.status.replace('_', ' ')}</span>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge status={loan.status} />
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Active loans */}
      {activeLoans.length > 0 && !single && (
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold text-sm">Active Loans</h2>
            <Link to="/borrower/loans" className="text-xs text-primary">View all</Link>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {summaries.map(({ loan, summary }) => (
              summary.state === 'pending' ? (
                <Link key={loan.id} to={`/borrower/loans/${loan.id}`} className="block">
                  <LoanSummaryCard loan={loan} summary={summary} />
                </Link>
              ) : (
                <LoanSummaryCard key={loan.id} compact loan={loan} summary={summary} pending={loan.pending_requests} />
              )
            ))}
          </div>
        </section>
      )}

      {/* Empty */}
      {!isLoading && !loans?.length && (
        <EmptyState
          icon={Search}
          title="No loans yet"
          description="Browse lenders to find the right terms for you."
          action={
            <Link to="/borrower/lenders" className="rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-white hover:bg-primary/90">
              Browse Lenders
            </Link>
          }
        />
      )}

      {/* Past loans — compact */}
      {pastLoans.length > 0 && (
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-semibold text-sm text-muted-foreground">Past</h2>
          </div>
          <div className="space-y-1">
            {pastLoans.slice(0, 3).map(loan => (
              <Link key={loan.id} to={`/borrower/loans/${loan.id}`}
                className="flex items-center justify-between rounded-xl px-4 py-3 hover:bg-muted transition-colors">
                <div>
                  <p className="text-sm font-medium break-words">{loanTitle(loan)}</p>
                  <p className="text-xs text-muted-foreground">{formatCents(loan.amount_requested, loan.currency)} · {formatDate(loan.created_at)}</p>
                </div>
                <StatusBadge status={loan.status} />
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
