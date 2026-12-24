/**
 * The modules of the email builder. Importing this registers them; only the
 * builder does. `surfaces: ['email']` keeps them out of every page's module
 * picker afterwards.
 */
import { registry } from '@core/module-engine'
import { MAIL_COLUMNS_DEFAULTS } from '@core/mail'
import { ArrowsVerticalIcon } from 'pixel-art-icons/icons/arrows-vertical'
import { TextColumsIcon } from 'pixel-art-icons/icons/text-colums'
import { ContainerSolidIcon } from 'pixel-art-icons/icons/container-solid'
import { CursorClickSolidIcon } from 'pixel-art-icons/icons/cursor-click-solid'
import { HeadingIcon } from 'pixel-art-icons/icons/heading'
import { ImageSolidIcon } from 'pixel-art-icons/icons/image-solid'
import { LayoutSolidIcon } from 'pixel-art-icons/icons/layout-solid'
import { LinkIcon } from 'pixel-art-icons/icons/link'
import { MinusIcon } from 'pixel-art-icons/icons/minus'
import { TextStartTIcon } from 'pixel-art-icons/icons/text-start-t'
import {
  ButtonEditor, ColumnEditor, ColumnsEditor, DividerEditor, HeadingEditor, ImageEditor, LinksEditor, SectionEditor, SpacerEditor, TextEditor,
} from './editors'
import {
  ALIGN_OPTIONS, mailModule,
  type ButtonProps, type ColumnsProps, type HeadingProps, type ImageProps, type LinksProps, type SectionProps, type TextProps,
} from './shared'

registry.registerOrReplace(mailModule<SectionProps>({
  id: 'email.section', name: 'Section', description: 'A band of the email. Everything else goes inside one.', category: 'Layout',
  icon: LayoutSolidIcon, canHaveChildren: true, schema: {}, defaults: {}, component: SectionEditor, htmlTag: 'section',
}))

registry.registerOrReplace(mailModule<ColumnsProps>({
  id: 'email.columns', name: 'Columns', description: 'Columns side by side that stack on phones.', category: 'Layout',
  icon: TextColumsIcon, canHaveChildren: true,
  schema: {
    layout: {
      type: 'select', label: 'Columns',
      options: [
        { label: '1', value: '1' }, { label: '2 equal', value: '1-1' }, { label: '2, wide right', value: '1-2' }, { label: '2, wide left', value: '2-1' },
        { label: '3 equal', value: '1-1-1' }, { label: '4 equal', value: '1-1-1-1' },
        { label: '5 equal', value: '1-1-1-1-1' }, { label: '6 equal', value: '1-1-1-1-1-1' },
      ],
    },
    gap: { type: 'number', label: 'Gap', min: 0, max: 80, unit: 'px' },
    align: {
      type: 'select', label: 'Align',
      options: [{ label: 'Top', value: 'top' }, { label: 'Middle', value: 'middle' }, { label: 'Bottom', value: 'bottom' }],
    },
    stack: { type: 'toggle', label: 'Stack on phones' },
  },
  defaults: MAIL_COLUMNS_DEFAULTS, component: ColumnsEditor, htmlTag: 'columns',
}))

registry.registerOrReplace(mailModule<SectionProps>({
  id: 'email.column', name: 'Column', description: 'One column.', category: 'Layout',
  icon: ContainerSolidIcon, canHaveChildren: true, insertable: false, schema: {}, defaults: {}, component: ColumnEditor, htmlTag: 'column',
}))

registry.registerOrReplace(mailModule<HeadingProps>({
  id: 'email.heading', name: 'Heading', description: 'A title.', category: 'Typography',
  icon: HeadingIcon, inlineTextEdit: { prop: 'text' },
  schema: {
    text: { type: 'text', label: 'Text' },
    level: {
      type: 'select', label: 'Level',
      options: [{ label: 'Heading 1', value: 'h1' }, { label: 'Heading 2', value: 'h2' }, { label: 'Heading 3', value: 'h3' }],
    },
  },
  defaults: { text: 'Heading', level: 'h2' }, component: HeadingEditor, htmlTag: (props) => props.level,
}))

registry.registerOrReplace(mailModule<TextProps>({
  id: 'email.text', name: 'Text', description: 'Paragraphs, lists and links.', category: 'Typography',
  icon: TextStartTIcon,
  schema: { text: { type: 'markdown', label: 'Text', layout: 'stacked' } },
  defaults: { text: 'Write something.' }, component: TextEditor, htmlTag: 'text',
}))

registry.registerOrReplace(mailModule<ButtonProps>({
  id: 'email.button', name: 'Button', description: 'A link that looks like a button.', category: 'Interactive',
  icon: CursorClickSolidIcon, inlineTextEdit: { prop: 'label' },
  schema: {
    label: { type: 'text', label: 'Label' },
    href: { type: 'url', label: 'Link' },
    align: { type: 'select', label: 'Align', options: [...ALIGN_OPTIONS, { label: 'Full width', value: 'full' }] },
  },
  defaults: { label: 'Read more', href: '{site.url}', align: 'left' }, component: ButtonEditor, htmlTag: 'a',
}))

registry.registerOrReplace(mailModule<ImageProps>({
  id: 'email.image', name: 'Image', description: 'A picture from your media library.', category: 'Media',
  icon: ImageSolidIcon,
  schema: {
    src: { type: 'image', label: 'Image' },
    alt: { type: 'text', label: 'Description', placeholder: 'What the picture shows', condition: { field: 'decorative', eq: false } },
    decorative: { type: 'toggle', label: 'Only decoration' },
    href: { type: 'url', label: 'Link' },
    align: { type: 'select', label: 'Align', options: ALIGN_OPTIONS },
  },
  defaults: { src: '', alt: '', href: '', align: 'center', decorative: false }, component: ImageEditor, htmlTag: 'img',
}))

registry.registerOrReplace(mailModule<SectionProps>({
  id: 'email.divider', name: 'Divider', description: 'A thin line.', category: 'Layout',
  icon: MinusIcon, schema: {}, defaults: {}, component: DividerEditor, htmlTag: 'hr',
}))

registry.registerOrReplace(mailModule<SectionProps>({
  id: 'email.spacer', name: 'Spacer', description: 'Empty height.', category: 'Layout',
  icon: ArrowsVerticalIcon, schema: {}, defaults: {}, component: SpacerEditor, htmlTag: 'spacer',
}))

registry.registerOrReplace(mailModule<LinksProps>({
  id: 'email.links', name: 'Links', description: 'A row of links, for a menu or your social profiles.', category: 'Interactive',
  icon: LinkIcon,
  schema: {
    items: { type: 'textarea', label: 'Links, one per line', rows: 4, placeholder: 'Website | https://example.com' },
    separator: { type: 'select', label: 'Between', options: [{ label: 'Space', value: 'space' }, { label: 'Dot', value: 'dot' }] },
  },
  defaults: { items: 'Website | {site.url}', separator: 'space' }, component: LinksEditor, htmlTag: 'nav',
}))
