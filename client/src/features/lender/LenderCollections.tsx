import { Link } from 'react-router-dom'
import { formatCents, formatDate } from '@/lib/utils'
import { collectionBucket, loanBalance } from '@/lib/loan-label'
import { LOAN_PURPOSE_LABELS } from '@lendflow/shared'
import type { DashboardLoan } from './CommitmentCard'
import { ChevronRight } from 'lucide-react'

interface CollectionCommitment {
  id: string
  loans?: DashboardLoan | null
}

interface CollectionRow {
  id: string
  bucket: 'overdue' | 'today' | 'upcoming'
  due: string
  amount: number
  currency?: string
  name: string
  title: string
}

function personName(users: DashboardLoan['users']): string {
  if (!users) return ''
  const row = Array.isArray(users) ? users[0] : users
  return row?.name ?? ''
}

function rowsFor(commitments: CollectionCommitment[]): CollectionRow[] {
  const rows: CollectionRow[] = []
  for (const commitment of commitments) {
    const loan = commitment.loans
    if (!loan) continue
    const balance = loanBalance(loan.loan_schedule)
    if (!balance.nextDue || balance.remaining <= 0) continue
    const bucket = collectionBucket(balance.nextDue)
    if (!bucket) continue
    const next = [...(loan.loan_schedule ?? [])]
      .filter(row => !['paid', 'waived'].includes(row.status) && row.due_date === balance.nextDue)
      [0]
    const amount = next ? Math.max(0, next.total_due - (next.total_paid ?? 0)) : balance.remaining
    const title = loan.loan_kind === 'product' && loan.product_name
      ? loan.product_name
      : (LOAN_PURPOSE_LABELS[loan.purpose] ?? loan.purpose)
    rows.push({
      id: commitment.id,
      bucket,
      due: balance.nextDue,
      amount,
      currency: loan.currency,
      name: personName(loan.users) || title,
      title,
    })
  }
  return rows.sort((a, b) => a.due.localeCompare(b.due))
}

function CollectionList({ title, rows, empty }: { title: string; rows: CollectionRow[]; empty?: string }) {
  return (
    <div>
      <div className="flex items-end justify-between border-b border-foreground px-6 pb-2.5">
        <p className="caps">{title}</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-6 py-4 text-[12.5px] text-muted-foreground">{empty}</p>
      ) : rows.map(row => (
        <Link key={row.id} to={`/lender/commitments/${row.id}`} className="flex min-h-14 items-center gap-3 border-b border-border px-6 hover:bg-card">
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-medium">{row.name}</span>
            <span className="block text-[12.5px] text-muted-foreground">{row.title} · {formatDate(row.due)}</span>
          </span>
          <span className="num text-lg">{formatCents(row.amount, row.currency)}</span>
          <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
        </Link>
      ))}
    </div>
  )
}

export interface DeskFigure {
  label: string
  value: string | number
  accent?: boolean
}

export function LenderCollections({ commitments, figuresOnly = false, portfolioFigures = [] }: {
  commitments: CollectionCommitment[]
  figuresOnly?: boolean
  portfolioFigures?: DeskFigure[]
}) {
  const rows = rowsFor(commitments)
  const dueToday = rows.filter(row => row.bucket === 'today')
  const upcoming = rows.filter(row => row.bucket === 'upcoming')
  const overdue = rows.filter(row => row.bucket === 'overdue')
  const currency = rows.find(row => row.currency)?.currency ?? commitments.find(item => item.loans?.currency)?.loans?.currency
  const sum = (list: CollectionRow[]) => list.reduce((total, row) => total + row.amount, 0)

  const figures = [
    ...portfolioFigures,
    { label: 'Due today', value: formatCents(sum(dueToday), currency) },
    { label: 'Overdue', value: formatCents(sum(overdue), currency), accent: overdue.length > 0 },
    { label: 'Next 7 days', value: formatCents(sum(upcoming), currency) },
  ]

  return (
    <section aria-label="Loan totals">
      <dl className={`mx-4 grid grid-cols-3 gap-x-3 gap-y-2 border-y border-border px-2 py-2 sm:mx-6 sm:px-3 ${portfolioFigures.length ? 'md:grid-cols-6' : ''}`}>
        {figures.map(({ label, value, accent }) => (
          <div key={label} className="min-w-0">
            <dt className="text-[11px] leading-tight text-muted-foreground">{label}</dt>
            <dd className={`num mt-0.5 break-words text-sm leading-tight tabular-nums sm:text-base ${accent ? 'text-accent' : ''}`}>{value}</dd>
          </div>
        ))}
      </dl>
      {!figuresOnly && (
        <>
          <CollectionList title="Due today" rows={dueToday} empty="Nothing due today." />
          <CollectionList title="Upcoming" rows={upcoming} empty="Nothing due in the next 7 days." />
          {overdue.length > 0 && <CollectionList title="Overdue" rows={overdue} />}
        </>
      )}
    </section>
  )
}
