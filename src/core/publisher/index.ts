// Public API for the publisher engine.
//
// The publisher turns page trees into clean, static HTML + CSS at publish time
// (and renders dynamic fragments / previews at request time). External consumers
// import from `@core/publisher`; files inside this module import each other via
// relative paths and never through this barrel.

export { publishPage } from './render'
export type { PublishedRuntimePackageImportmap } from './render'
export type { DocumentMetaOverride } from './headTags'
export { serializeJsonLd } from './headTags'

export { isHiddenFromRender, renderNode, resolveSpecialRenderer, getSpecialRendererModuleIds } from './renderNode'

export { collectHoleSubtreeAssets } from './holeSubtreeModules'
export { findDynamicNodeIds, subtreeDependsOnMember } from './dynamicDetection'
export { showWhenPathsAllow, showWhenPathsAreGated, showWhenPathsTo } from './showWhenGate'

export type {
  RenderConfig,
  RenderAccumulators,
  RenderResolvedMedia,
  ResolvedLoopRenderData,
} from './renderConfig'

export { escapeProps } from './escapeProps'

export {
  addCspSources,
  createBaseCspPlan,
  cspMetaTag,
  parseCspContent,
  insertAfterCspMeta,
  rewriteCspMeta,
  serializeCsp,
  setCspDirective,
  restoreCspMeta,
} from './cspPlan'


export { escapeHtml, isSafeUrl, safeUrl, sanitiseCssValue } from './utils'

export { htmlAttributesAttr } from './htmlAttributesEmit'

export { injectNodeInlineStyles, injectNodeClassIds } from './classInjection'

export {
  bagToCSS,
  bagToInlineStyle,
  bagToReactStyle,
  createStyleRuleCssEmitter,
  generateClassCSS,
  isEmittableProperty,
} from './classCss'
export type {
  StyleRuleCssEmitter,
  StyleRuleDeclarationLayers,
  ViewportContext,
} from './classCss'

export {
  collectBackgroundImagePaths,
  collectBackgroundImagePathsFromStyleBag,
  collectNodeBackgroundImagePaths,
  collectSiteStyleBackgroundImagePaths,
  responsiveBackgroundImage,
} from './responsiveBackground'
export type { ResponsiveCssOptions } from './responsiveBackground'

export { collectClassCSS, CssCollector, sanitizeModuleCSS } from './cssCollector'
export {
  collectUsedStyleRuleIds,
  treeShakeStyleRules,
  treeShakeStyleRulesBySignature,
  usedStyleRuleIdSignature,
} from './styleRuleTreeShake'

export { buildSiteFrameworkCss, generateFrameworkCss } from './frameworkCss'

export { collectUserStylesheetCss } from './userStylesheets'

export { PUBLISHER_RESET_CSS } from './reset'
export { PUBLISHER_LAYERED_RESET_CSS, inFrameworkLayer } from './baselineLayers'

export { resolveAutoSizes } from './sizesResolver'

export type { CssBundleFile, SiteCssBundle, SiteCssBundleId } from './siteCssBundle'
