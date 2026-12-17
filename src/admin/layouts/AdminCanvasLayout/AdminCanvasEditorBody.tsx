import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { lazy, Suspense } from 'react'
import { CanvasRoot } from '@admin/pages/site/canvas'
import { CodeEditorPanel, CodeEditorSkeleton } from '@admin/pages/site/code-editor'
import { useActiveLivePath } from '@admin/pages/site/hooks/useActiveLivePath'
import { usePluginLoopSources } from '@site/hooks/usePluginLoopSources'
import { useAutoResolveDependencies } from '@admin/pages/site/hooks/useAutoResolveDependencies'
import { useBindPluginFragmentsApi } from '@admin/modals/InsertFragment/useBindPluginFragmentsApi'
import { LayoutNameDialog } from '@admin/pages/site/dialogs/LayoutNameDialog'
import { PropertiesPanel } from '@admin/pages/site/panels/PropertiesPanel'
import { LeftSidebar } from '@admin/pages/site/sidebars/LeftSidebar'
import { BottomDrawer } from '@admin/pages/site/sidebars/BottomDrawer'
import { RuntimeDiagnosticsContext } from '@site/diagnostics'
import { summarizeRuntimeDiagnostics } from '@core/site-runtime'
import { RightSidebar } from '@admin/pages/site/sidebars/RightSidebar'
import { useMobileViewport } from '@admin/lib/mobileViewport'
import { selectPropertiesPanelVisible, useEditorStore } from '@admin/pages/site/store/store'
import { useNarrowEditorChrome } from '@site/layout/responsiveChrome'
import { Dialog } from '@ui/components/Dialog'
import { Button } from '@ui/components/Button'
import { cn } from '@ui/cn'
import styles from './AdminCanvasLayout.module.css'
import type { RuntimeScriptValidationState } from '@admin/pages/site/hooks/useRuntimeScriptDiagnostics'

// Register the editor-only runtime graph from the lazy body, not the route
// shell. The toolbar/chrome can paint without block definitions or loop
// sources; CanvasRoot and PropertiesPanel need them.
import '@modules/base'
import '@core/loops/sources'

const ImportHtmlModal = lazy(() =>
  import('@admin/modals/ImportHtml').then((m) => ({ default: m.ImportHtmlModal })),
)
const InsertFragmentModal = lazy(() =>
  import('@admin/modals/InsertFragment').then((m) => ({ default: m.InsertFragmentModal })),
)

interface AdminCanvasEditorBodyProps {
  canEditDraftSite: boolean
  canSaveSite: boolean
  canUseAiChat: boolean
  loadError: string | null
  runtimeValidation: RuntimeScriptValidationState
}

export function AdminCanvasEditorBody({
  canEditDraftSite,
  canSaveSite,
  canUseAiChat,
  loadError,
  runtimeValidation,
}: AdminCanvasEditorBodyProps) {
  // Keep `siteRuntime.dependencyLock` in lockstep with `packageJson` while
  // the editor body is open.
  useAutoResolveDependencies()
  // Own the toolbar's "Open live page" target. Resolves templates to the
  // page / post they're previewed against (templates have no routable slug of
  // their own); lives here, in the lazy body, so the CMS fetch it needs for
  // postTypes templates stays out of the admin-shell bundle.
  useActiveLivePath()
  // Plugins' loop sources for the Loop module's picker and the canvas.
  usePluginLoopSources()
  // Plugins with `editor.fragments` insert into the document open here, for
  // a user who can edit the draft site.
  useBindPluginFragmentsApi(canEditDraftSite)

  const propertiesPanelMode = useEditorStore((s) => s.propertiesPanelMode)
  const phone = useMobileViewport()
  const docked = phone || propertiesPanelMode === 'docked'
  const inspectorVisible = useEditorStore(selectPropertiesPanelVisible)
  const importHtmlModalOpen = useEditorStore((s) => s.importHtmlModalOpen)
  const insertFragmentModalOpen = useEditorStore((s) => s.insertFragmentModalOpen)
  const hasRightSidebar = canSaveSite && docked && inspectorVisible
  const narrowChrome = useNarrowEditorChrome()

  // Site Explorer organization hooks into this outer DndContext. DomPanel has
  // its own nested DndContext for DOM tree reordering, isolated by dnd-kit.
  const canvasDndSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  )

  // One summary per build, shared by the publish gate and the Explorer rows.
  const diagnosticsSummary = summarizeRuntimeDiagnostics(runtimeValidation.diagnostics)

  return (
    <RuntimeDiagnosticsContext.Provider value={diagnosticsSummary}>
      {/* ── Canvas + floating overlay panels ──────────────────────────────── */}
      {/*
        position: relative makes this the containing block for absolutely
        positioned panels (Guideline #356 / Task #358 / Architect #504).
        flex is kept so CanvasRoot's flex:1 fills the full width.
        DndContext wraps the full editor body so SiteExplorerPanel rows can be
        reordered across sections and folders.
        DomPanel has its own nested DndContext for tree-node reordering — that
        context is isolated; nested DndContexts are fully supported by dnd-kit.
      */}
      <DndContext sensors={canvasDndSensors} collisionDetection={pointerWithin}>
        <div className={styles.editorBody}>
          <LeftSidebar
            workspace="site"
            editable={canEditDraftSite}
            canUseAiChat={canUseAiChat}
            railOnly={hasRightSidebar && narrowChrome && !phone}
          />
          <div
            className={cn(styles.canvasStage, styles.canvasStageStacked, hasRightSidebar && styles.canvasStageRightSidebarOpen)}
            data-right-sidebar-expanded={hasRightSidebar ? 'true' : 'false'}
          >
            <div className={styles.canvasContent} key="site">
              {/* Canvas — fills the remaining space between sidebars */}
              {loadError ? (
                <SiteEditorLoadError message={loadError} />
              ) : (
                <CanvasRoot editable={canEditDraftSite} />
              )}
              {/* Properties can be unpinned into the floating draggable overlay. */}
              {canSaveSite && !docked && <PropertiesPanel variant="floating" />}
            </div>
            {canEditDraftSite && <BottomDrawer />}
          </div>
          <RightSidebar
            docked={canSaveSite && docked}
            expanded={hasRightSidebar}
          />
        </div>
      </DndContext>

      {/* Code editor/media preview: viewport overlay, not constrained by the
          canvas stage. The panel itself is small chrome; the heavy CodeMirror
          6 bundle (~600 kB) is lazy-loaded inside the panel only when the
          user opens a text file. */}
      <CodeEditorPanel runtimeValidation={runtimeValidation} />

      {/* Naming step for "Save as layout" / saved-layout rename. Renders null
          until a layoutNameDialogRequest is set on the ui slice. */}
      <LayoutNameDialog />

      {/* Import HTML modal — opens from Spotlight or right-click "Paste HTML here…".
          The modal implementation is rarely used and pulls in the importer,
          tree preview, and HTML editor, so keep it behind this open-state
          lazy boundary. */}
      {importHtmlModalOpen && (
        <Suspense fallback={<ImportHtmlModalLoading />}>
          <ImportHtmlModal />
        </Suspense>
      )}

      {/* Insert fragment dialog — opens from Spotlight "Insert fragment from
          file…". Its chunk carries the zip reader and the fragment planner. */}
      {insertFragmentModalOpen && (
        <Suspense fallback={null}>
          <InsertFragmentModal />
        </Suspense>
      )}
    </RuntimeDiagnosticsContext.Provider>
  )
}

function ImportHtmlModalLoading() {
  const closeModal = useEditorStore((s) => s.closeImportHtmlModal)

  return (
    <Dialog
      open={true}
      onClose={closeModal}
      title="Import HTML"
      eyebrow="Instatic"
      size="lg"
      className={styles.importHtmlLoadingDialog}
      bodyClassName={styles.importHtmlLoadingBody}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={closeModal}>
            Cancel
          </Button>
          <Button variant="primary" type="button" disabled>
            Insert
          </Button>
        </>
      }
    >
      <div className={styles.importHtmlLoadingColumns}>
        <section className={styles.importHtmlLoadingPreviewColumn} aria-label="Tree preview">
          <div className={styles.importHtmlLoadingColumnHeader}>
            <h3 className={styles.importHtmlLoadingColumnTitle}>Tree preview</h3>
          </div>
          <div className={styles.importHtmlPreviewSkeleton} aria-hidden="true">
            <span className={styles.importHtmlPreviewSkeletonSummary} />
            <span className={styles.importHtmlPreviewSkeletonRow} />
            <span className={styles.importHtmlPreviewSkeletonRowIndented} />
            <span className={styles.importHtmlPreviewSkeletonRowIndented} />
          </div>
        </section>

        <section className={styles.importHtmlLoadingEditorColumn} aria-label="HTML source">
          <div className={styles.importHtmlLoadingColumnHeader}>
            <h3 className={styles.importHtmlLoadingColumnTitle}>HTML</h3>
          </div>
          <div className={styles.importHtmlEditorSkeleton}>
            <CodeEditorSkeleton />
          </div>
        </section>
      </div>
    </Dialog>
  )
}

function SiteEditorLoadError({ message }: { message: string }) {
  return (
    <section className={styles.canvasBootstrapError} role="alert">
      <h1>Could not load CMS site</h1>
      <p>{message}</p>
    </section>
  )
}
