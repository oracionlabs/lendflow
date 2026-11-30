import { useState } from 'react'
import { addCalendarDays, isCalendarDate, manilaToday, quoteAdvance } from '@lendflow/shared'
import { Modal } from '@/components/shared/Modal'
import { formatCents } from '@/lib/utils'
import { expectedFullPayment, type PayableRow } from './PaidInFullDialog'

export interface PaymentInput {
  mode: 'partial' | 'full' | 'installment' | 'advance'
  amount?: number
  schedule_id?: string
  received_date?: string
  method?: string
  note?: string
  extend_due_date?: string
  full_payoff?: boolean
}

type PaymentRow = PayableRow & { due_date: string }

export function RecordPaymentDialog({ rows, rate, currency, pending, onClose, onRecord }: {
  rows: PaymentRow[]
  rate: number
  currency?: string
  pending: boolean
  onClose: () => void
  onRecord: (payment: PaymentInput) => void
}) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState('')
  const [received, setReceived] = useState(manilaToday)
  const [method, setMethod] = useState('')
  const [note, setNote] = useState('')
  const { expected } = expectedFullPayment(rows)
  const advance = quoteAdvance(rows.map(row => ({
    ...row,
    principal_due: row.principal_due ?? row.total_due,
    interest_due: row.interest_due ?? 0,
  })), rate)
  const earlyPayoff = advance && advance.interest_saved > 0 ? advance.payoff_amount : null
  const cents = Math.round(Number(amount) * 100)
  const validAmount = Number.isSafeInteger(cents) && cents > 0 && cents <= expected
  const fullEarly = validAmount && cents === earlyPayoff
  const partial = validAmount && cents < expected && !fullEarly
  const currentDue = rows.filter(row => !['paid', 'waived'].includes(row.status) && row.total_due > (row.total_paid ?? 0))
    .map(row => row.due_date).sort().at(-1)
  const showDate = partial && Boolean(currentDue)
  const validDate = !showDate || !date || (isCalendarDate(date) && date > (currentDue ?? ''))
  const fmt = (value: number) => formatCents(value, currency)
  const field = 'min-h-11 w-full rounded-lg border bg-background px-3 text-sm'

  return (
    <Modal open onClose={() => { if (!pending) onClose() }} labelledBy="record-payment-title">
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault()
        if (pending || !validAmount || !validDate) return
        onRecord({
          mode: fullEarly ? 'advance' : partial ? 'partial' : 'full',
          amount: cents,
          full_payoff: fullEarly || undefined,
          extend_due_date: showDate && date ? date : undefined,
          received_date: received,
          method,
          note,
        })
      }}>
        <h2 id="record-payment-title" className="font-serif text-[27px] leading-tight">Record payment</h2>
        <p className="text-sm text-muted-foreground">
          Scheduled balance {fmt(expected)}.{earlyPayoff !== null && ` Early payoff today ${fmt(earlyPayoff)}.`}
        </p>
        <label className="block text-sm" htmlFor="record-payment-amount">Amount received</label>
        <input id="record-payment-amount" type="number" step="0.01" min="0.01" max={expected / 100}
          autoFocus required className={field} value={amount} onChange={event => setAmount(event.target.value)} />
        {validAmount && <p className="text-sm" aria-live="polite">{partial ? 'Partial payment' : 'Full payment'}</p>}
        {showDate && currentDue && (
          <>
            <label className="block text-sm" htmlFor="record-payment-extension">Extend due date (optional)</label>
            <input id="record-payment-extension" type="date" min={addCalendarDays(currentDue, 1)}
              className={field} value={date} onChange={event => setDate(event.target.value)} />
            <p className="text-xs text-muted-foreground">Extra days add interest on the principal left after this payment.</p>
          </>
        )}
        <label className="block text-sm" htmlFor="record-received">Date received</label>
        <input id="record-received" type="date" required className={field} value={received} onChange={event => setReceived(event.target.value)} />
        <label className="block text-sm" htmlFor="record-method">Method</label>
        <select id="record-method" className={field} value={method} onChange={event => setMethod(event.target.value)}>
          <option value="">Select method</option>
          {['InstaPay', 'Cash', 'Bank transfer'].map(value => <option key={value}>{value}</option>)}
        </select>
        <label className="block text-sm" htmlFor="record-note">Note (optional)</label>
        <input id="record-note" className={field} value={note} onChange={event => setNote(event.target.value)} />
        <div className="flex gap-3 pt-2">
          <button type="button" disabled={pending} onClick={onClose} className="min-h-11 px-2 text-sm font-semibold">Cancel</button>
          <button type="submit" disabled={pending || !validAmount || !validDate} className="button-primary flex-1">
            {pending ? 'Recording…' : validAmount ? `Record ${fmt(cents)}` : 'Record payment'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
