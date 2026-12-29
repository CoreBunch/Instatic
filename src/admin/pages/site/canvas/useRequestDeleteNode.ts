import { getNodeDisplayName } from '@core/page-tree'
import { registry } from '@core/module-engine'
import { useConfirmDelete } from '@admin/shared/dialogs/ConfirmDeleteDialog'
import { selectActiveCanvasPage, useEditorStore } from '@site/store/store'

/**
 * The canvas's "delete this layer" request: confirm, then delete and drop the
 * selection. A locked layer cannot be deleted, so no confirm is offered for it.
 */
export function useRequestDeleteNode(): (nodeId: string) => void {
  const confirmDelete = useConfirmDelete()

  return (nodeId) => {
    const state = useEditorStore.getState()
    const page = selectActiveCanvasPage(state)
    if (!page) return
    const node = page.nodes[nodeId]
    if (node?.locked) return
    const definition = node ? registry.get(node.moduleId) : undefined
    const label = node
      ? getNodeDisplayName(node, definition, state.site?.visualComponents)
      : 'this layer'
    confirmDelete({
      title: 'Delete layer?',
      description: `${label} and any of its children will be removed. This can be undone with Ctrl/Cmd+Z.`,
      confirmLabel: 'Delete',
      commit: () => {
        const current = useEditorStore.getState()
        current.deleteNode(nodeId)
        if (nodeId === current.selectedNodeId) current.clearSelection()
      },
    })
  }
}
