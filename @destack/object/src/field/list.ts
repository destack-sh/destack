import { schema } from "@destack/schema";

/** The longest text of a list, as long as a short phrase or an address. */
const TEXT_LENGTH = 300;

/** The most texts a list holds, as thesauri list a handful of variants per concept. */
const LIST_LENGTH = 64;

/** A list of short texts, such as a term's aliases. */
export const TextList = schema
    .array(schema.string().min(1).max(TEXT_LENGTH))
    .max(LIST_LENGTH)
    .meta({ id: "object.text-list", title: "Text list" });

/** A list of short texts. */
export type TextList = schema.Infer<typeof TextList>;
