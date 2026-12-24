/**
 * An email drawn in the canvas builder, as stored.
 *
 * It is the same node tree and the same class registry a page has, so the
 * site editor's canvas, layers and style controls work on it unchanged. What
 * differs is the modules (`email.*`, `src/modules/email/`) and what becomes
 * of it: `compile.ts` turns it into the table-based HTML mail clients read.
 */
import { Type, type Static } from '@sinclair/typebox'
import { parseStyleRule, parsePageNode, reindexNodeParents, type NodeTree, type PageNode, type StyleRule } from '@core/page-tree'
import { isRecord } from '@core/utils/isRecord'

export const MAIL_DESIGN_VERSION = 1
/** The most elements one email may have. Past this an email is clipped by its reader long before it is finished. */
export const MAIL_DESIGN_MAX_NODES = 600
const MAX_DESIGN_CLASSES = 300

export const MAIL_MODULE_IDS = [
  'email.section',
  'email.columns',
  'email.column',
  'email.heading',
  'email.text',
  'email.button',
  'email.image',
  'email.divider',
  'email.spacer',
  'email.links',
] as const
export type MailModuleId = (typeof MAIL_MODULE_IDS)[number]

export const MAIL_ROOT_MODULE_ID = 'base.body'

const MODULE_IDS: ReadonlySet<string> = new Set([...MAIL_MODULE_IDS, MAIL_ROOT_MODULE_ID])

export function isMailModuleId(id: string): boolean {
  return MODULE_IDS.has(id)
}

/** The wire shape. `parseMailDesign` is what decides whether a value really is a design. */
export const MailDesignSchema = Type.Object(
  {
    version: Type.Literal(MAIL_DESIGN_VERSION),
    tree: Type.Object({
      rootNodeId: Type.String({ minLength: 1, maxLength: 64 }),
      nodes: Type.Record(Type.String(), Type.Record(Type.String(), Type.Unknown())),
    }),
    styleRules: Type.Record(Type.String(), Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
)
export type MailDesignInput = Static<typeof MailDesignSchema>

export interface MailDesign {
  version: typeof MAIL_DESIGN_VERSION
  tree: NodeTree<PageNode>
  styleRules: Record<string, StyleRule>
}

export class MailDesignError extends Error {
  readonly path: string
  constructor(message: string, path: string) {
    super(message)
    this.name = 'MailDesignError'
    this.path = path
  }
}

/**
 * Read a stored or submitted design. Throws `MailDesignError` for a tree that
 * cannot be an email: a missing root, an element of a module that has no
 * email form (pasted from a page), a child that is not there, or a loop.
 */
export function parseMailDesign(raw: unknown): MailDesign {
  if (!isRecord(raw) || !isRecord(raw.tree) || !isRecord(raw.tree.nodes) || typeof raw.tree.rootNodeId !== 'string') {
    throw new MailDesignError('This is not an email design.', 'design')
  }
  const rootNodeId = raw.tree.rootNodeId
  const entries = Object.entries(raw.tree.nodes)
  if (entries.length > MAIL_DESIGN_MAX_NODES) {
    throw new MailDesignError(`An email can have at most ${MAIL_DESIGN_MAX_NODES} elements.`, 'design.tree.nodes')
  }
  const nodes: Record<string, PageNode> = {}
  for (const [id, value] of entries) {
    const path = `design.tree.nodes.${id}`
    let node: PageNode
    try {
      node = parsePageNode(value, path)
    } catch (err) {
      throw new MailDesignError('An element of this email cannot be read.', err instanceof Error ? err.message : path)
    }
    if (node.id !== id) throw new MailDesignError('An element of this email has the wrong id.', path)
    if (!isMailModuleId(node.moduleId)) {
      throw new MailDesignError(`"${node.moduleId}" is a page element and cannot be used in an email.`, path)
    }
    nodes[id] = node
  }
  if (nodes[rootNodeId]?.moduleId !== MAIL_ROOT_MODULE_ID) {
    throw new MailDesignError('This email design has no body.', 'design.tree.rootNodeId')
  }
  const seen = new Set<string>()
  const visit = (id: string): void => {
    if (seen.has(id)) throw new MailDesignError('An element of this email is used twice.', `design.tree.nodes.${id}`)
    seen.add(id)
    for (const child of nodes[id].children) {
      if (!nodes[child]) throw new MailDesignError('An element of this email is missing.', `design.tree.nodes.${child}`)
      visit(child)
    }
  }
  visit(rootNodeId)
  // What nothing refers to is not part of the email.
  for (const id of Object.keys(nodes)) if (!seen.has(id)) delete nodes[id]
  reindexNodeParents(nodes)

  const styleRules: Record<string, StyleRule> = {}
  if (isRecord(raw.styleRules)) {
    for (const [id, value] of Object.entries(raw.styleRules).slice(0, MAX_DESIGN_CLASSES)) {
      const rule = parseStyleRule(value)
      if (rule && rule.id === id) styleRules[id] = rule
    }
  }
  return { version: MAIL_DESIGN_VERSION, tree: { rootNodeId, nodes }, styleRules }
}
