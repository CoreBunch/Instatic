/**
 * base.outlet detection helpers — the single source of truth for the
 * one-outlet-per-document invariant.
 *
 * A document tree holds AT MOST ONE `base.outlet`: the template composer and
 * the canvas's read-only wrapper fill only the first, leaving any extra outlet
 * to render as a dead, empty placeholder. Every layer that needs to ask "does
 * this tree / subtree contain an outlet?" — the composer, the editor's
 * insertion gates, duplicate/paste guards, the module picker — goes through
 * these helpers.
 */
import type { PageNode } from '@core/page-tree'
import { normalizeHtmlAttributes, resolveHtmlTag } from '@core/htmlAttributes'

type Nodes = Record<string, PageNode>

/**
 * The first base.outlet id in a tree, or null when there is none.
 *
 * Deliberately forgiving: a template with NO outlet is an unfinished template
 * (the author's business, not a hard error); a template with MORE THAN ONE
 * outlet uses the first and leaves the rest to render empty. Nothing here
 * throws — an unfinished template never breaks publishing.
 */
export function firstOutletId(nodes: Nodes): string | null {
  for (const id in nodes) if (nodes[id].moduleId === 'base.outlet') return id
  return null
}

/** Whether a document tree contains at least one base.outlet. */
export function treeHasOutlet(tree: { nodes: Nodes }): boolean {
  return firstOutletId(tree.nodes) !== null
}

/**
 * Whether the subtree rooted at `rootId` contains a base.outlet. Used by the
 * duplicate guards: duplicating a section that carries the document's outlet
 * would mint a second one.
 */
export function subtreeHasOutlet(nodes: Nodes, rootId: string): boolean {
  const root = nodes[rootId]
  if (!root) return false
  if (root.moduleId === 'base.outlet') return true
  return root.children.some((childId) => subtreeHasOutlet(nodes, childId))
}

/**
 * Whether a spliced outlet keeps its own element around the content it hosts.
 *
 * On a page route (and for an outer template on an entry route) the composer
 * puts the matched content where the outlet was. An outlet the author left
 * untouched simply disappears, so templates that wrap the outlet in their own
 * `<main>` publish exactly as before. Once the author gives the outlet a class,
 * an inline style or an HTML attribute, it is published as an element (its
 * chosen tag) around the content, so what they styled is on the page.
 */
export function outletWrapsContent(outlet: PageNode): boolean {
  return (outlet.classIds?.length ?? 0) > 0
    || Object.keys(outlet.inlineStyles ?? {}).length > 0
    || Object.keys(normalizeHtmlAttributes(outlet.props.htmlAttributes)).length > 0
}

/**
 * The element a styled outlet becomes once content is spliced into it: a
 * `base.container` with the outlet's id, tag, classes, inline styles and
 * attributes, holding `children`. The outlet's own `html` binding and its
 * `data-instatic-content-region` marker are left behind: they belong to the
 * entry body the outlet renders on an entry route, not to spliced content.
 */
export function outletWrapperNode(outlet: PageNode, children: string[]): PageNode {
  const { tag, customTag, htmlAttributes } = outlet.props
  const wrapper: PageNode = {
    id: outlet.id,
    moduleId: 'base.container',
    props: {
      tag: resolveHtmlTag(tag, customTag),
      customTag: '',
      htmlAttributes: normalizeHtmlAttributes(htmlAttributes),
    },
    classIds: [...(outlet.classIds ?? [])],
    breakpointOverrides: {},
    ...(outlet.inlineStyles ? { inlineStyles: { ...outlet.inlineStyles } } : {}),
    ...(outlet.parentId !== undefined ? { parentId: outlet.parentId } : {}),
    children,
  }
  return wrapper
}
