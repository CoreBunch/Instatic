/**
 * PropertiesPanelBody — selects which inspector surface to show inside the
 * scrollable content area of the Properties panel.
 *
 * Five branches, in priority order:
 *   1. A class is selected via the Selectors panel → global selector inspector
 *      (no node context, just the rule + style sections).
 *   2. Multiple nodes are selected → multi-select inspector.
 *   3. No node + no selector, but we're inside a Visual Component canvas →
 *      show the VC's param surface.
 *   4. No node at all (page canvas with nothing selected) → empty hint.
 *   5. A `base.visual-component-ref` is selected → instance view (params +
 *      override matrix). Other nodes → Styles/Attributes switcher with the
 *      existing ClassPicker + StyleSurface behind the Styles view.
 *
 * This component is the branch router for the inspector surfaces. It owns only
 * the local Styles/Attributes node-view switch; PropertiesPanel still composes
 * the moduleTabContent JSX once (via `renderModuleTabContent`) and passes it
 * in, keeping the schema → control dispatch reusable across surfaces.
 */
import { useState } from 'react'
import { EmptyState } from '@ui/components/EmptyState'
import { useEditorStore } from '@site/store/store'
import { useEditorPermissions } from '@site/editorPermissionsContext'
import type { AnyModuleDefinition } from '@core/module-engine'
import type { StyleRule, PageNode } from '@core/page-tree'
import type { VisualComponent } from '@core/visualComponents'
import type { ActiveDocument } from '../../store/slices/uiSlice'
import { Button } from '@ui/components/Button'
import { ClassPicker, type ClassPickerHandle } from './ClassPicker'
import { StyleSurface } from './StyleSurface'
import { readShowWhen } from '@core/members'
import { readShowIf } from '@core/templates'
import { ShowWhenControl } from './ShowWhenControl'
import { ShowIfControl } from './ShowIfControl'
import { HtmlAttributesPanel } from './HtmlAttributesPanel'
import { ComponentRefView } from './ComponentRefView'
import { ComponentParamsOverview } from './ComponentParamsOverview'
import { ConvertToComponentButton } from './ConvertToComponentButton'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { MultiSelectorInspector } from './MultiSelectorInspector'
import { SelectorInspector } from './SelectorInspector'
import { canComponentizeNode } from '@site/componentization'
import styles from './PropertiesPanel.module.css'

interface PropertiesPanelBodyProps {
  selectedSelectorClass: StyleRule | null
  selectedSelectorClassId: string | null
  selectedSelectorClassIds: string[]
  isSelectorMultiSelect: boolean
  isMultiSelect: boolean
  selectedNodeIds: string[]
  selectedNode: PageNode | null
  selectedNodeId: string | null
  definition: AnyModuleDefinition | null | undefined
  activeDocument: ActiveDocument | null
  activeVc: VisualComponent | null
  activeClass: StyleRule | null
  activeClassId: string | null
  moduleTabContent: React.ReactNode
  classPickerRef: React.RefObject<ClassPickerHandle | null>
  onFocusClassPicker: () => void
}

type NodeInspectorView = 'styles' | 'attributes' | 'visibility'

export function PropertiesPanelBody(props: PropertiesPanelBodyProps): React.ReactNode {
  const {
    selectedSelectorClass,
    selectedSelectorClassId,
    selectedSelectorClassIds,
    isSelectorMultiSelect,
    isMultiSelect,
    selectedNodeIds,
    selectedNode,
    selectedNodeId,
    definition,
    activeDocument,
    activeVc,
    activeClass,
    activeClassId,
    moduleTabContent,
    classPickerRef,
    onFocusClassPicker,
  } = props
  const permissions = useEditorPermissions()
  // Visibility rules and components belong to pages. Of the attributes, an email has the description of a picture.
  const isEmail = useEditorStore((s) => s.editorSurface === 'email')
  const [activeNodeView, setActiveNodeView] = useState<NodeInspectorView>('styles')

  // Selector multi-selection (Selectors panel checkboxes) takes priority — the
  // user explicitly built a bulk set and expects the bulk action surface.
  if (isSelectorMultiSelect) {
    return <MultiSelectorInspector selectedSelectorClassIds={selectedSelectorClassIds} />
  }

  if (selectedSelectorClass) {
    return (
      <SelectorInspector cls={selectedSelectorClass} />
    )
  }

  if (isMultiSelect) {
    return <MultiSelectionInspector selectedNodeIds={selectedNodeIds} />
  }

  if (!selectedNode || !definition) {
    const inEmptyVcCanvas =
      activeDocument?.kind === 'visualComponent' &&
      selectedNodeId === null &&
      selectedSelectorClassId === null &&
      !!activeVc
    if (inEmptyVcCanvas && activeVc) {
      return <ComponentParamsOverview vc={activeVc} />
    }
    return (
      <EmptyState
        variant="centered"
        title="Select an element on the canvas to view its properties."
      />
    )
  }

  if (selectedNode.moduleId === 'base.visual-component-ref') {
    // Visual Component instance view (Task #438 / Contribution #619 §8.5).
    return (
      <ComponentRefView
        nodeId={selectedNodeId!}
        componentId={String(selectedNode.props.componentId ?? '')}
        propOverrides={(selectedNode.props.propOverrides ?? {}) as Record<string, unknown>}
      />
    )
  }

  // Default node surface — ClassPicker above StyleSurface.
  //
  // ClassPicker mutates the classes registry, so it is style-editing. Hide it
  // from callers without `site.style.edit` — a content-only Client can't add
  // or remove classes regardless.
  //
  // ConvertToComponentButton is structural (it adds a new VC to the registry
  // and replaces the selected subtree with a ref) — gate on structure.
  const showConvertToComponent =
    !isEmail && permissions.canEditStructure && canComponentizeNode(activeDocument, selectedNode)

  // Any stored rule counts, a broken one too: it hides the element from everyone.
  const hasVisibilityRule =
    readShowWhen(selectedNode.props) !== null || readShowIf(selectedNode.props) !== null

  const showNodeViews = !isEmail || selectedNode.moduleId === 'base.image'
  const nodeView = showNodeViews && !(isEmail && activeNodeView === 'visibility') ? activeNodeView : 'styles'

  return (
    <div className={styles.nodeArea}>
      {showNodeViews && <nav className={styles.nodeViewSwitcher} aria-label="Element options">
        <Button
          variant="ghost"
          size="xs"
          className={styles.nodeViewButton}
          active={nodeView === 'styles'}
          onClick={() => setActiveNodeView('styles')}
        >
          Styles
        </Button>
        <Button
          variant="ghost"
          size="xs"
          className={styles.nodeViewButton}
          active={nodeView === 'attributes'}
          onClick={() => setActiveNodeView('attributes')}
        >
          Attributes
        </Button>
        {!isEmail && <Button
          variant="ghost"
          size="xs"
          className={styles.nodeViewButton}
          active={nodeView === 'visibility'}
          onClick={() => setActiveNodeView('visibility')}
        >
          Visibility
          {hasVisibilityRule && (
            <span className={styles.nodeViewDot} role="img" aria-label="A rule is set" />
          )}
        </Button>}
      </nav>}

      {/* ClassPicker — always visible to style-edit-capable callers. Hidden
          for content-only Clients. */}
      {nodeView === 'styles' && (permissions.canEditStyle || showConvertToComponent) && (
        <div className={styles.headerClassPicker}>
          {permissions.canEditStyle ? (
            <ClassPicker
              ref={classPickerRef}
              nodeId={selectedNodeId!}
              trailingAction={
                showConvertToComponent
                  ? <ConvertToComponentButton nodeId={selectedNodeId!} />
                  : undefined
              }
            />
          ) : (
            <ConvertToComponentButton nodeId={selectedNodeId!} />
          )}
        </div>
      )}

      {/* Unified StyleSurface: Module section + CSS sections (scroll-anchor) */}
      {nodeView === 'styles' ? (
        <StyleSurface
          definition={definition}
          activeClass={activeClass}
          activeClassId={activeClassId}
          nodeId={selectedNodeId}
          inlineStyles={selectedNode.inlineStyles}
          moduleContent={moduleTabContent}
          onFocusClassPicker={onFocusClassPicker}
        />
      ) : nodeView === 'attributes' ? (
        <HtmlAttributesPanel
          nodeId={selectedNode.id}
          htmlAttributes={selectedNode.props.htmlAttributes}
          readOnly={!permissions.canEditStructure}
        />
      ) : (
        <>
          <ShowWhenControl
            nodeId={selectedNode.id}
            props={selectedNode.props}
            readOnly={!permissions.canEditStructure}
          />
          <ShowIfControl
            nodeId={selectedNode.id}
            props={selectedNode.props}
            readOnly={!permissions.canEditStructure}
          />
        </>
      )}
    </div>
  )
}
