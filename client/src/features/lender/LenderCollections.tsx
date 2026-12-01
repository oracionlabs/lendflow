import { formatCents } from '@/lib/utils'
import type { CollectionBucket } from '@/lib/loan-label'

export interface DeskFigure {
  label: string
  value: string | number | string[]
  accent?: boolean
}

const collections: { bucket: CollectionBucket; label: string }[] = [
  { bucket: 'today', label: 'Due today' },
  { bucket: 'overdue', label: 'Overdue' },
  { bucket: 'upcoming', label: 'Next 7 days' },
]

export function currencyTotals(rows: { amount: number; currency?: string }[], fallback: string): string[] {
  const totals = new Map<string, number>()
  for (const row of rows) {
    const currency = row.currency || fallback
    totals.set(currency, (totals.get(currency) ?? 0) + row.amount)
  }
  if (!totals.size) return [formatCents(0, fallback)]
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => formatCents(amount, currency))
}

export function LenderCollections({ rows, selected, onSelect, fallbackCurrency, portfolioFigures = [] }: {
  rows: { bucket: CollectionBucket | null; amount: number; currency?: string }[]
  selected: CollectionBucket | null
  onSelect: (bucket: CollectionBucket | null) => void
  fallbackCurrency: string
  portfolioFigures?: DeskFigure[]
}) {
  const labelStyle = 'text-[11px] leading-tight text-muted-foreground'
  const valueStyle = 'num mt-0.5 break-words text-sm leading-tight tabular-nums sm:text-base'

  return (
    <section aria-label="Loan totals">
      <div className={`mx-4 grid grid-cols-3 items-start gap-x-2 gap-y-2 border-y border-border px-2 py-2 sm:mx-6 sm:px-3 ${portfolioFigures.length ? 'md:grid-cols-6' : ''}`}>
        {portfolioFigures.map(({ label, value, accent }) => (
          <div key={label} className="min-w-0 px-1.5">
            <p className={labelStyle}>{label}</p>
            <p className={`${valueStyle} ${accent ? 'text-accent' : ''}`}>
              {Array.isArray(value) ? value.map(amount => <span key={amount} className="block">{amount}</span>) : value}
            </p>
          </div>
        ))}
        {collections.map(({ bucket, label }) => {
          const matching = rows.filter(row => row.bucket === bucket)
          const active = selected === bucket
          return (
            <button key={bucket} type="button" aria-pressed={active} aria-controls="lender-loan-results"
              onClick={() => onSelect(active ? null : bucket)}
              className={`min-h-11 min-w-0 rounded-none px-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? 'bg-card ring-1 ring-inset ring-foreground' : 'hover:bg-card'}`}>
              <span className={`block ${labelStyle}`}>{label}</span>
              <span className={`block ${valueStyle} ${bucket === 'overdue' && matching.length ? 'text-accent' : ''}`}>
                {currencyTotals(matching, fallbackCurrency).map(amount => <span key={amount} className="block">{amount}</span>)}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
