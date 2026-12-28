import type { InlineLeadsheet } from "@musicociel/format";

export const NEW_ENTRY = "new";
export const INLINE_EDITING = Symbol("inline-editing");

export interface InlineEditing {
  readonly ready: boolean;
  readonly canEdit: boolean;
  entry(
    id: string,
  ): { title?: string; leadsheet?: InlineLeadsheet } | undefined;
  save(
    id: string,
    values: { title: string | undefined; leadsheet: InlineLeadsheet },
  ): void;
}
