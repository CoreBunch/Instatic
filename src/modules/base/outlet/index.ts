/**
 * base.outlet — the single content outlet for templates.
 *
 * Polymorphic: the composer either splices matched content (a page tree or a
 * nested template) in place of this node, OR — for the innermost outlet on an
 * entry route — leaves it here to render the current entry's body. The
 * `data-instatic-content-region` marker is what the Content workspace's Live
 * mode mounts Tiptap against, so it is emitted unconditionally.
 *
 * The outlet renders as an author-chosen semantic element (default `<main>`),
 * sharing the tag-selection helpers with `base.container` / `base.loop`. The
 * `html` prop is NOT author-editable — it is the binding target the publisher
 * fills with the current entry's body (`{currentEntry.body}`). It is declared as
 * a `hidden` richtext control: typed so `escapeProps` sanitises it, but rendered
 * with no panel control.
 *
 * Where content is spliced in (page routes, and an outer template on an entry
 * route) an untouched outlet disappears; one with a class, an inline style or
 * an attribute is published as its tag around the content
 * (`outletWrapsContent` in `@core/templates`).
 */
import type { ModuleDefinition } from '@core/module-engine'
import { registry } from '@core/module-engine'
import { Value } from '@core/utils/typeboxHelpers'
import { TargetSolidIcon } from 'pixel-art-icons/icons/target-solid'
import { resolveHtmlTag } from '@core/htmlAttributes'
import { htmlAttributesAttr } from '@core/publisher'
import { htmlAttributesControl } from '@modules/base/shared/htmlAttributes'
import { customHtmlTagControl, htmlTagControl } from '@modules/base/utils/htmlTag'
import { OutletEditor } from './OutletEditor'
import { OutletPropsSchema, type OutletStoredProps } from './props'

export const OutletModule: ModuleDefinition<OutletStoredProps> = {
  id: 'base.outlet',
  name: 'Content Outlet',
  description: 'Where matched content (a page or the current entry body) flows in.',
  category: 'CMS',
  version: '1.0.0',
  icon: TargetSolidIcon,
  trusted: true,
  canHaveChildren: false,

  schema: {
    tag: {
      ...htmlTagControl(),
      description: 'Where a page fills this outlet, the outlet is output as this tag only once it has a class, a style or an attribute. Otherwise the page takes its place.',
    },
    customTag: customHtmlTagControl(),
    /**
     * Binding target only — the publisher fills this with the current entry's
     * richtext body (`{currentEntry.body}`) or a bound VC param. Declared as a
     * hidden richtext control so the publisher's `escapeProps` sanitises it via
     * DOMPurify (rather than HTML-escaping it, which would entity-encode the
     * rendered body). `hidden: true` keeps it out of the Properties panel — it
     * is never hand-edited.
     */
    html: { type: 'richtext', label: 'Content', hidden: true },
    htmlAttributes: htmlAttributesControl(),
  },

  propsSchema: OutletPropsSchema,
  defaults: Value.Create(OutletPropsSchema),

  component: OutletEditor,

  htmlTag: (props) => resolveHtmlTag(props.tag, props.customTag),

  render: (props) => {
    const tag = resolveHtmlTag(props.tag, props.customTag)
    const html = typeof props.html === 'string' ? props.html : ''
    // Authored attributes follow the module's own, so a clash keeps the
    // content-region marker: the browser reads the first of two same-named
    // attributes.
    return { html: `<${tag} data-instatic-content-region${htmlAttributesAttr(props.htmlAttributes)}>${html}</${tag}>` }
  },
}

registry.registerOrReplace(OutletModule)
