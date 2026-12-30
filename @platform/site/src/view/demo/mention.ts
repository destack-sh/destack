import type { TextNode } from "@destack/object";
import { schema } from "@destack/schema";
import type { SpaceObject } from "./object";

/** The package the demo's objects belong to, this site's. */
const PACKAGE = schema.identifier("package").parse("package-01a0c80b-614d-75a7-9f81-60925638feaa");

/** The scope the demo's objects belong to. */
const SCOPE = "florian";

/** The scheme of a mention's address in Markdown. */
const SCHEME = "destack:";

/** The value of a mention node: the subject it stands for. */
const MentionValue = schema.object({
    /** The package. */
    packageId: schema.string(),
    /** The type. */
    type: schema.string(),
    /** The scope. */
    scope: schema.string(),
    /** The identifier of the object. */
    id: schema.string(),
});

/** A mention of one of the demo's objects in a page's text. */
export const ObjectMention = {
    /** Refer to an object. */
    reference(type: SpaceObject["type"], id: string) {
        return { packageId: PACKAGE, type, scope: SCOPE, id };
    },

    /** Make the node of a mention. */
    node(object: SpaceObject): TextNode {
        return { type: "mention", value: ObjectMention.reference(object.type, object.id) };
    },

    /** Read the identifier of the object a mention's value stands for. */
    id(value: unknown): string {
        return MentionValue.parse(value).id;
    },

    /** Write a mention as Markdown. */
    markdown(type: SpaceObject["type"], id: string): string {
        const key = JSON.stringify([PACKAGE, type, SCOPE, id, null]);

        return `[@${id}](${SCHEME}${encodeURIComponent(key)})`;
    },
};
