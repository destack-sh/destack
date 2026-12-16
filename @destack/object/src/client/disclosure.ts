import { type JsonObject, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import { type Message, t } from "@destack/locale";
import { LinkKind, linkKinds } from "../link/kind.ts";

/** The most backlinks one answer gives, a page of chips: about 200 rows of under 1 KB each. */
export const BACKLINK_LIMIT = 200;

/** What disclosing shows: the object whole where the caller reads it, else its presentation. */
export interface Disclosure {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
    /**
     * The record as the caller may see it, or its presentation alone.
     *
     * A whole record holds its columns without text chunks or rollups, unlike what `get` returns.
     */
    readonly row: JsonObject;
    /** Whether the caller reads the object or only describes it. */
    readonly access: "read" | "describe";
}

/** One disclosure as sent over the store wire protocol. */
export const EncodedDisclosure = schema.object({
    /** The object's reference. */
    reference: ObjectReference,
    /** The object's row, or its presentation's fields. */
    row: schema.jsonObject(),
    /** Whether the caller reads the object or only describes it. */
    access: schema.enum(["read", "describe"]),
});
/** One disclosure as sent over the store wire protocol. */
export type EncodedDisclosure = schema.Infer<typeof EncodedDisclosure>;

/** How a source refers to its target: a link of a kind, or a mention in a text field. */
const BacklinkViaSchema = schema.discriminatedUnion("kind", [
    schema.object({
        /** A link from the source. */
        kind: schema.literal("link"),
        /** The link's kind, such as blocks. */
        link: LinkKind,
    }),
    schema.object({
        /** A mention in the source's text. */
        kind: schema.literal("mention"),
        /** The source's text field with the mention. */
        field: schema.string(),
    }),
]);
/** How a source refers to its target: a link of a kind, or a mention in a text field. */
export type BacklinkVia = schema.Infer<typeof BacklinkViaSchema>;

/** How a source refers to its target, and how it reads from the target. */
export const BacklinkVia = Object.assign(BacklinkViaSchema, {
    /** Title a way of referring from the target's side, such as "Blocked by" or "Mentioned in". */
    title(via: BacklinkVia): Message {
        return via.kind === "link"
            ? linkKinds[via.link].inverse
            : t.context("option")`Mentioned in`;
    },
});

/** An object that refers to another, through a link or a mention in its text. */
export interface Backlink {
    /** The object that refers, as the caller may see it. */
    readonly source: Disclosure;
    /** How the source refers. */
    readonly via: BacklinkVia;
}

/** The backlinks of an object, most recently updated sources first. */
export interface Backlinks {
    /** The first backlinks, at most `BACKLINK_LIMIT`. */
    readonly backlinks: readonly Backlink[];
    /** How many backlinks the caller may see among the edges read. */
    readonly total: number;
    /** Whether every edge was read, false where one kind passed the scan bound. */
    readonly isComplete: boolean;
}

/** One backlink as sent over the store wire protocol. */
export const EncodedBacklink = schema.object({
    /** The source, disclosed. */
    source: EncodedDisclosure,
    /** How the source refers. */
    via: BacklinkVia,
});
/** One backlink as sent over the store wire protocol. */
export type EncodedBacklink = schema.Infer<typeof EncodedBacklink>;

/** The backlinks of an object as sent over the store wire protocol. */
export const EncodedBacklinks = schema.object({
    /** The first backlinks. */
    backlinks: schema.array(EncodedBacklink),
    /** How many backlinks the caller may see among the edges read. */
    total: schema.number().int().nonnegative(),
    /** Whether every edge was read. */
    isComplete: schema.boolean(),
});
/** The backlinks of an object as sent over the store wire protocol. */
export type EncodedBacklinks = schema.Infer<typeof EncodedBacklinks>;
