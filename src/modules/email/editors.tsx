/**
 * How the email modules show on the builder's canvas. Component-only file, so
 * React Fast Refresh can patch it. Links are inert here: the canvas selects,
 * it does not follow.
 */
import React, { Children, type CSSProperties } from 'react'
import type { ModuleComponentProps } from '@core/module-engine'
import { columnShares, MAIL_BODY_CONFIG, parseMailLinks } from '@core/mail'
import { renderMarkdownToHtml } from '@core/markdown/renderMarkdown'
import { sanitizeRichtext } from '@core/sanitize'
import { inlineEditableElementProps, rawTextToBreakHtml } from '@modules/base/shared/inlineText'
import { CanvasModulePlaceholder } from '@ui/components/CanvasModulePlaceholder'
import { ImageSolidIcon } from 'pixel-art-icons/icons/image-solid'
import { useShownMailText } from './shared'
import type { ButtonProps, ColumnsProps, HeadingProps, ImageProps, LinksProps, SectionProps, TextProps } from './shared'

/** The canvas stylesheet hides these in the phone frame, as the sent email does on a phone. */
const onPhone = (props: { hideOnPhone?: boolean }) => ({ 'data-mail-hide-on-phone': props.hideOnPhone === true ? 'true' : undefined })

const hasChildren = (children: React.ReactNode) => Children.toArray(children).length > 0

export function SectionEditor({ props, nodeWrapperProps, mcClassName, children }: ModuleComponentProps<SectionProps>) {
  return (
    <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName}>
      {hasChildren(children) ? children : <p data-mail-empty="">Empty section. Add something to it.</p>}
    </div>
  )
}

export function ColumnsEditor({ props, nodeWrapperProps, mcClassName, children }: ModuleComponentProps<ColumnsProps>) {
  const shares = columnShares(props.layout, Children.toArray(children).length)
  const style = {
    ...nodeWrapperProps?.style,
    '--mail-gap': `${props.gap}px`,
    ...Object.fromEntries(shares.map((share, index) => [`--mail-share-${index + 1}`, String(share)])),
  } as CSSProperties
  return (
    <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} data-mail-stack={String(props.stack)} data-mail-valign={props.align} style={style}>
      {children}
    </div>
  )
}

export function ColumnEditor({ props, nodeWrapperProps, mcClassName, children }: ModuleComponentProps<SectionProps>) {
  return (
    <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName}>
      {hasChildren(children) ? children : <p data-mail-empty="">Empty column</p>}
    </div>
  )
}

export function HeadingEditor({ props, nodeWrapperProps, mcClassName, inlineEdit }: ModuleComponentProps<HeadingProps>) {
  const tag = /^h[1-3]$/.test(props.level) ? props.level : 'h2'
  return React.createElement(tag, {
    ...nodeWrapperProps,
    ...onPhone(props),
    className: mcClassName,
    ...(inlineEdit ? inlineEditableElementProps(inlineEdit) : { dangerouslySetInnerHTML: { __html: rawTextToBreakHtml(props.text || 'Heading') } }),
  })
}

export function TextEditor({ props, nodeWrapperProps, mcClassName }: ModuleComponentProps<TextProps>) {
  const shown = useShownMailText(props.text)
  // Cut down to what the sent email may hold: Markdown lets raw HTML through, and this canvas is in the admin's origin.
  const html = sanitizeRichtext(renderMarkdownToHtml(shown || 'Text'), MAIL_BODY_CONFIG)
  return <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} dangerouslySetInnerHTML={{ __html: html }} />
}

export function ButtonEditor({ props, nodeWrapperProps, mcClassName, inlineEdit }: ModuleComponentProps<ButtonProps>) {
  return React.createElement(
    'a',
    {
      ...nodeWrapperProps,
      ...onPhone(props),
      className: mcClassName,
      'data-mail-align': props.align,
      ...(inlineEdit ? inlineEditableElementProps(inlineEdit) : {}),
    },
    inlineEdit ? undefined : props.label || 'Button',
  )
}

export function ImageEditor({ props, nodeWrapperProps, mcClassName }: ModuleComponentProps<ImageProps>) {
  if (!props.src) {
    return (
      <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} data-mail-align={props.align}>
        <CanvasModulePlaceholder icon={<ImageSolidIcon size={20} aria-hidden="true" />} label="Choose an image" />
      </div>
    )
  }
  return <img {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} data-mail-align={props.align} src={props.src} alt={props.alt} />
}

export function DividerEditor({ props, nodeWrapperProps, mcClassName }: ModuleComponentProps<SectionProps>) {
  return <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} role="separator" />
}

export function SpacerEditor({ props, nodeWrapperProps, mcClassName }: ModuleComponentProps<SectionProps>) {
  return <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName} />
}

export function LinksEditor({ props, nodeWrapperProps, mcClassName }: ModuleComponentProps<LinksProps>) {
  const items = parseMailLinks(props.items)
  return (
    <div {...nodeWrapperProps} {...onPhone(props)} className={mcClassName}>
      {items.length === 0
        ? 'Add links'
        : items.map((item, index) => (
            <React.Fragment key={index}>
              {index > 0 && (props.separator === 'dot' ? '\u00a0\u00a0·\u00a0 ' : '\u00a0\u00a0\u00a0 ')}
              <a>{item.label}</a>
            </React.Fragment>
          ))}
    </div>
  )
}
