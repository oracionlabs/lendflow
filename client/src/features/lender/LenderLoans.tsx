import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import api from '@/lib/api'
import { RecordPaymentDialog, type PaymentInput } from './RecordPaymentDialog'
import { formatCents, useCurrency } from '@/lib/utils'
import { toast } from 'sonner'
import { CardSkeleton } from '@/components/shared/LoadingSkeleton'
import { type DashboardLoan } from '@/features/lender/CommitmentCard'
import { LOAN_PURPOSE_LABELS, manilaToday } from '@lendflow/shared'
import type { FundingCommitment } from '@lendflow/shared'
import { LayoutGrid, List, Search, TrendingUp, X } from 'lucide-react'
import { currencyTotals, LenderCollections, type DeskFigure } from '@/features/lender/LenderCollections'
import { BorrowerRequests } from '@/features/lender/BorrowerRequests'
import { borrowerLoanSummary, collectionBucket, type CollectionBucket } from '@/lib/loan-label'

interface CommitmentWithLoan extends FundingCommitment {
  loans: DashboardLoan
}

function formatDue(due: string) {
  return new Date(`${due}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

function personName(users: DashboardLoan['users']) {
  if (!users) return ''
  const row = Array.isArray(users) ? users[0] : users
  return row?.name ?? ''
}

function loanCode(id?: string) {
  if (!id) return ''
  return `L-${id.replace(/-/g, '').slice(-4).toUpperCase()}`
}

const activeStatuses = ['active', 'repaying', 'approved', 'funding', 'fully_funded']

type DeskLoan = {
  item: CommitmentWithLoan
  summary: ReturnType<typeof borrowerLoanSummary>
  bucket: CollectionBucket | null
}

const viewKey = 'lendflow:lender-loan-view'
const views = [
  { value: 'list', label: 'List', Icon: List },
  { value: 'grid', label: 'Grid', Icon: LayoutGrid },
] as const

type LoanView = typeof views[number]['value']

function typeLines(loan: DashboardLoan) {
  if (loan.loan_kind === 'product' && loan.product_name) return ['Product', loan.product_name]
  return ['Cash', LOAN_PURPOSE_LABELS[loan.purpose as keyof typeof LOAN_PURPOSE_LABELS] ?? loan.purpose]
}

function termLine(loan: DashboardLoan) {
  const count = loan.loan_schedule?.length ?? 0
  if (loan.repayment_type === 'dated' && count > 1) return `${count} dates`
  return `${loan.term_months} mo`
}

function paidOffOn(loan: DashboardLoan) {
  const dates = (loan.loan_schedule ?? []).map(row => row.paid_at).filter(Boolean) as string[]
  const latest = dates.sort().at(-1)?.slice(0, 10) ?? loan.maturity_date
  if (!latest) return ''
  return new Date(`${latest}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function LenderLoans() {
  return <LoanBook />
}

export function LoanBook({ requests = true, portfolioFigures }: { requests?: boolean; portfolioFigures?: DeskFigure[] }) {
  const currency = useCurrency()
  const qc = useQueryClient()
  const searchRef = useRef<HTMLInputElement>(null)
  const searchToggle = useRef<HTMLButtonElement>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  function closeSearch() {
    setSearchOpen(false)
    setQuery('')
    searchToggle.current?.focus()
  }
  const [view, setView] = useState<LoanView>(() => {
    try { return localStorage.getItem(viewKey) === 'grid' ? 'grid' : 'list' }
    catch { return 'list' }
  })
  function chooseView(value: LoanView) {
    setView(value)
    try { localStorage.setItem(viewKey, value) } catch { /* Keep the current view when storage is unavailable. */ }
  }
  const [bucket, setBucket] = useState<CollectionBucket | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const { data: commitments, isLoading } = useQuery({
    queryKey: ['lender-commitments'],
    queryFn: async () => {
      const { data } = await api.get<{ commitments: CommitmentWithLoan[] }>('/api/lender/commitments')
      return data.commitments ?? []
    },
  })

  const today = manilaToday()
  const rows = useMemo(() => (commitments ?? []).filter(item => item.loans).map((item): DeskLoan => {
    const summary = borrowerLoanSummary(item.loans, today)
    const due = summary.nextDue
    const bucket = due && activeStatuses.includes(item.loans.status) ? collectionBucket(due.date, today) : null
    return { item, summary, bucket }
  }), [commitments, today])

  const search = query.trim().toLowerCase()
  const matches = rows.filter(row => {
    if (bucket && row.bucket !== bucket) return false
    if (!search) return true
    const loan = row.item.loans
    return [personName(loan.users), loan.product_name, loan.purpose, loanCode(loan.id), typeLines(loan).join(' ')]
      .some(value => value?.toLowerCase().includes(search))
  })
  const active = matches.filter(row => activeStatuses.includes(row.item.loans.status))
    .sort((left, right) => (left.summary.nextDue?.date ?? '9999').localeCompare(right.summary.nextDue?.date ?? '9999'))
  const completed = matches.filter(row => row.item.loans.status === 'completed')
  const recordAction = ({ item }: DeskLoan) => item.loans.payment_channel === 'instapay'
    ? () => setSelectedId(item.id)
    : undefined
  const selected = rows.find(row => row.item.id === selectedId)?.item ?? null
  const collectionRows = rows.map(row => ({
    bucket: row.bucket, amount: row.summary.nextDue?.amount ?? 0, currency: row.item.loans.currency,
  }))
  const lentTotals = currencyTotals(active.map(({ item }) => ({ amount: item.amount, currency: item.loans.currency })), currency)
  const payoffTotals = currencyTotals(active.map(({ item, summary }) => ({ amount: summary.payoffToday, currency: item.loans.currency })), currency)
  const pay = useMutation({
    mutationFn: (payment: PaymentInput) => api.post(`/api/lender/loans/${selected?.loans.id}/record-payment`, payment),
    onSuccess: (_response, payment) => {
      qc.invalidateQueries({ queryKey: ['loan-activity', selected?.loans.id] })
      qc.invalidateQueries({ queryKey: ['lender-schedule', selected?.loans.id] })
      qc.invalidateQueries({ queryKey: ['lender-commitments'] })
      qc.invalidateQueries({ queryKey: ['lender-portfolio'] })
      setSelectedId(null)
      requestAnimationFrame(() => (searchRef.current ?? searchToggle.current)?.focus())
      toast.success(payment.extend_due_date ? 'Payment recorded and due date extended' : 'Payment recorded')
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not record the payment'
      toast.error(msg)
    },
  })

  if (isLoading) return (
    <div className="mx-auto max-w-6xl space-y-3 px-6">
      {Array.from({ length: 6 }).map((_, i) => <CardSkeleton key={i} />)}
    </div>
  )

  return (
    <div className="mx-auto max-w-6xl">
      {requests && <BorrowerRequests />}
      <LenderCollections rows={collectionRows} selected={bucket} onSelect={setBucket}
        fallbackCurrency={currency} portfolioFigures={portfolioFigures} />
      {!!commitments?.length && (
        <div className="px-6 pb-3 pt-2">
          <div className="flex flex-wrap items-center justify-end gap-2">
            {bucket && (
              <button type="button" onClick={() => setBucket(null)}
                className="mr-auto min-h-11 rounded-none px-3 text-sm font-semibold text-accent hover:bg-card">
                All loans
              </button>
            )}
            <div className="flex min-w-0 flex-1 basis-56 items-center justify-end gap-2">
              <div id="loan-search-panel" hidden={!searchOpen} className="min-w-0 flex-1 sm:max-w-xs">
                {searchOpen && (
                  <div className="relative">
                    <label className="sr-only" htmlFor="loan-search">Search loans</label>
                    <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <input
                      id="loan-search"
                      ref={searchRef}
                      type="search"
                      autoFocus
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      onKeyDown={event => {
                        if (event.key !== 'Escape') return
                        event.preventDefault()
                        closeSearch()
                      }}
                      placeholder="Search loans"
                      className="min-h-11 w-full rounded-none border border-border bg-card py-2 pr-3 pl-9 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </div>
                )}
              </div>
              <button ref={searchToggle} type="button"
                aria-label={searchOpen ? 'Close search' : 'Search loans'}
                aria-expanded={searchOpen} aria-controls="loan-search-panel"
                title={searchOpen ? 'Close search' : 'Search loans'}
                onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}
                className={`inline-flex size-11 shrink-0 items-center justify-center rounded-none border border-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${searchOpen ? 'bg-foreground text-background' : 'bg-card hover:bg-muted'}`}>
                {searchOpen ? <X className="size-4" aria-hidden="true" /> : <Search className="size-4" aria-hidden="true" />}
              </button>
              <div role="group" aria-label="Loan layout" className="inline-flex gap-0.5 rounded-none border border-border bg-muted/50 p-0.5">
                {views.map(({ value, label, Icon }) => (
                  <button key={value} type="button" aria-pressed={view === value} onClick={() => chooseView(value)}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-none px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${view === value ? 'bg-foreground text-background shadow-sm' : 'text-muted-foreground hover:bg-card hover:text-foreground'}`}>
                    <Icon className="size-4" aria-hidden="true" />{label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {!commitments?.length ? (
        <div id="lender-loan-results" className="px-6 py-16 text-center">
          <TrendingUp className="mx-auto h-10 w-10 text-muted-foreground" />
          <p className="mt-3 font-medium">No loans yet</p>
          <p className="mt-1 text-sm text-muted-foreground">Accept a request or originate a new loan</p>
          <div className="mt-4 flex justify-center gap-3">
            <Link to="/lender/requests" className="button-primary px-5">View requests</Link>
            <Link to="/lender/new-loan" className="min-h-12 px-5 text-sm font-semibold">New loan</Link>
          </div>
        </div>
      ) : (
        <div>
          <div id="lender-loan-results" className="min-w-0 overflow-x-auto">
            <p role="status" className="sr-only">{active.length + completed.length} matching loans</p>
            {active.length === 0 && completed.length === 0 ? (
              <p className="px-6 py-4 text-sm text-muted-foreground">No loans match the current filters.</p>
            ) : view === 'grid' ? (
              <div className="space-y-5 px-6">
                {[{ title: 'Active', loans: active }, { title: 'Completed', loans: completed }]
                  .filter(group => group.loans.length > 0)
                  .map(({ title, loans }) => (
                    <section key={title} aria-label={`${title} loans`}>
                      <h2 className="caps mb-2">{title} · {loans.length}</h2>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {loans.map(row => <PortfolioCard key={row.item.id} row={row} onRecord={title === 'Active' ? recordAction(row) : undefined} />)}
                      </div>
                      {title === 'Active' && (
                        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-2 text-sm">
                          <div><dt className="text-xs text-muted-foreground">Total lent</dt><dd className="num">{lentTotals.join(' · ')}</dd></div>
                          <div><dt className="text-xs text-muted-foreground">Total payoff today</dt><dd className="num">{payoffTotals.join(' · ')}</dd></div>
                        </dl>
                      )}
                    </section>
                  ))}
              </div>
            ) : (
              <table className="w-full min-w-[760px] text-left">
                <thead>
                  <tr className="border-b border-foreground text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
                    <th className="px-6 py-2 font-semibold">Borrower</th>
                    <th className="px-3 py-2 font-semibold">Type</th>
                    <th className="px-3 py-2 font-semibold">Lent</th>
                    <th className="px-3 py-2 font-semibold">Rate · term</th>
                    <th className="px-3 py-2 font-semibold">Payoff today</th>
                    <th className="px-3 py-2 font-semibold">Next payment</th>
                    <th className="px-6 py-2" />
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td colSpan={7} className="px-6 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-[0.16em]">Active · {active.length}</td>
                  </tr>
                  {active.map(row => (
                    <PortfolioRow key={row.item.id} row={row} onRecord={recordAction(row)} />
                  ))}
                  {active.length > 0 && <tr className="border-t border-foreground">
                    <td className="px-6 py-3 text-[11px] font-semibold uppercase tracking-[0.16em]">Total</td>
                    <td />
                    <td className="num px-3 py-3">{lentTotals.map(value => <span className="block" key={value}>{value}</span>)}</td>
                    <td />
                    <td className="num px-3 py-3">{payoffTotals.map(value => <span className="block" key={value}>{value}</span>)}</td>
                    <td colSpan={2} />
                  </tr>}
                  {completed.length > 0 && (
                    <>
                      <tr>
                        <td colSpan={7} className="px-6 pb-1 pt-6 text-[11px] font-semibold uppercase tracking-[0.16em]">Completed · {completed.length}</td>
                      </tr>
                      {completed.map(row => (
                        <PortfolioRow key={row.item.id} row={row} />
                      ))}
                    </>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {selected && (
            <RecordPaymentDialog
              key={selected.id}
              rows={selected.loans.loan_schedule ?? []}
              rate={selected.loans.interest_rate}
              currency={selected.loans.currency}
              pending={pay.isPending}
              onClose={() => setSelectedId(null)}
              onRecord={payment => pay.mutate(payment)}
            />
          )}
        </div>
      )}
    </div>
  )
}

function PortfolioRow({ row, onRecord }: { row: DeskLoan; onRecord?: () => void }) {
  const { item, summary } = row
  const navigate = useNavigate()
  const detailPath = `/lender/commitments/${item.id}`
  const loan = item.loans
  const currency = loan.currency
  const { payoffToday, scheduledRemaining } = summary
  const [kind, detail] = typeLines(loan)

  return (
    <tr
      className="cursor-pointer border-b border-border align-top hover:bg-card"
      onClick={event => {
        if (event.target instanceof Element && event.target.closest('a, button')) return
        if (window.getSelection()?.type === 'Range') return
        navigate(detailPath)
      }}
    >
      <td className="px-6 py-3">
        <Link to={detailPath} className="font-medium hover:underline">{personName(loan.users) || 'Borrower'}</Link>
        <p className="text-[12px] text-muted-foreground">{loanCode(loan.id)}</p>
      </td>
      <td className="px-3 py-3 text-[13px]">
        <p>{kind}</p>
        <p className="text-muted-foreground">{detail}</p>
      </td>
      <td className="num px-3 py-3">{formatCents(item.amount, currency)}</td>
      <td className="px-3 py-3 text-[13px]">
        <p>{((loan.interest_rate ?? 0) * 100).toFixed(1)}%</p>
        <p className="text-muted-foreground">{termLine(loan)}</p>
      </td>
      <td className="num px-3 py-3">{formatCents(payoffToday, currency)}</td>
      <td className="px-3 py-3 text-[13px]">
        <NextPayment row={row} />
      </td>
      <td className="px-6 py-3 text-right">
        {onRecord && scheduledRemaining > 0 && (
          <button type="button" onClick={onRecord} className="text-[13px] font-semibold text-accent">Record payment</button>
        )}
      </td>
    </tr>
  )
}

function NextPayment({ row: { item, summary } }: { row: DeskLoan }) {
  const loan = item.loans
  if (loan.status === 'completed') return <p className="text-muted-foreground">Paid off {paidOffOn(loan)}</p>
  const next = summary.nextDue
  if (!next) return <p className="text-muted-foreground">No payment due</p>
  const gap = next.daysTo
  const installments = loan.loan_schedule ?? []
  const isFinal = installments.length > 1 && installments.every(row => row.installment_number <= (next.installmentNumber ?? 0))
  return (
    <>
      <p className={gap < 0 ? 'text-accent' : undefined}>{formatDue(next.date)} · {gap === 0 ? 'today' : gap < 0 ? `${Math.abs(gap)}d late` : `${gap}d`}</p>
      <p className="num break-words">{formatCents(next.amount, loan.currency)}{isFinal ? ' · final' : ''}</p>
    </>
  )
}

function PortfolioCard({ row, onRecord }: { row: DeskLoan; onRecord?: () => void }) {
  const { item, summary } = row
  const loan = item.loans
  const [kind, detail] = typeLines(loan)
  const name = personName(loan.users) || 'Borrower'
  return (
    <article aria-label={name} className="flex min-w-0 flex-col rounded-none border border-border bg-card">
      <Link to={`/lender/commitments/${item.id}`}
        className="block flex-1 space-y-3 rounded-none p-4 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="break-words text-sm font-semibold">{name}</h3>
            <p className="break-words text-xs text-muted-foreground">{kind} · {detail}</p>
          </div>
          {loan.id && <span className="shrink-0 text-xs text-muted-foreground">{loanCode(loan.id)}</span>}
        </div>
        <dl className="grid grid-cols-2 gap-3 border-t border-border pt-3 text-sm">
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">Lent</dt><dd className="num break-words">{formatCents(item.amount, loan.currency)}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">Payoff today</dt><dd className="num break-words">{formatCents(summary.payoffToday, loan.currency)}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">Next payment</dt><dd><NextPayment row={row} /></dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">Rate · term</dt><dd>{((loan.interest_rate ?? 0) * 100).toFixed(1)}% · {termLine(loan)}</dd></div>
        </dl>
      </Link>
      {onRecord && summary.scheduledRemaining > 0 && (
        <button type="button" onClick={onRecord}
          className="min-h-11 rounded-none border-t border-border px-4 text-left text-sm font-semibold text-accent hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          Record payment
        </button>
      )}
    </article>
  )
}
