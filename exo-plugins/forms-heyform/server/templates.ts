// Exo form templates. Plain HeyForm field shapes (see packages/shared-types-enums in the HeyForm fork).
// Copy follows the v4 voice: calm, plain, no hype; "The modern private office"; never lead with AI.

const id = (): string => {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  for (let i = 0; i < 11; i++) s += a[Math.floor(Math.random() * a.length)]
  return s
}

const choices = (labels: string[]) => labels.map((label) => ({ id: id(), label }))
type Field = Record<string, unknown>
const q = (kind: string, title: string, extra: Field = {}): Field => ({
  id: id(),
  kind,
  title: [title],
  validations: { required: true },
  ...extra,
})

export const EXO_THEME = {
  fontFamily: 'Inter',
  questionTextColor: '#070906',
  answerTextColor: '#2F3031',
  buttonBackground: '#070906',
  buttonTextColor: '#F5F5F0',
  backgroundColor: '#F5F5F0',
  backgroundBrightness: 0,
  customCSS: '.heyform-root{--heyform-border-radius:999px}',
}

export interface TemplateInput {
  name: string
  /** Lead magnet: where the thank-you ending sends them (the guide, the PDF, the page). */
  deliverUrl?: string
  /** Optional video for the welcome screen (YouTube, Vimeo, Loom, Stream or .mp4). */
  videoUrl?: string
}

export interface Template {
  id: string
  label: string
  description: string
  build: (input: TemplateInput) => Field[]
}

const welcome = (title: string, description: string, button: string, videoUrl?: string): Field => ({
  id: id(),
  kind: 'welcome',
  title: [title],
  description: [description],
  properties: { buttonText: button },
  ...(videoUrl ? { layout: { mediaType: 'video', mediaUrl: videoUrl, align: 'split_right', brightness: 0 } } : {}),
})

const ending = (title: string, description: string, redirectUrl?: string): Field => ({
  id: id(),
  kind: 'thank_you',
  title: [title],
  description: [description],
  properties: redirectUrl
    ? { redirectOnCompletion: true, redirectUrl, redirectDelay: 0 }
    : {},
})

export const TEMPLATES: Template[] = [
  {
    id: 'lead-magnet',
    label: 'Lead magnet',
    description: 'Name and email in exchange for a guide. Sends them straight to it after submitting.',
    build: ({ name, deliverUrl, videoUrl }) => [
      welcome(name, 'Tell us where to send it. One email, no newsletter unless you ask.', 'Get the guide', videoUrl),
      q('short_text', 'What is your first name?'),
      q('email', 'Where should we send it?', { description: ['Your email stays with Exo. We never share it.'] }),
      q('multiple_choice', 'Which best describes you?', {
        validations: { required: false },
        properties: { choices: choices(['Founder-CEO', 'Investor', 'Executive', 'Other']) },
      }),
      ending(
        'It is on its way.',
        'Thank you. If you would like a private office that carries this kind of work for you, reply to the email any time.',
        deliverUrl || 'https://exoent.co/thank-you?from={{entry}}',
      ),
    ],
  },
  {
    id: 'quiz',
    label: 'Quiz funnel',
    description: 'Five quick questions ("Is a private office right for you?"), then name and email. Add Logic in HeyForm to route scores to different endings.',
    build: ({ name, videoUrl }) => [
      welcome(name, 'Five questions, about a minute. You will see where you stand at the end.', 'Start', videoUrl),
      q('multiple_choice', 'How many hours a week go to admin you would hand off tomorrow?', {
        properties: { choices: choices(['Under 3', '3 to 10', '10 to 20', 'More than 20']) },
      }),
      q('multiple_choice', 'How many outside vendors, advisers or contractors do you manage?', {
        properties: { choices: choices(['None', '1 to 5', '6 to 15', 'More than 15']) },
      }),
      q('multiple_choice', 'When something slips, who catches it today?', {
        properties: { choices: choices(['Me', 'An assistant', 'A chief of staff or office', 'Nobody, honestly']) },
      }),
      q('multiple_choice', 'Travel, property or household logistics in the next 90 days?', {
        properties: { choices: choices(['Nothing planned', 'One or two things', 'A busy quarter', 'Constantly']) },
      }),
      q('yes_no', 'Would a 30-minute weekly review, where you approve the work, fit your week?', {
        properties: { choices: choices(['Yes', 'No']) },
      }),
      q('short_text', 'What is your name?'),
      q('email', 'Where should we send your result?'),
      ending(
        'Your result is on its way.',
        'Thank you. A person reads every answer; if a private office would help, we will say so plainly.',
        'https://exoent.co/thank-you?from={{entry}}',
      ),
    ],
  },
  {
    id: 'short-application',
    label: 'Short application (ads)',
    description: 'A four-question version of the Exo application for paid traffic: fewer steps, same fit signals.',
    build: ({ name, videoUrl }) => [
      welcome(name, 'Four questions. Every request is read by a person.', 'Begin', videoUrl),
      q('short_text', 'What is your name?'),
      q('email', 'Where should we reply?', { description: ['Your email stays with Exo. We never share it.'] }),
      q('multiple_choice', 'How would you like to begin?', {
        properties: { choices: choices(['Exo Membership: a goal to build', 'Exo Experiences: an experience to shape', 'Not sure yet']) },
      }),
      q('long_text', 'In a sentence or two: what would you hand to Exo first?'),
      q('yes_no', 'Can you approve the first engagement yourself, without board or partner sign-off?', {
        properties: { choices: choices(['Yes', 'No']) },
      }),
      ending('Thank you. We will be in touch.', 'We read every request and reply personally.', 'https://exoent.co/thank-you'),
    ],
  },
  {
    id: 'blank',
    label: 'Blank',
    description: 'Just a welcome screen and a thank-you ending. Build the rest in HeyForm.',
    build: ({ name, videoUrl }) => [
      welcome(name, '', 'Start', videoUrl),
      q('email', 'Your email'),
      ending('Thank you.', '', 'https://exoent.co/thank-you'),
    ],
  },
]
