import { Type, type Static } from '@core/utils/typeboxHelpers'
import { HtmlAttributesPropSchemaOptions } from '@modules/base/shared/htmlAttributes'

export const OutletPropsSchema = Type.Object({
  tag: Type.String({ default: 'main' }),
  customTag: Type.String({ default: '' }),
  html: Type.String({ default: '' }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

export type OutletStoredProps = Static<typeof OutletPropsSchema>
