/**
 * The email builder: the site editor's canvas, layers and properties, over
 * the whole window, editing one email.
 *
 * It holds nothing itself. The host (a template, a broadcast, a step of an
 * automation) gives it a design and is told about every change; saving is the
 * host's. While it is open the editor store holds the email dressed as a site
 * (`mailSite.ts`) and no collaboration room, so undo works and nothing
 * reaches the real site.
 */
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react'
import { DndContext, PointerSensor, pointerWithin, useSensor, useSensors } from '@dnd-kit/core'
import { useMobileViewport } from '@admin/lib/mobileViewport'
import { useDebouncedValue } from '@admin/lib/useDebouncedValue'
import type { MailActivityStatus, MailDesign, MailDesignPurpose, MailTemplateVariable, RenderedMailContent } from '@core/mail'
import type { StyleRule } from '@core/page-tree'
import { CanvasRoot } from '@site/canvas'
import { EditorPermissionsProvider } from '@site/EditorPermissionsProvider'
import { isNarrowEditorChromeViewport, useNarrowEditorChrome } from '@site/layout/responsiveChrome'
import { PropertiesPanel } from '@site/panels/PropertiesPanel'
import { InsertableVariablesContext } from '@site/property-controls/insertableVariables'
import { LeftSidebar } from '@site/sidebars/LeftSidebar'
import { RightSidebar } from '@site/sidebars/RightSidebar'
import { selectPropertiesPanelVisible, useEditorStore } from '@site/store/store'
import { ZoomControls } from '@site/toolbar/ZoomControls'
import { Button } from '@ui/components/Button'
import { ContextMenu, ContextMenuItem } from '@ui/components/ContextMenu'
import { CheckIcon } from 'pixel-art-icons/icons/check'
import { EyeSolidIcon } from 'pixel-art-icons/icons/eye-solid'
import { WarningDiamondSolidIcon } from 'pixel-art-icons/icons/warning-diamond-solid'
import { SendTestDialog } from '../editor/SendTestDialog'
import { borrowEditorWorkspace } from './editorWorkspace'
import { mailDesignFromSite, siteFromMailDesign } from './mailSite'
import { useSiteClasses } from './siteClasses'
import styles from './EmailBuilder.module.css'

// The body of the email is a page's body; everything in it is an email module.
import '@modules/base'
import '@modules/email'
import { MailCanvasValuesContext } from '@modules/email/shared'

const FULL_ACCESS = { canEditStructure: true, canEditContent: true, canEditStyle: true }

export interface EmailBuilderProps {
  design: MailDesign
  /** What is being designed: the broadcast's or template's name. */
  name: string
  purpose: MailDesignPurpose
  /** What can be put into the text, besides words. */
  variables: readonly MailTemplateVariable[]
  /** The email as it would be sent with this design, and what is wrong with it. */
  render: (design: MailDesign) => RenderedMailContent
  from: string
  test: { send: (to: string, design: MailDesign) => Promise<MailActivityStatus>; blocked: (design: MailDesign) => string | null }
  onChange: (design: MailDesign) => void
  onClose: () => void
  /** What the host has to say about saving. */
  status?: ReactNode
}

export function EmailBuilder({ design, name, purpose, variables, render, from, test, onChange, onClose, status }: EmailBuilderProps) {
  // The canvas fills in `{site.name}` by itself, from the site it is given.
  const siteName = variables.find((variable) => variable.name === 'site.name')?.sample ?? ''
  const overlay = useRef<HTMLDivElement>(null)
  useModalPage(overlay)
  const siteClasses = useSiteClasses()
  const ready = useMailInEditor(design, siteName, purpose, siteClasses, onChange)
  const phone = useMobileViewport()
  const narrow = useNarrowEditorChrome()
  const inspectorVisible = useEditorStore(selectPropertiesPanelVisible)
  const docked = useEditorStore((s) => s.propertiesPanelMode === 'docked') || phone
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const expanded = docked && inspectorVisible
  const ownWords = Object.fromEntries(variables.filter((variable) => variable.name === 'postal.address').map((variable) => [variable.name, variable.sample]))
  const insertable = variables.map((variable) => ({ name: variable.name, label: variable.label, fallback: variable.fallback, isAddress: variable.kind === 'link' || variable.name === 'site.url' }))

  return (
    <div ref={overlay} tabIndex={-1} className={styles.builder} role="dialog" aria-modal="true" aria-label={`Design ${name}`} data-testid="email-builder">
      <BuilderToolbar design={design} name={name} render={render} from={from} test={test} onClose={onClose} status={status} />
      {!ready && <p className={styles.loading} role="status">Opening the email…</p>}
      {ready && (
        <EditorPermissionsProvider value={FULL_ACCESS}>
          <MailCanvasValuesContext value={ownWords}>
            <InsertableVariablesContext value={insertable}>
              <DndContext sensors={sensors} collisionDetection={pointerWithin}>
                <div className={styles.body}>
                  <LeftSidebar workspace="email" editable canUseAiChat={false} railOnly={expanded && narrow && !phone} />
                  <div className={styles.stage}>
                    <CanvasRoot editable />
                    {!docked && <PropertiesPanel variant="floating" />}
                  </div>
                  <RightSidebar docked={docked} expanded={expanded} />
                </div>
              </DndContext>
            </InsertableVariablesContext>
          </MailCanvasValuesContext>
        </EditorPermissionsProvider>
      )}
    </div>
  )
}

/** The page underneath is still mounted: keep the keyboard and screen readers out of it while the builder is open. */
function useModalPage(overlay: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const page = document.getElementById('root')
    const opener = document.activeElement
    page?.setAttribute('inert', '')
    overlay.current?.focus({ preventScroll: true })
    return () => {
      page?.removeAttribute('inert')
      // The starting point that opened it is gone once it was picked; the design's own button is there instead.
      const back = opener instanceof HTMLElement && opener.isConnected && opener !== document.body
        ? opener
        : document.querySelector<HTMLElement>('[data-testid="open-email-builder"]')
      back?.focus({ preventScroll: true })
    }
  }, [overlay])
}

/** Put the email in the editor store for as long as the builder is open. */
function useMailInEditor(design: MailDesign, siteName: string, purpose: MailDesignPurpose, siteClasses: readonly StyleRule[] | null, onChange: (design: MailDesign) => void): boolean {
  const ready = useEditorStore((s) => s.editorSurface === 'email' && s.site !== null)
  const opened = useRef(design)
  const report = useEffectEvent(onChange)
  const siteOf = useEffectEvent((classes: readonly StyleRule[]) => siteFromMailDesign(opened.current, siteName, purpose, classes))

  useEffect(() => {
    if (siteClasses === null) return
    const giveBack = borrowEditorWorkspace(isNarrowEditorChromeViewport, () => useEditorStore.getState().loadSite(siteOf(siteClasses), 'email'))

    const read = () => {
      const { site, editorSurface } = useEditorStore.getState()
      return editorSurface === 'email' ? site : null
    }
    let last = read()
    const stop = useEditorStore.subscribe(() => {
      const site = read()
      if (!site || !last || site === last) return
      const changed = site.pages[0] !== last.pages[0] || site.styleRules !== last.styleRules
      last = site
      if (!changed) return
      opened.current = mailDesignFromSite(site)
      report(opened.current)
    })

    return () => {
      stop()
      giveBack()
    }
  }, [siteClasses])

  return ready
}

function BuilderToolbar({ design, name, render, from, test, onClose, status }: Pick<EmailBuilderProps, 'design' | 'name' | 'render' | 'from' | 'test' | 'onClose' | 'status'>) {
  const selectNode = useEditorStore((s) => s.selectNode)
  const [previewing, setPreviewing] = useState(false)
  const [issueMenu, setIssueMenu] = useState<DOMRect | null>(null)
  // Checking the email means compiling it, which is not worth doing at every keystroke.
  const settled = useDebouncedValue(design, 300)
  const { issues } = render(settled)
  const errors = issues.filter((issue) => issue.level === 'error').length

  return (
    <header className={styles.toolbar}>
      <div className={styles.toolbarSide}>
        <strong className={styles.name}>{name}</strong>
      </div>
      <div className={styles.toolbarSide}>
        {status && <span className={styles.status} role="status">{status}</span>}
        {issues.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            aria-haspopup="menu"
            aria-expanded={issueMenu !== null}
            className={styles.issues}
            data-level={errors > 0 ? 'error' : 'warning'}
            onClick={(event) => setIssueMenu(event.currentTarget.getBoundingClientRect())}
          >
            <WarningDiamondSolidIcon size={14} aria-hidden="true" />
            <span>{errors > 0 ? `${errors} to fix` : `${issues.length} ${issues.length === 1 ? 'hint' : 'hints'}`}</span>
          </Button>
        )}
        <ZoomControls />
        <Button variant="secondary" size="sm" onClick={() => setPreviewing(true)}>
          <EyeSolidIcon size={14} aria-hidden="true" />
          <span>Preview and test</span>
        </Button>
        <Button variant="primary" size="sm" onClick={onClose}>
          <CheckIcon size={14} aria-hidden="true" />
          <span>Done</span>
        </Button>
      </div>
      {issueMenu && (
        <ContextMenu x={issueMenu.right - 340} y={issueMenu.bottom + 6} width={340} minWidth={340} ariaLabel="What to look at" onClose={() => setIssueMenu(null)}>
          {issues.map((issue, index) => (
            <ContextMenuItem
              key={index}
              className={styles.issue}
              data-level={issue.level}
              onClick={() => {
                if (issue.nodeId) selectNode(issue.nodeId)
                setIssueMenu(null)
              }}
            >
              <WarningDiamondSolidIcon size={14} aria-hidden="true" />
              <span>{issue.message}</span>
            </ContextMenuItem>
          ))}
        </ContextMenu>
      )}
      {previewing && (
        <SendTestDialog rendered={render(design)} from={from} send={(to) => test.send(to, design)} blocked={test.blocked(design)} onClose={() => setPreviewing(false)} />
      )}
    </header>
  )
}
