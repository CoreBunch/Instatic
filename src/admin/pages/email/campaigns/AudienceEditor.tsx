/** Who an email is for: conditions a member has to meet, and how many do. */
import { useId, useState } from 'react'
import { Button } from '@ui/components/Button'
import { Input } from '@ui/components/Input'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { Select } from '@ui/components/Select'
import { CloseIcon } from 'pixel-art-icons/icons/close'
import { PlusIcon } from 'pixel-art-icons/icons/plus'
import type { Audience, AudienceCondition, CampaignOverview } from '@core/mail'
import styles from './Campaigns.module.css'

type Field = AudienceCondition['field']

export interface AudienceOptions {
  tags: CampaignOverview['tags']
  profile: CampaignOverview['profileFields']
  /** Broadcasts that went out: a member can only have received one of those. */
  broadcasts: ReadonlyArray<{ id: string; name: string }>
}

const FIELD_LABELS: Record<Field, string> = {
  tag: 'Tag',
  joined: 'Joined',
  active: 'Last sign-in',
  profile: 'Profile',
  broadcast: 'Earlier broadcast',
}

const OPERATORS: { [F in Field]: ReadonlyArray<{ value: Extract<AudienceCondition, { field: F }>['op']; label: string }> } = {
  tag: [{ value: 'has', label: 'has' }, { value: 'hasNot', label: 'does not have' }],
  joined: [{ value: 'within', label: 'in the last' }, { value: 'before', label: 'more than' }],
  active: [{ value: 'within', label: 'in the last' }, { value: 'notWithin', label: 'not in the last' }],
  profile: [
    { value: 'is', label: 'is' }, { value: 'isNot', label: 'is not' }, { value: 'contains', label: 'contains' },
    { value: 'empty', label: 'is empty' }, { value: 'notEmpty', label: 'is filled in' },
  ],
  broadcast: [
    { value: 'received', label: 'received' }, { value: 'notReceived', label: 'did not receive' },
    { value: 'clicked', label: 'clicked in' }, { value: 'notClicked', label: 'received, did not click' },
  ],
}

const isCheckbox = (key: string, options: AudienceOptions) => options.profile.find((field) => field.id === key)?.checkbox === true

/** A new condition on a profile field. A checkbox is ticked or not: there is nothing to type. */
function profileCondition(key: string, options: AudienceOptions): AudienceCondition {
  return { field: 'profile', op: 'is', key, value: isCheckbox(key, options) ? 'yes' : '' }
}

function newCondition(field: Field, options: AudienceOptions): AudienceCondition {
  switch (field) {
    case 'tag': return { field, op: 'has', tag: options.tags[0]?.tag ?? '' }
    case 'joined': return { field, op: 'within', days: 30 }
    case 'active': return { field, op: 'within', days: 30 }
    case 'profile': return profileCondition(options.profile[0]?.id ?? 'name', options)
    case 'broadcast': return { field, op: 'received', broadcastId: options.broadcasts[0]?.id ?? '' }
  }
}

const CHECKBOX_OPERATORS = [{ value: 'is', label: 'is ticked' }, { value: 'isNot', label: 'is not ticked' }]

/** Why a kind of condition cannot be used yet, or null. */
function unavailable(field: Field, options: AudienceOptions): string | null {
  if (field === 'tag' && options.tags.length === 0) return 'no member has a tag yet'
  if (field === 'profile' && options.profile.length === 0) return 'no profile fields'
  if (field === 'broadcast' && options.broadcasts.length === 0) return 'none sent yet'
  return null
}

export function AudienceEditor({ audience, onChange, options, everyone }: {
  audience: Audience
  onChange: (audience: Audience) => void
  options: AudienceOptions
  /** What it means to set no condition. */
  everyone: string
}) {
  const { conditions, match } = audience
  const setConditions = (next: AudienceCondition[]) => onChange({ ...audience, conditions: next })
  const fields = (Object.keys(FIELD_LABELS) as Field[]).filter((field) => unavailable(field, options) === null)

  return (
    <div className={styles.audience}>
      {conditions.length === 0 ? (
        <p className={styles.everyone}>{everyone}</p>
      ) : (
        <>
          {conditions.length > 1 && (
            <div className={styles.match}>
              <span>Members who meet</span>
              <SegmentedControl<Audience['match']>
                size="sm"
                aria-label="How conditions combine"
                value={match}
                onChange={(next) => onChange({ ...audience, match: next })}
                options={[{ value: 'all', label: 'all of these' }, { value: 'any', label: 'any of these' }]}
              />
            </div>
          )}
          <ul className={styles.conditions}>
            {conditions.map((condition, index) => (
              <ConditionRow
                key={index}
                condition={condition}
                options={options}
                onChange={(next) => setConditions(conditions.map((item, at) => (at === index ? next : item)))}
                onRemove={() => setConditions(conditions.filter((_, at) => at !== index))}
              />
            ))}
          </ul>
        </>
      )}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={styles.addCondition}
        disabled={conditions.length >= 20}
        onClick={() => setConditions([...conditions, newCondition(fields.find((field) => !conditions.some((item) => item.field === field)) ?? fields[0], options)])}
      >
        <PlusIcon size={13} aria-hidden="true" />
        <span>{conditions.length === 0 ? 'Narrow it down' : 'Add condition'}</span>
      </Button>
    </div>
  )
}

function ConditionRow({ condition, options, onChange, onRemove }: {
  condition: AudienceCondition
  options: AudienceOptions
  onChange: (condition: AudienceCondition) => void
  onRemove: () => void
}) {
  const id = useId()
  const label = FIELD_LABELS[condition.field]
  // The operators of a field are those of its own condition, which the union cannot say.
  const checkbox = condition.field === 'profile' && isCheckbox(condition.key, options)
  const operators: ReadonlyArray<{ value: string; label: string }> = checkbox ? CHECKBOX_OPERATORS : OPERATORS[condition.field]
  const setOp = (op: string) => onChange({ ...condition, op } as AudienceCondition)

  return (
    <li className={styles.condition}>
      <Select
        aria-label="Condition"
        fieldSize="sm"
        value={condition.field}
        options={(Object.keys(FIELD_LABELS) as Field[]).map((field) => {
          const reason = field === condition.field ? null : unavailable(field, options)
          return { value: field, label: reason ? `${FIELD_LABELS[field]} (${reason})` : FIELD_LABELS[field], disabled: reason !== null }
        })}
        onChange={(event) => {
          const field = (Object.keys(FIELD_LABELS) as Field[]).find((candidate) => candidate === event.currentTarget.value)
          if (field) onChange(newCondition(field, options))
        }}
      />
      {condition.field === 'profile' && (
        <Select
          aria-label="Profile field"
          fieldSize="sm"
          value={condition.key}
          options={options.profile.map((field) => ({ value: field.id, label: field.label }))}
          onChange={(event) => {
            const key = event.currentTarget.value
            // What was typed for one text field is as good for another.
            onChange(isCheckbox(key, options) || isCheckbox(condition.key, options) ? profileCondition(key, options) : { ...condition, key })
          }}
        />
      )}
      <Select
        aria-label={`${label}: how it compares`}
        fieldSize="sm"
        value={condition.op}
        options={operators.map(({ value, label: text }) => ({ value, label: text }))}
        onChange={(event) => setOp(event.currentTarget.value)}
      />
      {condition.field === 'tag' && (
        <Select
          aria-label="Tag"
          fieldSize="sm"
          value={condition.tag}
          options={[
            ...options.tags.map(({ tag, count }) => ({ value: tag, label: `${tag} (${count.toLocaleString()})`, textValue: tag })),
            ...(options.tags.some(({ tag }) => tag === condition.tag) || condition.tag === '' ? [] : [{ value: condition.tag, label: `${condition.tag} (0)` }]),
          ]}
          onChange={(event) => onChange({ ...condition, tag: event.currentTarget.value })}
        />
      )}
      {condition.field === 'broadcast' && (
        <Select
          aria-label="Broadcast"
          fieldSize="sm"
          value={condition.broadcastId}
          options={options.broadcasts.map((broadcast) => ({ value: broadcast.id, label: broadcast.name }))}
          onChange={(event) => onChange({ ...condition, broadcastId: event.currentTarget.value })}
        />
      )}
      {(condition.field === 'joined' || condition.field === 'active') && (
        <span className={styles.days}>
          <DaysInput id={id} value={condition.days} onChange={(days) => onChange({ ...condition, days })} label={`${label}: days`} />
          <label htmlFor={id}>{condition.op === 'before' ? 'days ago' : 'days'}</label>
        </span>
      )}
      {condition.field === 'profile' && !checkbox && condition.op !== 'empty' && condition.op !== 'notEmpty' && (
        <Input aria-label="Value" fieldSize="sm" value={condition.value} maxLength={200} onChange={(event) => onChange({ ...condition, value: event.currentTarget.value })} />
      )}
      <Button type="button" variant="ghost" size="sm" iconOnly aria-label="Remove this condition" className={styles.removeCondition} onClick={onRemove}>
        <CloseIcon size={13} aria-hidden="true" />
      </Button>
    </li>
  )
}

/** A whole number of days. Whatever is typed on the way there is left alone; only a usable number is reported. */
export function DaysInput({ id, value, onChange, label, max = 3650 }: { id?: string; value: number; onChange: (value: number) => void; label: string; max?: number }) {
  const [text, setText] = useState(String(value))
  const [shown, setShown] = useState(value)
  // Another number than the one typed here: the condition changed, or the changes were undone.
  if (value !== shown) {
    setShown(value)
    if (Number(text) !== value) setText(String(value))
  }
  return (
    <Input
      id={id}
      type="number"
      aria-label={id ? undefined : label}
      fieldSize="sm"
      min={1}
      max={max}
      value={text}
      className={styles.daysInput}
      onChange={(event) => {
        const typed = event.currentTarget.value
        setText(typed)
        const next = Number(typed)
        if (Number.isInteger(next) && next >= 1 && next <= max) onChange(next)
      }}
      onBlur={() => setText(String(value))}
    />
  )
}
