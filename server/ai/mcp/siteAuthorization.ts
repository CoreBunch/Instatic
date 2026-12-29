/**
 * Authorization for browser-relayed MCP site tools.
 *
 * The browser executes a relayed tool with the connector owner's session, so
 * the save it ends in is checked against the owner's rights, not against the
 * narrower grant of the connector. Most tools make one kind of change, and
 * their `requiredCapabilities` already ask the connector for exactly that. The
 * tools below can make several kinds depending on their input; here that input
 * is held to the same categories as a save (`server/writePolicy/`).
 *
 * Every relayed site tool has an entry here. A tool without one is refused,
 * so a new tool cannot reach the browser unchecked.
 */
import { JSDOM } from 'jsdom'
import type { CoreCapability } from '@core/capabilities'
import {
  AssignClassInputSchema,
  InsertHtmlInputSchema,
  RemoveClassInputSchema,
  ReplaceNodeHtmlInputSchema,
  UpdateNodePropsInputSchema,
  WriteCodeAssetInputSchema,
} from '@core/ai'
import { normalizePath } from '@core/files/pathValidation'
import { importHtml } from '@core/htmlImport'
import type { SiteDocument } from '@core/page-tree'
import { parseValue } from '@core/utils/typeboxHelpers'
import type { DbClient } from '../../db/client'
import type { BranchScope } from '../../branches/scope'
import { runPublishFlush } from '../../publish/publishFlush'
import { getDraftSiteDocument } from '../../repositories/publish'
import { propChangeCapability } from '../../writePolicy/pageDiff'

/** The capabilities a call needs beyond the ones its tool gate asked for. */
type InputRule = (input: unknown, site: SiteDocument) => Iterable<CoreCapability>

/** The tool's own `requiredCapabilities` cover every change it can make. */
const TOOL_GATE = 'tool-gate'

const SITE_TOOL_RULES: ReadonlyMap<string, typeof TOOL_GATE | InputRule> = new Map<string, typeof TOOL_GATE | InputRule>([
  ['site_insert_html', (input, site) => htmlNeeds(parseValue(InsertHtmlInputSchema, input).html, site)],
  ['site_replace_node_html', (input, site) => htmlNeeds(parseValue(ReplaceNodeHtmlInputSchema, input).html, site)],
  ['site_update_node_props', nodePropsNeed],
  ['site_write_code_asset', codeAssetNeeds],
  ['site_assign_class', (input, site) => nodeNeeds(parseValue(AssignClassInputSchema, input).nodeId, site)],
  ['site_remove_class', (input, site) => nodeNeeds(parseValue(RemoveClassInputSchema, input).nodeId, site)],
  ['site_get_node_html', TOOL_GATE],
  ['site_read_document', TOOL_GATE],
  ['site_open_document', TOOL_GATE],
  ['site_render_snapshot', TOOL_GATE],
  ['site_delete_node', TOOL_GATE],
  ['site_move_node', TOOL_GATE],
  ['site_rename_node', TOOL_GATE],
  ['site_duplicate_node', TOOL_GATE],
  ['site_apply_css', TOOL_GATE],
  ['site_list_code_assets', TOOL_GATE],
  ['site_read_code_asset', TOOL_GATE],
  ['site_patch_code_asset', TOOL_GATE],
  ['site_inspect_code_runtime', TOOL_GATE],
  ['site_add_page', TOOL_GATE],
  ['site_delete_page', TOOL_GATE],
  ['site_rename_page', TOOL_GATE],
  ['site_set_page_seo', TOOL_GATE],
  ['site_duplicate_page', TOOL_GATE],
  ['site_set_page_template', TOOL_GATE],
  ['site_clear_page_template', TOOL_GATE],
  ['site_set_color_tokens', TOOL_GATE],
  ['site_set_font_tokens', TOOL_GATE],
  ['site_set_type_scale', TOOL_GATE],
  ['site_set_spacing_scale', TOOL_GATE],
])

/** Inserting nodes is structure. A stylesheet, or a class the site does not have yet, also adds style rules. */
function htmlNeeds(html: string, site: SiteDocument): CoreCapability[] {
  const { window } = new JSDOM('')
  try {
    const { nodes, styleCss } = importHtml(html, {
      parseDocument: (source) => new window.DOMParser().parseFromString(source, 'text/html'),
    })
    const known = new Set(Object.values(site.styleRules).map((rule) => rule.name))
    const addsClass = Object.values(nodes).some((node) => (node.classIds ?? []).some((name) => !known.has(name)))
    return styleCss.trim() || addsClass ? ['site.style.edit'] : []
  } finally {
    window.close()
  }
}

/** Any change inside a component is structural work, as is one to a node the draft does not show on a page. */
function nodeNeeds(nodeId: string, site: SiteDocument): CoreCapability[] {
  const inComponent = site.visualComponents.some((vc) => Object.hasOwn(vc.tree.nodes, nodeId))
  const onPage = site.pages.some((page) => Object.hasOwn(page.nodes, nodeId))
  return inComponent || !onPage ? ['site.structure.edit'] : []
}

/** Each prop by its category in the module schema; a breakpoint override is style. */
function nodePropsNeed(input: unknown, site: SiteDocument): Set<CoreCapability> {
  const { nodeId, breakpointId, patch } = parseValue(UpdateNodePropsInputSchema, input)
  const needed = new Set(nodeNeeds(nodeId, site))
  const pageNodes = site.pages.flatMap((page) => Object.hasOwn(page.nodes, nodeId) ? [page.nodes[nodeId]!] : [])
  if (breakpointId) return needed.add('site.style.edit')
  for (const node of pageNodes) {
    for (const key of Object.keys(patch)) needed.add(propChangeCapability(node.moduleId, key))
  }
  return needed
}

/** Creating a file is structure. New text in an existing one is style, and a new package is a dependency change. */
function codeAssetNeeds(input: unknown, site: SiteDocument): CoreCapability[] {
  const { path, content, dependencies = {} } = parseValue(WriteCodeAssetInputSchema, input)
  const needed: CoreCapability[] = []
  const existing = site.files.find((file) => file.path === normalizePath(path))
  if (existing && existing.content !== content) needed.push('site.style.edit')
  const declared = site.packageJson.dependencies ?? {}
  if (Object.entries(dependencies).some(([name, version]) => declared[name] !== version)) {
    needed.push('runtime.dependencies')
  }
  return needed
}

export async function authorizeMcpSiteTool(
  db: DbClient,
  capabilities: readonly CoreCapability[],
  toolName: string,
  input: unknown,
  /** The branch the connected workspace has open: the tool acts there. */
  scope: BranchScope,
): Promise<void> {
  const rule = SITE_TOOL_RULES.get(toolName)
  if (!rule) throw new Error(`Tool ${toolName} has no relay authorization rule.`)
  if (rule === TOOL_GATE) return

  // The open editor's latest edits reach the database on a short delay.
  await runPublishFlush()
  const site = await getDraftSiteDocument(db, scope)
  if (!site) throw new Error('No site found.')
  for (const capability of rule(input, site)) {
    if (!capabilities.includes(capability)) {
      throw new Error(`This ${toolName} call needs ${capability}, which this connection does not have.`)
    }
  }
}
