/** When a broadcast goes out: now, at a set time, or to each member at the hour they are usually there. */
import { useState } from 'react'
import { Button } from '@ui/components/Button'
import { DateTimePicker } from '@ui/components/DateTimePicker'
import { Dialog } from '@ui/components/Dialog'
import { Select } from '@ui/components/Select'
import { CalendarSolidIcon } from 'pixel-art-icons/icons/calendar-solid'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { SparklesSolidIcon } from 'pixel-art-icons/icons/sparkles-solid'
import type { AudienceCount, BroadcastTiming, CampaignSettings } from '@core/mail'
import { formatHour, formatWhen, plural } from './labels'
import { smartSentence, timingProblem } from './timing'
import styles from './Campaigns.module.css'

const HOUR_MS = 60 * 60 * 1000
const WINDOWS = [6, 12, 24, 48]
const MODES = [
  { mode: 'now', title: 'Right away', text: 'Everyone gets it as soon as you send it.', Icon: SendSolidIcon },
  { mode: 'at', title: 'At a set time', text: 'Everyone gets it at the time you pick.', Icon: CalendarSolidIcon },
  { mode: 'smart', title: 'Smart', text: 'Each member gets it at the hour they are usually on your site.', Icon: SparklesSolidIcon },
] as const

/** The next full hour, at least one hour away. */
const soon = () => new Date(Math.ceil((Date.now() + HOUR_MS) / HOUR_MS) * HOUR_MS).toISOString()

export function TimingEditor({ timing, onChange, count, settings }: {
  timing: BroadcastTiming
  onChange: (timing: BroadcastTiming) => void
  count: AudienceCount | null
  settings: CampaignSettings
}) {
  const [picking, setPicking] = useState(false)
  const at = timing.mode === 'now' ? null : timing.at
  const problem = timingProblem(timing)

  function choose(mode: BroadcastTiming['mode']) {
    if (mode === timing.mode) return
    if (mode === 'now') onChange({ mode })
    else if (mode === 'at') onChange({ mode, at: at ?? soon() })
    else onChange({ mode, at, windowHours: 24 })
  }

  const quiet = settings.quietFrom === settings.quietTo
    ? null
    : `Nobody is written to between ${formatHour(settings.quietFrom)} and ${formatHour(settings.quietTo)} (${settings.timeZone}).`

  return (
    <div className={styles.panel}>
      <div
        className={styles.choices}
        role="radiogroup"
        aria-label="When to send"
        onKeyDown={(event) => {
          const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
          if (by === undefined) return
          event.preventDefault()
          const next = (MODES.findIndex(({ mode }) => mode === timing.mode) + by + MODES.length) % MODES.length
          choose(MODES[next].mode)
          event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
        }}
      >
        {MODES.map(({ mode, title, text, Icon }) => (
          <Button key={mode} type="button" variant="ghost" role="radio" aria-checked={timing.mode === mode} tabIndex={timing.mode === mode ? 0 : -1} className={styles.choice} onClick={() => choose(mode)}>
            <Icon size={18} aria-hidden="true" />
            <strong>{title}</strong>
            <span>{text}</span>
          </Button>
        ))}
      </div>

      {timing.mode === 'at' && (
        <div className={styles.tile}>
          <div className={styles.row}>
            <span className={styles.rowLabel}>Send at</span>
            <div className={styles.rowBody}>
              <Button type="button" variant="secondary" size="sm" onClick={() => setPicking(true)}>
                <CalendarSolidIcon size={14} aria-hidden="true" />
                <span>{formatWhen(timing.at)}</span>
              </Button>
              <p className={styles.hint}>Your own time zone, {Intl.DateTimeFormat().resolvedOptions().timeZone}.</p>
            </div>
          </div>
        </div>
      )}

      {timing.mode === 'smart' && (
        <div className={styles.tile}>
          <div className={styles.row}>
            <span className={styles.rowLabel}>Start</span>
            <div className={styles.rowBody}>
              <div className={styles.inline}>
                <Button type="button" variant="secondary" size="sm" onClick={() => setPicking(true)}>
                  <CalendarSolidIcon size={14} aria-hidden="true" />
                  <span>{timing.at ? formatWhen(timing.at) : 'Once you send it'}</span>
                </Button>
                {timing.at && <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ ...timing, at: null })}>Start once sent</Button>}
              </div>
            </div>
          </div>
          <div className={styles.row}>
            <span className={styles.rowLabel}>Spread over</span>
            <div className={styles.rowBody}>
              <Select
                aria-label="Spread over"
                fieldSize="sm"
                className={styles.short}
                value={String(timing.windowHours)}
                options={WINDOWS.map((hours) => ({ value: String(hours), label: plural(hours, 'hour') }))}
                onChange={(event) => onChange({ ...timing, windowHours: Number(event.currentTarget.value) })}
              />
              <p className={styles.hint}>Within 24 hours every hour of the day comes round once, so everyone can get their own.</p>
            </div>
          </div>
          <div className={styles.row}>
            <span className={styles.rowLabel}>Who gets it when</span>
            <div className={styles.rowBody}>
              <p className={styles.sentence}>{count ? smartSentence(count) : 'Working it out…'}</p>
              <p className={styles.hint}>
                Learned from the hours members were signed in, over the last six months. {quiet}
              </p>
            </div>
          </div>
        </div>
      )}
      {problem && <p className={styles.problem} role="alert">{problem}</p>}

      <Dialog open={picking} title="Pick a time" size="sm" onClose={() => setPicking(false)}>
        <DateTimePicker
          value={at ? new Date(at) : null}
          minDate={new Date()}
          ariaLabel="When to send"
          onCancel={() => setPicking(false)}
          onConfirm={(next) => {
            const picked = next.toISOString()
            onChange(timing.mode === 'smart' ? { ...timing, at: picked } : { mode: 'at', at: picked })
            setPicking(false)
          }}
        />
      </Dialog>
    </div>
  )
}
