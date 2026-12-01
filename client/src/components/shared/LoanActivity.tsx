import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import api from '@/lib/api'
import { formatCents, formatDate } from '@/lib/utils'

interface Activity {
  id: number
  actor_role: 'lender'
  actor?: { name: string } | null
  kind: 'payment_extension' | 'early_payoff'
  recorded_at: string
  principal_paid: number
  interest_paid: number
  old_due_date: string | null
  new_due_date: string | null
  interest_added: number
  interest_saved: number
  remaining_balance: number
}

export function LoanActivity({ loanId, currency, statement = false }: {
  loanId: string
  currency?: string
  statement?: boolean
}) {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['loan-activity', loanId],
    queryFn: async () => (await api.get<{ events: Activity[] }>(`/api/loans/${loanId}/activity`)).data.events,
  })
  const money = (amount: number) => formatCents(amount, currency)
  const calendarDate = (date: string) => formatDate(`${date}T00:00:00`)

  async function downloadStatement() {
    try {
      const { data: csv } = await api.get<Blob>(`/api/loans/${loanId}/statement`, { responseType: 'blob' })
      const url = URL.createObjectURL(csv)
      const link = document.createElement('a')
      link.href = url
      link.download = `loan-${loanId}-statement.csv`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      toast.error('Could not download the loan statement')
    }
  }

  return (
    <section aria-label="Loan activity" className="card-base space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Loan activity</h2>
        {statement && (
          <button type="button" onClick={() => void downloadStatement()}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-medium hover:bg-muted">
            <Download className="size-4" aria-hidden="true" /> Download statement
          </button>
        )}
      </div>
      {isPending && <p className="text-sm text-muted-foreground">Loading activity…</p>}
      {isError && (
        <div className="flex items-center gap-2 text-sm">
          <p>Could not load loan activity.</p>
          <button type="button" onClick={() => void refetch()} className="min-h-11 px-2 font-semibold">Retry</button>
        </div>
      )}
      {!isPending && !isError && <p className="text-xs text-muted-foreground">This timeline tracks recorded partial payments with extensions and early payoffs. Check the schedule for other payments and older records.</p>}
      {data?.length === 0 && <p className="text-sm text-muted-foreground">No activity has been recorded here yet.</p>}
      {data && data.length > 0 && (
        <ol className="divide-y divide-border">
          {data.map(event => (
            <li key={event.id} className="space-y-1 py-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="font-medium">{event.kind === 'payment_extension' ? 'Partial payment and extension' : 'Early payoff'}</p>
                <p className="text-xs text-muted-foreground">{event.actor?.name ?? 'Lender'} · {formatDate(event.recorded_at)}</p>
              </div>
              <p>Recorded {money(event.principal_paid + event.interest_paid)} · Principal {money(event.principal_paid)} · Interest {money(event.interest_paid)}</p>
              {event.old_due_date && event.new_due_date && (
                <p>Due date moved from {calendarDate(event.old_due_date)} to {calendarDate(event.new_due_date)}</p>
              )}
              {event.kind === 'payment_extension'
                ? <p>Interest added {money(event.interest_added)} · Scheduled balance {money(event.remaining_balance)}</p>
                : <p>Interest saved {money(event.interest_saved)} · Scheduled balance {money(event.remaining_balance)}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
