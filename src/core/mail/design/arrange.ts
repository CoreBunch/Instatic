/**
 * Keeps an email's tree a shape the compiler can lay out, whatever was
 * dropped, pasted or deleted where: sections sit directly on the body and
 * hold everything else, and a row of columns holds only columns. The builder
 * runs it inside every edit, so the repair is part of the same undo step.
 */
import type { NodeTree, PageNode } from '@core/page-tree'
import { columnShares } from './compile'
import type { MailModuleId } from './schema'

export const MAIL_COLUMNS_DEFAULTS = { layout: '1-1', gap: 24, stack: true, align: 'top' }
const MAX_LAYOUT_COLUMNS = 6

const layoutCount = (layout: unknown) => Math.min(MAX_LAYOUT_COLUMNS, Math.max(1, String(layout ?? '').split('-').length))

/** `previous` is the tree before the edit: it tells a changed layout from a deleted column. */
export function arrangeMailTree(tree: NodeTree<PageNode>, newId: () => string, previous?: NodeTree<PageNode>): void {
  const { nodes, rootNodeId } = tree

  const add = (moduleId: MailModuleId, parentId: string, children: string[], props: Record<string, unknown> = {}): string => {
    const id = newId()
    nodes[id] = { id, moduleId, props, breakpointOverrides: {}, children, classIds: [], parentId }
    for (const child of children) nodes[child].parentId = id
    return id
  }
  const isIn = (moduleId: string, id: string) => nodes[id]?.moduleId === moduleId

  // Sections and columns dropped somewhere they cannot be.
  let lastSection = ''
  const visit = (id: string): void => {
    const node = nodes[id]
    for (const childId of [...node.children]) {
      if (isIn('email.section', childId)) {
        node.children = node.children.filter((other) => other !== childId)
        const siblings = nodes[rootNodeId].children
        siblings.splice(siblings.indexOf(lastSection) + 1, 0, childId)
        nodes[childId].parentId = rootNodeId
        lastSection = childId
      } else if (isIn('email.column', childId) && node.moduleId !== 'email.columns') {
        const row = add('email.columns', id, [childId], { ...MAIL_COLUMNS_DEFAULTS, layout: '1' })
        node.children[node.children.indexOf(childId)] = row
      }
      visit(childId)
    }
  }
  for (const childId of [...nodes[rootNodeId].children]) {
    lastSection = childId
    visit(childId)
  }

  // What was put straight on the body gets a section around it.
  if (nodes[rootNodeId].children.some((id) => !isIn('email.section', id))) {
    const arranged: string[] = []
    let loose: string[] = []
    const close = () => {
      if (loose.length > 0) arranged.push(add('email.section', rootNodeId, loose))
      loose = []
    }
    for (const id of nodes[rootNodeId].children) {
      if (isIn('email.section', id)) {
        close()
        arranged.push(id)
      } else loose.push(id)
    }
    close()
    nodes[rootNodeId].children = arranged
  }

  for (const id of Object.keys(nodes)) {
    const row = nodes[id]
    if (row?.moduleId !== 'email.columns') continue
    if (row.children.some((child) => !isIn('email.column', child))) {
      row.children = row.children.map((child) => (isIn('email.column', child) ? child : add('email.column', id, [child])))
    }
    const before = previous?.nodes[id]
    const wanted = layoutCount(row.props.layout)
    if (row.children.length === 0 || (before && before.props.layout !== row.props.layout)) {
      while (row.children.length < wanted) row.children.push(add('email.column', id, []))
      for (const extra of row.children.splice(wanted)) {
        const last = nodes[row.children[wanted - 1]]
        for (const child of nodes[extra].children) nodes[child].parentId = last.id
        last.children.push(...nodes[extra].children)
        delete nodes[extra]
      }
    } else if (wanted !== row.children.length) {
      row.props = { ...row.props, layout: columnShares('', row.children.length).join('-') }
    }
  }
}
