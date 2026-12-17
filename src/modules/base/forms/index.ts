/**
 * base form primitives — semantic HTML form modules.
 *
 * Each form element is a real canvas node. Presets may insert these modules
 * together, but there is no hidden field-builder shape inside `base.form`.
 */
import type { ModuleDefinition } from '@core/module-engine'
import { registry } from '@core/module-engine'
import { Type, Value, type Static } from '@core/utils/typeboxHelpers'
import { submitUsesChildren } from './content'
import { normalizeIdentifierValue } from '@core/utils/identifier'
import { safeUrl } from '@modules/base/utils/escape'
import { FORM_RUNTIME_JS } from './formRuntimeJs'
import { FileTextSolidIcon } from 'pixel-art-icons/icons/file-text-solid'
import { TextStartTIcon } from 'pixel-art-icons/icons/text-start-t'
import { CheckboxSolidIcon } from 'pixel-art-icons/icons/checkbox-solid'
import { SendSolidIcon } from 'pixel-art-icons/icons/send-solid'
import { WarningDiamondSolidIcon } from 'pixel-art-icons/icons/warning-diamond-solid'
import {
  CheckboxEditor,
  FormEditor,
  FormMessageEditor,
  InputEditor,
  LabelEditor,
  OptionEditor,
  OptionGroupEditor,
  RadioEditor,
  SelectEditor,
  SubmitEditor,
  TextareaEditor,
} from './FormControls'
import {
  htmlAttributesControl,
  HtmlAttributesPropSchemaOptions,
} from '@modules/base/shared/htmlAttributes'
import { htmlAttributesAttr } from '@core/publisher'
import {
  DEFAULT_MEMBER_FORM_ACTION,
  MEMBER_FORM_ACTIONS,
  PAIR_FORM_ACTION,
  memberFormAction,
  memberFormActionPath,
} from '@core/members'

const FormPropsSchema = Type.Object({
  mode: Type.Union([Type.Literal('cms'), Type.Literal('custom'), Type.Literal('member')], { default: 'cms' }),
  /** Which member action a `member` form performs: a path under `/_instatic/members/`. */
  memberAction: Type.String({ default: DEFAULT_MEMBER_FORM_ACTION }),
  formId: Type.String({ default: 'form' }),
  targetTableId: Type.String({ default: '' }),
  action: Type.String({ default: '' }),
  method: Type.Union([Type.Literal('get'), Type.Literal('post'), Type.Literal('dialog')], { default: 'post' }),
  successBehavior: Type.Union([Type.Literal('message'), Type.Literal('redirect')], { default: 'message' }),
  successMessage: Type.String({ default: 'Thanks. Your submission was received.' }),
  redirectUrl: Type.String({ default: '' }),
  honeypotName: Type.String({ default: 'company' }),
  minSubmitSeconds: Type.Number({ default: 2 }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type FormProps = Static<typeof FormPropsSchema>

const LabelPropsSchema = Type.Object({
  text: Type.String({ default: 'Label' }),
  targetMode: Type.Union([Type.Literal('auto'), Type.Literal('explicit')], { default: 'auto' }),
  targetId: Type.String({ default: '' }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type LabelProps = Static<typeof LabelPropsSchema>

const InputPropsSchema = Type.Object({
  inputType: Type.Union([
    Type.Literal('text'),
    Type.Literal('email'),
    Type.Literal('password'),
    Type.Literal('search'),
    Type.Literal('tel'),
    Type.Literal('url'),
    Type.Literal('number'),
    Type.Literal('date'),
    Type.Literal('time'),
    Type.Literal('datetime-local'),
    Type.Literal('file'),
    Type.Literal('hidden'),
  ], { default: 'text' }),
  multiple: Type.Boolean({ default: false }),
  fieldId: Type.String({ default: '' }),
  name: Type.String({ default: '' }),
  id: Type.String({ default: '' }),
  placeholder: Type.String({ default: '' }),
  value: Type.String({ default: '' }),
  required: Type.Boolean({ default: false }),
  disabled: Type.Boolean({ default: false }),
  readOnly: Type.Boolean({ default: false }),
  autocomplete: Type.String({ default: '' }),
  min: Type.String({ default: '' }),
  max: Type.String({ default: '' }),
  minLength: Type.Number({ default: 0 }),
  maxLength: Type.Number({ default: 0 }),
  pattern: Type.String({ default: '' }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type InputProps = Static<typeof InputPropsSchema>

const TextareaPropsSchema = Type.Object({
  fieldId: Type.String({ default: '' }),
  name: Type.String({ default: '' }),
  id: Type.String({ default: '' }),
  placeholder: Type.String({ default: '' }),
  value: Type.String({ default: '' }),
  required: Type.Boolean({ default: false }),
  disabled: Type.Boolean({ default: false }),
  readOnly: Type.Boolean({ default: false }),
  rows: Type.Number({ default: 4 }),
  minLength: Type.Number({ default: 0 }),
  maxLength: Type.Number({ default: 0 }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type TextareaProps = Static<typeof TextareaPropsSchema>

const SelectPropsSchema = Type.Object({
  fieldId: Type.String({ default: '' }),
  name: Type.String({ default: '' }),
  id: Type.String({ default: '' }),
  required: Type.Boolean({ default: false }),
  disabled: Type.Boolean({ default: false }),
  multiple: Type.Boolean({ default: false }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type SelectProps = Static<typeof SelectPropsSchema>

const OptionPropsSchema = Type.Object({
  value: Type.String({ default: '' }),
  label: Type.String({ default: 'Option' }),
  selected: Type.Boolean({ default: false }),
  disabled: Type.Boolean({ default: false }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type OptionProps = Static<typeof OptionPropsSchema>

const OptionGroupPropsSchema = Type.Object({
  label: Type.String({ default: 'Group' }),
  disabled: Type.Boolean({ default: false }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type OptionGroupProps = Static<typeof OptionGroupPropsSchema>

const ChoicePropsSchema = Type.Object({
  fieldId: Type.String({ default: '' }),
  name: Type.String({ default: '' }),
  id: Type.String({ default: '' }),
  value: Type.String({ default: 'on' }),
  checked: Type.Boolean({ default: false }),
  required: Type.Boolean({ default: false }),
  disabled: Type.Boolean({ default: false }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type ChoiceProps = Static<typeof ChoicePropsSchema>

const SubmitPropsSchema = Type.Object({
  label: Type.String({ default: 'Submit' }),
  disabled: Type.Boolean({ default: false }),
  formId: Type.String({ default: '' }),
  /**
   * The button's own `name` and `value`, sent with the form only when this
   * button is the one pressed. How a form with two buttons says which.
   */
  name: Type.String({ default: '' }),
  value: Type.String({ default: '' }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type SubmitProps = Static<typeof SubmitPropsSchema>

const FormMessagePropsSchema = Type.Object({
  formId: Type.String({ default: '' }),
  kind: Type.Union([Type.Literal('status'), Type.Literal('success'), Type.Literal('error')], { default: 'status' }),
  /** An error message only: show it for errors about this one field instead of every error. */
  fieldName: Type.String({ default: '' }),
  text: Type.String({ default: '' }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

type FormMessageProps = Static<typeof FormMessagePropsSchema>

export const FormModule: ModuleDefinition<FormProps> = {
  id: 'base.form',
  name: 'Form',
  description: 'A CMS-native, member, or custom HTML form.',
  category: 'Forms',
  version: '1.0.0',
  icon: FileTextSolidIcon,
  trusted: true,
  canHaveChildren: true,
  schema: {
    mode: { type: 'select', label: 'Mode', options: [
      { label: 'CMS-native', value: 'cms' },
      { label: 'Members', value: 'member' },
      { label: 'Custom action', value: 'custom' },
    ] },
    memberAction: {
      type: 'select',
      label: 'Member action',
      condition: { field: 'mode', eq: 'member' },
      options: MEMBER_FORM_ACTIONS.map((entry) => ({ label: entry.label, value: entry.action })),
    },
    formId: { type: 'text', label: 'Form ID', normalize: 'identifier' },
    targetTableId: { type: 'dataTable', label: 'Target data table', condition: { field: 'mode', eq: 'cms' } },
    action: { type: 'url', label: 'Action URL', condition: { field: 'mode', eq: 'custom' } },
    method: { type: 'select', label: 'Method', condition: { field: 'mode', eq: 'custom' }, options: [
      { label: 'GET', value: 'get' },
      { label: 'POST', value: 'post' },
      { label: 'Dialog', value: 'dialog' },
    ] },
    successBehavior: { type: 'select', label: 'Success behavior', options: [
      { label: 'Show message', value: 'message' },
      { label: 'Redirect', value: 'redirect' },
    ] },
    successMessage: { type: 'textarea', label: 'Success message', condition: { field: 'successBehavior', eq: 'message' } },
    redirectUrl: { type: 'url', label: 'Redirect URL', condition: { field: 'successBehavior', eq: 'redirect' } },
    honeypotName: { type: 'text', label: 'Honeypot field', condition: { field: 'mode', eq: 'cms' } },
    minSubmitSeconds: { type: 'number', label: 'Minimum fill seconds', condition: { field: 'mode', eq: 'cms' } },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: FormPropsSchema,
  defaults: Value.Create(FormPropsSchema),
  component: FormEditor,
  htmlTag: 'form',
  render: (props, renderedChildren) => {
    const formId = normalizeIdentifierValue(props.formId, 'form')
    const paired = props.mode === 'member' && props.memberAction === PAIR_FORM_ACTION
    const attrs = [
      `data-instatic-form-id="${formId}"`,
      `data-instatic-form-mode="${props.mode}"`,
      props.mode === 'cms' ? `data-instatic-target-table="${props.targetTableId}"` : '',
      props.mode === 'custom' ? `action="${safeUrl(props.action)}"` : '',
      props.mode === 'custom' ? `method="${props.method}"` : '',
      // A member form is a real POST to the member endpoint, so it works with
      // scripts off; the runtime upgrades it to an in-place submit.
      paired ? 'data-instatic-pair-form method="post"' :
      props.mode === 'member' ? `action="${memberFormActionPath(props.memberAction)}" method="post"` : '',
      props.successBehavior === 'message' ? `data-instatic-success-message="${props.successMessage}"` : '',
      props.successBehavior === 'redirect' ? `data-instatic-success-redirect="${safeUrl(props.redirectUrl)}"` : '',
    ].filter(Boolean).join(' ')
    // Authored attributes (progressive-enhancement hooks, ARIA, data-*) ride
    // alongside the generated form wiring instead of being dropped.
    const authored = htmlAttributesAttr(props.htmlAttributes)
    const honeypot = props.mode === 'cms'
      ? `<input type="text" name="${props.honeypotName}" autocomplete="off" tabindex="-1" data-instatic-honeypot hidden>`
      : ''
    return {
      html: `<form ${attrs}${authored}>${honeypot}${memberHiddenInputs(props)}${renderedChildren.join('')}</form>`,
      // CMS-native and member forms use the browser runtime; custom-action
      // forms are plain HTML form submissions and ship zero JS.
      ...(props.mode === 'custom' || paired ? {} : { js: FORM_RUNTIME_JS }),
    }
  },
}

/**
 * Hidden inputs a member form carries: the value from the page address it
 * posts back (an emailed link's token or an app's sign-in request) and, for
 * a script-less submit, where to go afterwards. The runtime fills the value
 * in from the address; a render has no request to read it from. The server
 * writes an app's sign-in request into a page it renders for one member
 * (`stampAppRequestId`), so that form also posts without scripts.
 */
function memberHiddenInputs(props: FormProps): string {
  if (props.mode !== 'member') return ''
  const linkParam = memberFormAction(props.memberAction)?.linkParam
  const token = linkParam ? `<input type="hidden" name="${linkParam}" data-instatic-member-link-param="${linkParam}">` : ''
  const success = props.successBehavior === 'redirect' && props.redirectUrl
    ? `<input type="hidden" name="_success" value="${safeUrl(props.redirectUrl)}">`
    : ''
  return token + success
}

export const LabelModule: ModuleDefinition<LabelProps> = {
  id: 'base.label',
  name: 'Label',
  description: 'A label for a form control.',
  category: 'Forms',
  version: '1.0.0',
  icon: TextStartTIcon,
  trusted: true,
  canHaveChildren: false,
  schema: {
    text: { type: 'text', label: 'Text' },
    targetMode: { type: 'select', label: 'Target', options: [
      { label: 'Auto', value: 'auto' },
      { label: 'Explicit', value: 'explicit' },
    ] },
    targetId: { type: 'text', label: 'Target ID', condition: { field: 'targetMode', eq: 'explicit' } },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: LabelPropsSchema,
  defaults: Value.Create(LabelPropsSchema),
  component: LabelEditor,
  htmlTag: 'label',
  render: (props) => {
    if (props.targetMode === 'explicit' && props.targetId) {
      return { html: `<label for="${props.targetId}"${htmlAttributesAttr(props.htmlAttributes)}>${props.text}</label>` }
    }
    return { html: `<label data-instatic-label-target="auto"${htmlAttributesAttr(props.htmlAttributes)}>${props.text}</label>` }
  },
}

export const InputModule: ModuleDefinition<InputProps> = {
  id: 'base.input',
  name: 'Input',
  description: 'A single-line form input.',
  category: 'Forms',
  version: '1.0.0',
  icon: TextStartTIcon,
  trusted: true,
  canHaveChildren: false,
  schema: inputLikeSchema('Input type'),
  propsSchema: InputPropsSchema,
  defaults: Value.Create(InputPropsSchema),
  component: InputEditor,
  htmlTag: 'input',
  render: (props) => ({ html: `<input${attrs([
    ['data-instatic-form-control', 'input'],
    ['data-instatic-field-id', props.fieldId],
    ['type', props.inputType],
    ['name', props.name || props.fieldId],
    ['id', props.id],
    ['placeholder', props.placeholder],
    ['value', props.inputType === 'file' ? '' : props.value],
    ['autocomplete', props.autocomplete],
    ['min', props.min],
    ['max', props.max],
    ['minlength', positiveNumber(props.minLength)],
    ['maxlength', positiveNumber(props.maxLength)],
    ['pattern', props.pattern],
  ])}${booleanAttrs(props, ['required', 'disabled', 'readOnly', ...(props.inputType === 'file' && props.multiple ? ['multiple'] : [])])}${htmlAttributesAttr(props.htmlAttributes)}>` }),
}

export const TextareaModule: ModuleDefinition<TextareaProps> = {
  id: 'base.textarea',
  name: 'Textarea',
  description: 'A multi-line form input.',
  category: 'Forms',
  version: '1.0.0',
  icon: TextStartTIcon,
  trusted: true,
  canHaveChildren: false,
  schema: {
    fieldId: { type: 'text', label: 'Field ID' },
    name: { type: 'text', label: 'Name' },
    id: { type: 'text', label: 'ID' },
    placeholder: { type: 'text', label: 'Placeholder' },
    value: { type: 'textarea', label: 'Default value' },
    required: { type: 'toggle', label: 'Required' },
    disabled: { type: 'toggle', label: 'Disabled' },
    readOnly: { type: 'toggle', label: 'Read-only' },
    rows: { type: 'number', label: 'Rows' },
    minLength: { type: 'number', label: 'Minimum length' },
    maxLength: { type: 'number', label: 'Maximum length' },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: TextareaPropsSchema,
  defaults: Value.Create(TextareaPropsSchema),
  component: TextareaEditor,
  htmlTag: 'textarea',
  render: (props) => ({ html: `<textarea${attrs([
    ['data-instatic-form-control', 'textarea'],
    ['data-instatic-field-id', props.fieldId],
    ['name', props.name || props.fieldId],
    ['id', props.id],
    ['placeholder', props.placeholder],
    ['rows', props.rows],
    ['minlength', positiveNumber(props.minLength)],
    ['maxlength', positiveNumber(props.maxLength)],
  ])}${booleanAttrs(props, ['required', 'disabled', 'readOnly'])}${htmlAttributesAttr(props.htmlAttributes)}>${props.value}</textarea>` }),
}

export const SelectModule: ModuleDefinition<SelectProps> = {
  id: 'base.select',
  name: 'Select',
  description: 'A select menu.',
  category: 'Forms',
  version: '1.0.0',
  icon: CheckboxSolidIcon,
  trusted: true,
  canHaveChildren: true,
  schema: {
    fieldId: { type: 'text', label: 'Field ID' },
    name: { type: 'text', label: 'Name' },
    id: { type: 'text', label: 'ID' },
    required: { type: 'toggle', label: 'Required' },
    disabled: { type: 'toggle', label: 'Disabled' },
    multiple: { type: 'toggle', label: 'Multiple' },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: SelectPropsSchema,
  defaults: Value.Create(SelectPropsSchema),
  component: SelectEditor,
  htmlTag: 'select',
  render: (props, renderedChildren) => ({
    html: `<select${attrs([
      ['data-instatic-form-control', 'select'],
      ['data-instatic-field-id', props.fieldId],
      ['name', props.name || props.fieldId],
      ['id', props.id],
    ])}${booleanAttrs(props, ['required', 'disabled', 'multiple'])}${htmlAttributesAttr(props.htmlAttributes)}>${renderedChildren.join('')}</select>`,
  }),
}

export const OptionModule: ModuleDefinition<OptionProps> = {
  id: 'base.option',
  name: 'Option',
  description: 'An option inside a select.',
  category: 'Forms',
  version: '1.0.0',
  icon: CheckboxSolidIcon,
  trusted: true,
  canHaveChildren: false,
  schema: {
    value: { type: 'text', label: 'Value' },
    label: { type: 'text', label: 'Label' },
    selected: { type: 'toggle', label: 'Selected' },
    disabled: { type: 'toggle', label: 'Disabled' },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: OptionPropsSchema,
  defaults: Value.Create(OptionPropsSchema),
  component: OptionEditor,
  htmlTag: 'option',
  // `value` is emitted even when empty: an option with no value attribute
  // submits its own text instead, so dropping `value=""` turns the neutral
  // "any" choice into a filter value named after its label.
  render: (props) => ({ html: `<option value="${String(props.value ?? '')}"${booleanAttrs(props, ['selected', 'disabled'])}${htmlAttributesAttr(props.htmlAttributes)}>${props.label}</option>` }),
}

export const OptionGroupModule: ModuleDefinition<OptionGroupProps> = {
  id: 'base.option-group',
  name: 'Option group',
  description: 'A group of select options.',
  category: 'Forms',
  version: '1.0.0',
  icon: CheckboxSolidIcon,
  trusted: true,
  canHaveChildren: true,
  schema: {
    label: { type: 'text', label: 'Label' },
    disabled: { type: 'toggle', label: 'Disabled' },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: OptionGroupPropsSchema,
  defaults: Value.Create(OptionGroupPropsSchema),
  component: OptionGroupEditor,
  htmlTag: 'optgroup',
  render: (props, renderedChildren) => ({
    html: `<optgroup${attrs([['label', props.label]])}${booleanAttrs(props, ['disabled'])}${htmlAttributesAttr(props.htmlAttributes)}>${renderedChildren.join('')}</optgroup>`,
  }),
}

export const CheckboxModule: ModuleDefinition<ChoiceProps> = choiceModule({
  id: 'base.checkbox',
  name: 'Checkbox',
  inputType: 'checkbox',
  component: CheckboxEditor,
})

export const RadioModule: ModuleDefinition<ChoiceProps> = choiceModule({
  id: 'base.radio',
  name: 'Radio',
  inputType: 'radio',
  component: RadioEditor,
})

export const SubmitModule: ModuleDefinition<SubmitProps> = {
  id: 'base.submit',
  name: 'Submit',
  description: 'A submit button.',
  category: 'Forms',
  version: '1.0.0',
  icon: SendSolidIcon,
  trusted: true,
  // Children carry imported icon-only submit content (an inline `<svg>`,
  // an icon-font `<i>`, an `<img>`) as real nodes; `label` is the childless
  // fallback. Same children-vs-text contract as base.link.
  canHaveChildren: true,
  schema: {
    label: { type: 'text', label: 'Label', placeholder: 'Displayed when no children' },
    disabled: { type: 'toggle', label: 'Disabled' },
    formId: { type: 'text', label: 'Form ID override', normalize: 'identifier' },
    name: { type: 'text', label: 'Name', placeholder: 'Sent only when this button is pressed', normalize: 'identifier' },
    value: { type: 'text', label: 'Value', condition: { field: 'name', notEq: '' } },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: SubmitPropsSchema,
  defaults: Value.Create(SubmitPropsSchema),
  component: SubmitEditor,
  htmlTag: 'button',
  render: (props, renderedChildren) => {
    const content = submitUsesChildren(renderedChildren.length)
      ? renderedChildren.join('')
      : props.label
    const name = normalizeIdentifierValue(props.name)
    return {
      html: `<button type="submit"${attrs([['form', normalizeIdentifierValue(props.formId)], ['name', name], ['value', name ? props.value : '']])}${booleanAttrs(props, ['disabled'])}${htmlAttributesAttr(props.htmlAttributes)}>${content}</button>`,
    }
  },
}

export const FormMessageModule: ModuleDefinition<FormMessageProps> = {
  id: 'base.form-message',
  name: 'Form message',
  description: 'A status, success, or error message for a form.',
  category: 'Forms',
  version: '1.0.0',
  icon: WarningDiamondSolidIcon,
  trusted: true,
  canHaveChildren: false,
  schema: {
    formId: { type: 'text', label: 'Form ID', normalize: 'identifier' },
    kind: { type: 'select', label: 'Kind', options: [
      { label: 'Status', value: 'status' },
      { label: 'Success', value: 'success' },
      { label: 'Error', value: 'error' },
    ] },
    fieldName: {
      type: 'text',
      label: 'Only for field',
      description: 'The name of one field. Leave empty to show every error.',
      condition: { field: 'kind', eq: 'error' },
    },
    text: { type: 'text', label: 'Text' },
    htmlAttributes: htmlAttributesControl(),
  },
  propsSchema: FormMessagePropsSchema,
  defaults: Value.Create(FormMessagePropsSchema),
  component: FormMessageEditor,
  htmlTag: 'div',
  render: (props) => ({
    html: `<div data-instatic-form-message="${props.kind}" data-instatic-form-id="${normalizeIdentifierValue(props.formId)}"${props.kind === 'error' && props.fieldName ? ` data-instatic-form-field="${props.fieldName}"` : ''} role="${props.kind === 'error' ? 'alert' : 'status'}"${props.kind === 'status' ? '' : ' hidden'}${htmlAttributesAttr(props.htmlAttributes)}>${props.text}</div>`,
  }),
}

function inputLikeSchema(typeLabel: string): ModuleDefinition<InputProps>['schema'] {
  return {
    inputType: { type: 'select', label: typeLabel, options: [
      'text',
      'email',
      'password',
      'search',
      'tel',
      'url',
      'number',
      'date',
      'time',
      'datetime-local',
      'file',
      'hidden',
    ].map((value) => ({ label: value, value })) },
    fieldId: { type: 'text', label: 'Field ID' },
    name: { type: 'text', label: 'Name' },
    id: { type: 'text', label: 'ID' },
    placeholder: { type: 'text', label: 'Placeholder' },
    value: { type: 'text', label: 'Default value' },
    multiple: { type: 'toggle', label: 'Multiple files', condition: { field: 'inputType', eq: 'file' } },
    required: { type: 'toggle', label: 'Required' },
    disabled: { type: 'toggle', label: 'Disabled' },
    readOnly: { type: 'toggle', label: 'Read-only' },
    autocomplete: { type: 'text', label: 'Autocomplete' },
    min: { type: 'text', label: 'Min' },
    max: { type: 'text', label: 'Max' },
    minLength: { type: 'number', label: 'Minimum length' },
    maxLength: { type: 'number', label: 'Maximum length' },
    pattern: { type: 'text', label: 'Pattern' },
    htmlAttributes: htmlAttributesControl(),
  }
}

function choiceModule(args: {
  id: 'base.checkbox' | 'base.radio'
  name: string
  inputType: 'checkbox' | 'radio'
  component: ModuleDefinition<ChoiceProps>['component']
}): ModuleDefinition<ChoiceProps> {
  return {
    id: args.id,
    name: args.name,
    description: `A ${args.inputType} form control.`,
    category: 'Forms',
    version: '1.0.0',
    icon: CheckboxSolidIcon,
    trusted: true,
    canHaveChildren: false,
    schema: {
      fieldId: { type: 'text', label: 'Field ID' },
      name: { type: 'text', label: 'Name' },
      id: { type: 'text', label: 'ID' },
      value: { type: 'text', label: 'Value' },
      checked: { type: 'toggle', label: 'Checked' },
      required: { type: 'toggle', label: 'Required' },
      disabled: { type: 'toggle', label: 'Disabled' },
      htmlAttributes: htmlAttributesControl(),
    },
    propsSchema: ChoicePropsSchema,
    defaults: Value.Create(ChoicePropsSchema),
    component: args.component,
    htmlTag: 'input',
    render: (props) => ({
      html: `<input type="${args.inputType}"${attrs([
        ['data-instatic-form-control', args.inputType],
        ['data-instatic-field-id', props.fieldId],
        ['name', props.name || props.fieldId],
        ['id', props.id],
        ['value', props.value],
      ])}${booleanAttrs(props, ['checked', 'required', 'disabled'])}${htmlAttributesAttr(props.htmlAttributes)}>`,
    }),
  }
}

function attrs(values: Array<[string, string | number | null | undefined]>): string {
  return values
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => ` ${name}="${String(value)}"`)
    .join('')
}

function booleanAttrs(
  props: Record<string, unknown>,
  names: string[],
): string {
  return names
    .filter((name) => Boolean(props[name]))
    .map((name) => name === 'readOnly' ? ' readonly' : ` ${name}`)
    .join('')
}

function positiveNumber(value: number): number | undefined {
  return value > 0 ? value : undefined
}

registry.registerOrReplace(FormModule)
registry.registerOrReplace(LabelModule)
registry.registerOrReplace(InputModule)
registry.registerOrReplace(TextareaModule)
registry.registerOrReplace(SelectModule)
registry.registerOrReplace(OptionModule)
registry.registerOrReplace(OptionGroupModule)
registry.registerOrReplace(CheckboxModule)
registry.registerOrReplace(RadioModule)
registry.registerOrReplace(SubmitModule)
registry.registerOrReplace(FormMessageModule)
