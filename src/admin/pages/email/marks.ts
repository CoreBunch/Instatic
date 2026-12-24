/** The icon and colour each kind of email is known by, wherever it is listed or open. */
import type { AutomationTrigger, MailContent } from '@core/mail'
import { CalendarSolidIcon } from 'pixel-art-icons/icons/calendar-solid'
import { FileTextSolidIcon } from 'pixel-art-icons/icons/file-text-solid'
import { LayoutSolidIcon } from 'pixel-art-icons/icons/layout-solid'
import { ListBoxSolidIcon } from 'pixel-art-icons/icons/list-box-solid'
import { LockSolidIcon } from 'pixel-art-icons/icons/lock-solid'
import { MailSolidIcon } from 'pixel-art-icons/icons/mail-solid'
import { PlugSolidIcon } from 'pixel-art-icons/icons/plug-solid'
import { StarSolidIcon } from 'pixel-art-icons/icons/star-solid'
import { UsersSolidIcon } from 'pixel-art-icons/icons/users-solid'

export interface MailMark {
  Icon: typeof MailSolidIcon
  accent: string
}

const FORMAT_MARKS: Record<MailContent['format'], MailMark> = {
  text: { Icon: FileTextSolidIcon, accent: 'var(--accent-3)' },
  design: { Icon: LayoutSolidIcon, accent: 'var(--accent-2)' },
}
export const broadcastMark = (format: MailContent['format']): MailMark => FORMAT_MARKS[format]

const TRIGGER_MARKS: Record<AutomationTrigger['on'], MailMark> = {
  joined: { Icon: UsersSolidIcon, accent: 'var(--accent-1)' },
  subscribed: { Icon: MailSolidIcon, accent: 'var(--accent-3)' },
  tagged: { Icon: StarSolidIcon, accent: 'var(--accent-7)' },
  inactive: { Icon: CalendarSolidIcon, accent: 'var(--accent-4)' },
}
export const automationMark = (trigger: AutomationTrigger): MailMark => TRIGGER_MARKS[trigger.on]

const GROUP_MARKS: Record<string, MailMark> = {
  General: { Icon: MailSolidIcon, accent: 'var(--accent-3)' },
  Admin: { Icon: LockSolidIcon, accent: 'var(--accent-2)' },
  Members: { Icon: UsersSolidIcon, accent: 'var(--accent-1)' },
  Forms: { Icon: ListBoxSolidIcon, accent: 'var(--accent-4)' },
}
/** Groups the site does not know are a plugin's. */
export const templateMark = (group: string): MailMark => GROUP_MARKS[group] ?? { Icon: PlugSolidIcon, accent: 'var(--accent-9)' }
