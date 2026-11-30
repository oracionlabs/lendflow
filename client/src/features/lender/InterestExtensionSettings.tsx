import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { parseInterestExtension, type InterestExtension } from '@lendflow/shared'
import api from '@/lib/api'
import { toast } from 'sonner'
import { CalendarClock } from 'lucide-react'
import { Modal } from '@/components/shared/Modal'

interface Props {
  commitmentId: string
  rule?: InterestExtension | null
}

export function InterestExtensionSettings({ commitmentId, rule }: Props) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  const [mode, setMode] = useState<InterestExtension['mode']>(rule?.mode ?? 'custom')
  const [duration, setDuration] = useState(rule && 'duration' in rule ? String(rule.duration) : '')
  const fixed = mode === 'days' || mode === 'weeks'
  const nextRule = parseInterestExtension({ mode, duration: Number(duration) })
  const save = useMutation({
    mutationFn: (value: InterestExtension) => api.put(`/api/lender/commitments/${commitmentId}/interest-extension`, value),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['commitment', commitmentId] })
      close()
      toast.success('Interest extension option saved')
    },
    onError: (error: { response?: { data?: { error?: string } } }) =>
      toast.error(error.response?.data?.error ?? 'Could not save the interest extension option'),
  })

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label="Interest extension settings"
        title="Interest extension settings"
        aria-haspopup="dialog"
        onClick={() => {
          setMode(rule?.mode ?? 'custom')
          setDuration(rule && 'duration' in rule ? String(rule.duration) : '')
          setOpen(true)
        }}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CalendarClock className="size-5" aria-hidden="true" />
      </button>
      <Modal open={open} onClose={() => { if (!save.isPending) close() }} labelledBy="interest-extension-title">
        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault()
            if (nextRule && !save.isPending) save.mutate(nextRule)
          }}
        >
          <h2 id="interest-extension-title" className="font-serif text-[27px] leading-tight tracking-tight">Pay interest and extend</h2>
          <p className="text-sm text-muted-foreground">Choose how the borrower can move the principal due date when they pay interest.</p>
          <label className="block text-sm font-medium" htmlFor="interest-extension-mode">Extension option</label>
          <select
            id="interest-extension-mode"
            autoFocus
            className="min-h-11 w-full rounded-lg border bg-background px-3"
            value={mode}
            onChange={event => setMode(event.target.value as InterestExtension['mode'])}
            disabled={save.isPending}
          >
            <option value="days">Fixed number of days</option>
            <option value="weeks">Fixed number of weeks</option>
            <option value="custom">Borrower chooses a date</option>
            <option value="disabled">Disabled</option>
          </select>
          {fixed && (
            <>
              <label className="block text-sm font-medium" htmlFor="interest-extension-duration">Number of {mode}</label>
              <input
                id="interest-extension-duration"
                type="number"
                min={1}
                max={mode === 'days' ? 3650 : 520}
                required
                className="min-h-11 w-full rounded-lg border bg-background px-3"
                value={duration}
                onChange={event => setDuration(event.target.value)}
                disabled={save.isPending}
              />
              <p className="text-sm text-muted-foreground">The extension starts from the later of today and the current principal due date.</p>
            </>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button type="button" onClick={close} disabled={save.isPending} className="min-h-11 px-2 text-sm font-semibold">
              Cancel
            </button>
            <button type="submit" className="button-primary min-h-11 px-4" disabled={!nextRule || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save extension option'}
            </button>
          </div>
        </form>
      </Modal>
    </>
  )
}
