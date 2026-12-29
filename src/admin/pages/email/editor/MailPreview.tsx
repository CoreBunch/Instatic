/** An email as its reader gets it: the HTML that is sent, at two widths, in the dark, without pictures, or as plain text. */
import { useState } from 'react'
import type { RenderedMail } from '@core/mail'
import { Button } from '@ui/components/Button'
import { SegmentedControl } from '@ui/components/SegmentedControl'
import { MonitorSolidIcon } from 'pixel-art-icons/icons/monitor-solid'
import { SmartphoneSolidIcon } from 'pixel-art-icons/icons/smartphone-solid'
import { TextStartTIcon } from 'pixel-art-icons/icons/text-start-t'
import { MailFrame } from './MailFrame'
import styles from './MailPreview.module.css'

type View = 'desktop' | 'phone' | 'text'

/** Most dark inboxes invert light emails. This does the same to all of it, and to pictures back again. */
const DARK_CSS = '<style>html{background:#111;filter:invert(1) hue-rotate(180deg)}img{filter:invert(1) hue-rotate(180deg)}</style>'

function previewHtml(html: string, dark: boolean, images: boolean): string {
  const shown = images ? html : html.replace(/(<img\b[^>]*?)\ssrc="[^"]*"/g, '$1')
  return dark ? shown.replace('</head>', `${DARK_CSS}</head>`) : shown
}

export function MailPreview({ rendered, from }: { rendered: RenderedMail; from: string }) {
  const [view, setView] = useState<View>('desktop')
  const [dark, setDark] = useState(false)
  const [images, setImages] = useState(true)
  return (
    <div className={styles.preview}>
      <div className={styles.controls}>
        <SegmentedControl<View>
          size="sm"
          aria-label="Preview as"
          value={view}
          onChange={setView}
          options={[
            { value: 'desktop', label: 'Desktop', icon: <MonitorSolidIcon size={13} aria-hidden="true" /> },
            { value: 'phone', label: 'Phone', icon: <SmartphoneSolidIcon size={13} aria-hidden="true" /> },
            { value: 'text', label: 'Plain text', icon: <TextStartTIcon size={13} aria-hidden="true" /> },
          ]}
        />
        {view !== 'text' && (
          <div className={styles.toggles}>
            <Button variant="ghost" size="sm" pressed={dark} onClick={() => setDark(!dark)} tooltip="Roughly what an inbox in dark mode does">
              Dark mode
            </Button>
            <Button variant="ghost" size="sm" pressed={!images} onClick={() => setImages(!images)} tooltip="Many inboxes hide pictures until asked">
              Images off
            </Button>
          </div>
        )}
      </div>
      <div className={styles.window} data-view={view}>
        <header className={styles.envelope}>
          <small>{from}</small>
          <strong>{rendered.subject || 'No subject'}</strong>
          {rendered.preheader && <span>{rendered.preheader}</span>}
        </header>
        {view === 'text'
          ? <pre className={styles.text}>{rendered.text}</pre>
          : <MailFrame className={styles.frame} title="Email preview" html={previewHtml(rendered.html, dark, images)} />}
      </div>
    </div>
  )
}
