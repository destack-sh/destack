import { Subject } from "@destack/sync";
import type { TextNode } from "../sequence/index.ts";

/** The scheme of a mention's address, which a Markdown link to a subject carries. */
const MENTION_SCHEME = "destack:";

/** A typed mention: an at sign and a key, handle or identifier, such as @TASK-1. */
export const MENTION_WORD = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;

/** How Markdown is written: mentions as links, as words people type, or all as text to read. */
export type MentionForm = "link" | "word" | "text";

/** A mention node of rich text, and its Markdown form: a link from its label to its subject. */
export const Mention = {
    /** Make the node of a mention of a subject. */
    node(subject: Subject): TextNode {
        return { type: "mention", value: subject };
    },

    /** Write a mention as Markdown: its label after an at sign, linked to its subject's address. */
    markdown(subject: Subject, label: string): string {
        return Mention.link(subject, `@${label}`);
    },

    /** Write a link to a subject as Markdown, its label without an at sign. */
    link(subject: Subject, label: string): string {
        const escaped = label.replace(/[\\[\]]/gu, (character) => `\\${character}`);

        return `[${escaped}](${Mention.address(subject)})`;
    },

    /** Write the address of a subject. */
    address(subject: Subject): string {
        return `${MENTION_SCHEME}${encodeURIComponent(Subject.key(subject))}`;
    },

    /** Read the subject of an address, none for an address of anything else. */
    subject(href: string): Subject | undefined {
        if (!href.startsWith(MENTION_SCHEME)) {
            return undefined;
        }

        // read the key, none for one that is no subject's
        try {
            return Subject.read(decodeURIComponent(href.slice(MENTION_SCHEME.length)));
        } catch {
            return undefined;
        }
    },

    /** Read the subject a node mentions, none for another node. */
    of(node: TextNode): Subject | undefined {
        return node.type === "mention" ? Subject.parse(node.value) : undefined;
    },
};
