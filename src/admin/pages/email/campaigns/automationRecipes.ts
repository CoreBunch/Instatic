/** Automations to start from. Each is a complete, sensible one; the wording is there to be changed. */
import { nanoid } from 'nanoid'
import { EMPTY_MAIL_CONTENT, EVERYONE, type MailContent } from '@core/mail'
import type { CmsAutomationDraft, CmsAutomationStep } from '@core/persistence'

const text = (subject: string, preheader: string, body: string): MailContent => ({ ...EMPTY_MAIL_CONTENT, subject, preheader, body })
export const emailStep = (content: MailContent = EMPTY_MAIL_CONTENT, timing: 'now' | 'smart' = 'smart'): CmsAutomationStep => ({ id: nanoid(10), type: 'email', content, timing })
export const waitStep = (amount: number, unit: 'hours' | 'days' = 'days'): CmsAutomationStep => ({ id: nanoid(10), type: 'wait', amount, unit })

const base = { audience: EVERYONE, exitTag: null, includeExisting: false } as const

export interface AutomationRecipe {
  id: string
  title: string
  text: string
  draft: () => CmsAutomationDraft
}

export const AUTOMATION_RECIPES: readonly AutomationRecipe[] = [
  {
    id: 'welcome',
    title: 'Welcome',
    text: 'Greet a new member right away, then check in three days later.',
    draft: () => ({
      ...base,
      name: 'Welcome',
      purpose: 'service',
      trigger: { on: 'joined' },
      steps: [
        emailStep(text('Welcome to {site.name}', 'Good to have you here', 'Hi {member.firstName|there},\n\nthank you for joining {site.name}. Your account is ready.\n\n[Go to the site]({site.url})'), 'now'),
        waitStep(3),
        emailStep(text('How is it going?', 'A quick hello from {site.name}', 'Hi {member.firstName|there},\n\nyou joined {site.name} a few days ago. Did you find what you were looking for?\n\nReply to this email if you have a question. A person reads it.')),
      ],
    }),
  },
  {
    id: 'subscriber',
    title: 'New subscriber series',
    text: 'Introduce yourself over a week to those who agree to receive email.',
    draft: () => ({
      ...base,
      name: 'New subscriber series',
      purpose: 'marketing',
      trigger: { on: 'subscribed' },
      steps: [
        emailStep(text('You are on the list', 'What to expect from us', 'Hi {member.firstName|there},\n\nthank you for subscribing. Here is what you can expect from {site.name}, and how often we will write.'), 'now'),
        waitStep(2),
        emailStep(text('A good place to start', 'The pieces our readers come back to', 'Hi {member.firstName|there},\n\nhere are a few things worth reading first.\n\n[Take a look]({site.url})')),
        waitStep(5),
        emailStep(text('One question', 'It takes ten seconds', 'Hi {member.firstName|there},\n\nwhat would you like to hear more about? Reply with one line.')),
      ],
    }),
  },
  {
    id: 'win-back',
    title: 'Win back',
    text: 'Write to members who have not signed in for 60 days.',
    draft: () => ({
      ...base,
      name: 'Win back',
      purpose: 'marketing',
      trigger: { on: 'inactive', days: 60 },
      steps: [
        emailStep(text('We have not seen you in a while', 'Here is what you missed', 'Hi {member.firstName|there},\n\na lot has changed at {site.name} since your last visit.\n\n[See what is new]({site.url})')),
        waitStep(7),
        { id: nanoid(10), type: 'check', audience: { match: 'all', conditions: [{ field: 'active', op: 'notWithin', days: 7 }] } },
        emailStep(text('Still interested?', 'No hard feelings either way', 'Hi {member.firstName|there},\n\nif {site.name} is no longer for you, you can unsubscribe below. If it is, we would love to see you again.\n\n[Come back]({site.url})')),
      ],
    }),
  },
  {
    id: 'blank',
    title: 'Start from nothing',
    text: 'Choose what starts it and build the steps yourself.',
    draft: () => ({ ...base, name: 'Untitled automation', purpose: 'marketing', trigger: { on: 'joined' }, steps: [] }),
  },
]
