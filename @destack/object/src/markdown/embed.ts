import { Subject, type ObjectReference } from "@destack/sync";
import { type TextNode, TextValue } from "../sequence/index.ts";
import { Mention } from "./mention.ts";

/** An embed block and its Markdown form: an image of its object's address. */
export const Embed = {
    /** Write an embed as a Markdown image of its object's address. */
    markdown(object: ObjectReference, label: string): string {
        const escaped = label.replace(/[\\[\]]/gu, (character) => `\\${character}`);

        return `![${escaped}](${Mention.address(object)})`;
    },

    /** Read the object a node embeds, none for another node. */
    of(node: TextNode): ObjectReference | undefined {
        return node.type === "embed" ? TextValue.embed.parse(node.value).object : undefined;
    },

    /** Read the object an image's address embeds, none for other addresses. */
    object(source: string): ObjectReference | undefined {
        // read an address of a whole object, not of a relation's members
        const subject = Mention.subject(source);

        return subject === undefined || subject.relation !== undefined
            ? undefined
            : Subject.object(subject);
    },
};
