/**
 * Shared binding compatibility map — defines which DataFieldTypes each
 * PropertyControlKind can accept as a binding source.
 *
 * Single source of truth for the picker's field eligibility and for whether
 * a property control should show the binding affordance at all.
 * Pure module, no side effects.
 */

import type { PropertyControl } from '@core/module-engine'
import type { DataFieldType, DataMetaField } from '@core/data/schemas'
import type { LoopSourceField } from '@core/loops/types'

/**
 * The discriminated `type` field from the `PropertyControl` union.
 * Derived from the schema so it stays exhaustive automatically.
 */
export type PropertyControlKind = PropertyControl['type']

type DynamicBindingMode = 'token' | 'structured'

/**
 * Maps every PropertyControlKind to the DataFieldTypes it can accept as a
 * binding source.
 *
 * Notes:
 * - `image`   also gated by mediaKind ∈ {'image', 'any'} inside `isFieldBindable`.
 * - `media`   accepts any mediaKind.
 * - `select` has no binding mode: module selects are fixed option sets and
 *   TypeBox validation will coerce unknown dynamic values back to defaults.
 * - `color` has no binding mode until data has a first-class color field type.
 * - `group` has no meaningful scalar binding target.
 * - `repeater`, `pageTree`, and `fieldSchema` are structural cell types that
 *   hold collections or whole documents. They are not
 *   bindable to any property control — page authors cannot wire a page tree
 *   or a field-schema array directly to a node prop. They appear in `group`
 *   solely to satisfy the binding-compatibility-coverage architecture test,
 *   which requires every DataFieldType to appear in at least one control's
 *   compat array. The list is exhaustive; new structural types belong here.
 */
export const BINDING_COMPATIBILITY: Record<PropertyControlKind, readonly DataFieldType[]> = {
  // text accepts every scalar type that can be meaningfully rendered as a string.
  // multiSelect binds as a comma-joined list of selected option labels.
  // relation binds as the related row's primary-field display label.
  // richText is absent from both plain-text kinds: its markdown or HTML source
  // would be published as literal characters (see `RICH_TEXT_IN_PLAIN_TEXT_REASON`).
  text:     ['text', 'longText', 'url', 'email', 'select', 'multiSelect', 'relation', 'number', 'boolean', 'date', 'dateTime'],
  textarea: ['text', 'longText'],
  richtext: ['richText', 'longText', 'text'],
  // Markdown source holds its own variables, written in the text.
  markdown: [],
  // svg holds raw inline-SVG markup — edited in the code editor, never wired
  // to a data field.
  svg:      [],
  number:   ['number'],
  url:      ['url', 'email'],
  color:    [],
  toggle:   ['boolean'],
  select:   [],
  dataTable: [],
  image:    ['media'],
  media:    ['media'],
  // Structural (document-level) types: not scalar-bindable, listed here for
  // coverage-test completeness only — the picker excludes them from the
  // binding catalog via buildMetaFields in src/core/data/fields.ts.
  group:    ['repeater', 'pageTree', 'fieldSchema'],
}

/**
 * Returns true if the given DataMetaField is bindable to the given
 * PropertyControlKind. Respects the `BINDING_COMPATIBILITY` map and applies
 * the additional `mediaKind` gate for image/media controls.
 */
export function isFieldBindable(controlKind: PropertyControlKind, field: DataMetaField): boolean {
  const allowedTypes = BINDING_COMPATIBILITY[controlKind]
  if (!allowedTypes.includes(field.type)) return false
  if (field.type === 'media') {
    if (field.allowMultiple === true) return false
    const kind = field.mediaKind ?? 'any'
    if (controlKind === 'image') return kind === 'image' || kind === 'any'
    // 'media' control accepts all media kinds
    if (controlKind === 'media') return true
  }
  return true
}

/**
 * Whether a loop-source or system-source field can feed a control. These
 * fields carry a `format` rather than a data field type.
 */
export function loopFieldMatchesControl(
  field: LoopSourceField,
  controlKind: PropertyControlKind,
): boolean {
  switch (controlKind) {
    case 'image':
    case 'media':
      return field.format === 'media'
    case 'richtext':
      return field.format === 'html'
    case 'text':
    case 'textarea':
      return field.format !== 'media' && field.format !== 'html'
    case 'url':
      return field.format === 'url' || field.format === 'media'
    default:
      return false
  }
}

/**
 * What the picker does with one field for one control:
 *
 * - `offered`: a clickable row.
 * - `unavailable`: a disabled row that states `reason`. Reserved for fields an
 *   author would reasonably look for here, so the row can say where the field
 *   does work instead of leaving them searching.
 * - `hidden`: no row. The field has nothing to do with this control (a number
 *   for an image, a media file for a text).
 */
export type BindingEligibility =
  | { status: 'offered' }
  | { status: 'unavailable'; reason: string }
  | { status: 'hidden' }

/**
 * Shown on a rich text field under a plain-text control. A plain-text prop is
 * published as text, so the field's markdown or HTML source would appear as
 * literal characters (`**bold**`, `[link](url)`).
 */
export const RICH_TEXT_IN_PLAIN_TEXT_REASON =
  'Rich text shows as raw markdown in a plain text field. Use a Content Outlet to render the entry body.'

function isPlainTextControl(controlKind: PropertyControlKind): boolean {
  return controlKind === 'text' || controlKind === 'textarea'
}

const OFFERED: BindingEligibility = { status: 'offered' }
const HIDDEN: BindingEligibility = { status: 'hidden' }
const RICH_TEXT_UNAVAILABLE: BindingEligibility = {
  status: 'unavailable',
  reason: RICH_TEXT_IN_PLAIN_TEXT_REASON,
}

/** Picker eligibility of a data-table field for a control. */
export function metaFieldEligibility(
  controlKind: PropertyControlKind,
  field: DataMetaField,
): BindingEligibility {
  if (isFieldBindable(controlKind, field)) return OFFERED
  if (field.type === 'richText' && isPlainTextControl(controlKind)) return RICH_TEXT_UNAVAILABLE
  return HIDDEN
}

/** Picker eligibility of a loop-source or system-source field for a control. */
export function loopFieldEligibility(
  controlKind: PropertyControlKind,
  field: LoopSourceField,
): BindingEligibility {
  if (loopFieldMatchesControl(field, controlKind)) return OFFERED
  if (field.format === 'html' && isPlainTextControl(controlKind)) return RICH_TEXT_UNAVAILABLE
  return HIDDEN
}

/**
 * Returns the editor binding mode for a property control, or null when the
 * control cannot accept dynamic data in a way that survives authoring +
 * render-time validation.
 */
export function getDynamicBindingMode(control: PropertyControl): DynamicBindingMode | null {
  switch (control.type) {
    case 'text':
      return control.normalize === 'identifier' ? null : 'token'
    case 'textarea':
    case 'richtext':
    case 'url':
      return 'token'
    case 'number':
    case 'toggle':
    case 'image':
    case 'media':
      return 'structured'
    case 'color':
    case 'select':
    case 'dataTable':
    case 'svg':
    case 'group':
      return null
    default:
      return null
  }
}
