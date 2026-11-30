import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

type Tone = 'primary' | 'overdue' | 'paid'

interface Props {
  /** 0-100. Out-of-range and non-finite values are clamped. */
  value: number
  size?: number
  stroke?: number
  tone?: Tone
  /** Replaces the default percent text inside the ring. */
  label?: ReactNode
  className?: string
}

const TONE_CLASS: Record<Tone, string> = {
  primary: 'text-primary',
  overdue: 'text-accent',
  paid: 'text-green-600',
}

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 0
}

/** SVG progress ring. No animation, so it already respects prefers-reduced-motion. */
export function ProgressRing({ value, size = 96, stroke = 8, tone = 'primary', label, className }: Props) {
  const pct = clampPercent(value)
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  return (
    <div
      role="img"
      aria-label={`${pct} percent repaid`}
      className={cn('relative inline-flex shrink-0 items-center justify-center', TONE_CLASS[tone], className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} className="stroke-muted" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          className="stroke-current"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct / 100)}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center text-foreground" aria-hidden="true">
        {label ?? (
          tone === 'paid' && pct === 100
            ? <Check className="h-1/3 w-1/3 text-green-600" />
            : <span className="num leading-none" style={{ fontSize: Math.max(11, size * 0.24) }}>{pct}%</span>
        )}
      </div>
    </div>
  )
}

export function RingSkeleton({ size = 96 }: { size?: number }) {
  return <div className="animate-pulse rounded-full bg-muted shrink-0" style={{ width: size, height: size }} />
}
