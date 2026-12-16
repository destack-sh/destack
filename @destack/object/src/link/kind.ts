import { type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";

/** How one object relates to another it links to. */
export const LinkKind = schema.enum(["related", "blocks", "duplicates", "broader", "replaces"]);
/** How one object relates to another it links to. */
export type LinkKind = schema.Infer<typeof LinkKind>;

/** The kinds of link, each titled from the object that links and from the object it links to. */
export const linkKinds = {
    related: { title: t.context("option")`Related to`, inverse: t.context("option")`Related to` },
    blocks: { title: t.context("option")`Blocks`, inverse: t.context("option")`Blocked by` },
    duplicates: {
        title: t.context("option")`Duplicates`,
        inverse: t.context("option")`Duplicated by`,
    },
    broader: { title: t.context("option")`Part of`, inverse: t.context("option")`Has part` },
    replaces: { title: t.context("option")`Replaces`, inverse: t.context("option")`Replaced by` },
} as const satisfies Record<LinkKind, { readonly title: Message; readonly inverse: Message }>;
