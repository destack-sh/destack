import { type Grammar } from "@destack/code";
import { type TextBlock, type TextBlockNode } from "@destack/object";
import { type JsonValue } from "@destack/schema";
import { type Component, createContext, type JSX } from "@destack/view";
import { type TextPictures } from "./picture.tsx";
import { type Reveal } from "./reveal.ts";

/** The read-only editing state. */
export const READING: TextEditing = {
    isEditing: false,
    attributes: () => ({}),
    placeholder: () => undefined,
    isSelected: () => false,
    hasCaret: () => false,
    select: () => {},
    drawn: () => 0,
};

/** The context outside a text: the kit's components, no images and no grammars. */
const PLAIN_TEXT: TextState = {
    components: () => ({}),
    allowsImage: () => false,
    grammars: () => ({}),
    isStreaming: () => false,
    reveal: { isWaiting: () => false, isFading: () => false, add: () => {} },
    onValueChange: () => undefined,
    editing: READING,
    blocks: () => [],
    isOpen: () => false,
    open: () => {},
    pictures: { add: () => () => {}, open: () => {} },
};

/** The context of the text around a block. */
export const TextContext = createContext<TextState>(PLAIN_TEXT);

/** The properties of a block component. */
export interface TextBlockProperties {
    /** The block, whose line renders with TextLine and nested blocks with TextFlow. */
    readonly block: TextBlock;
}

/** The properties of a mark component. */
export interface TextMarkProperties {
    /** The mark's value, such as a link's address. */
    readonly value: JsonValue;
    /** The rendered text. */
    readonly children: JSX.Element;
}

/** The properties of an inline node component. */
export interface TextNodeProperties {
    /** The node's value, such as a mention's subject. */
    readonly value: JsonValue;
}

/** The components of a text's types; the kit's fill the rest. */
export interface TextComponents {
    /** The block components. */
    readonly blocks?: Readonly<Record<string, Component<TextBlockProperties>>>;
    /** The mark components. */
    readonly marks?: Readonly<Record<string, Component<TextMarkProperties>>>;
    /** The inline node components. */
    readonly nodes?: Readonly<Record<string, Component<TextNodeProperties>>>;
}

/** How a text's blocks are edited. */
export interface TextEditing {
    /** Whether the blocks are editable. */
    readonly isEditing: boolean;
    /** Read the attributes of a block's text element, which the editor finds it by. */
    readonly attributes: (block: TextBlock) => Readonly<Record<string, string | undefined>>;
    /** Read an empty block's placeholder, undefined for none. */
    readonly placeholder: (block: TextBlock) => string | undefined;
    /** Report whether a block is selected. */
    readonly isSelected: (block: TextBlock) => boolean;
    /** Report whether the caret is in a block of the focused editor. */
    readonly hasCaret: (block: TextBlock) => boolean;
    /** Put the caret at the end of a block's text and focus the editor. */
    readonly select: (block: TextBlock) => void;
    /** Count the renders of a block after the browser changed its DOM, such as by composing. */
    readonly drawn: (block: TextBlock) => number;
}

/** A text's context: its components, reveal, editing and toggles. */
export interface TextState {
    /** The components. */
    readonly components: () => TextComponents;
    /** Report whether an image address may load. */
    readonly allowsImage: (source: string) => boolean;
    /** The code grammars by language. */
    readonly grammars: () => Readonly<Record<string, Grammar>>;
    /** Report whether the text is still streaming. */
    readonly isStreaming: () => boolean;
    /** The reveal of new text. */
    readonly reveal: Pick<Reveal, "isWaiting" | "isFading" | "add">;
    /** Read the handler for block value changes. */
    readonly onValueChange: () =>
        | ((block: TextBlock, value: TextBlockNode["value"]) => void)
        | undefined;
    /** The editing state. */
    readonly editing: TextEditing;
    /** The top-level blocks, which the table of contents reads. */
    readonly blocks: () => readonly TextBlock[];
    /** Report whether a toggle is open. */
    readonly isOpen: (block: TextBlock) => boolean;
    /** Open or close a toggle. */
    readonly open: (block: TextBlock, isOpen: boolean) => void;
    /** The pictures in the text, which a viewer shows. */
    readonly pictures: Pick<TextPictures, "add" | "open">;
}
