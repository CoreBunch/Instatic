import { Type, type Static } from '@core/utils/typeboxHelpers'
import { HtmlAttributesPropSchemaOptions } from '@modules/base/shared/htmlAttributes'

export const ListPropsSchema = Type.Object({
  items: Type.String({ default: '' }),
  listType: Type.Union([Type.Literal('unordered'), Type.Literal('ordered')], {
    default: 'unordered',
  }),
  htmlAttributes: Type.Record(Type.String(), Type.String(), HtmlAttributesPropSchemaOptions),
})

export type ListStoredProps = Static<typeof ListPropsSchema>
