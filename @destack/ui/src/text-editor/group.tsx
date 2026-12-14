import { createContext, type JSX, onCleanup, useContext } from "@destack/view";
import type { TextEditorState } from "./state.ts";

/** Editors in document order, such as a title and a body. */
export class TextEditorGroupState {
    /** The editors, unordered. */
    readonly #editors: Set<TextEditorState>;

    /** Start with no editors. */
    constructor() {
        this.#editors = new Set();
    }

    /** Add an editor until its owner unmounts. */
    add(editor: TextEditorState): void {
        this.#editors.add(editor);
        onCleanup(() => this.#editors.delete(editor));
    }

    /** Find the editor before or after another, undefined at the ends. */
    next(editor: TextEditorState, by: 1 | -1): TextEditorState | undefined {
        // order the editors by document position
        const drawn = [...this.#editors].flatMap((each) => {
            const element = each.content();

            return element === undefined ? [] : [{ editor: each, element }];
        });
        const ordered = drawn.toSorted((left, right) =>
            left.element.compareDocumentPosition(right.element) & Node.DOCUMENT_POSITION_FOLLOWING
                ? -1
                : 1,
        );
        const index = ordered.findIndex((each) => each.editor === editor);

        return ordered[index + by]?.editor;
    }
}

/** The surrounding group, null outside one. */
export const TextEditorGroupContext = createContext<TextEditorGroupState | null>(null);

/** Read the surrounding group, null outside one. */
export function useTextEditorGroup(): TextEditorGroupState | null {
    return useContext(TextEditorGroupContext);
}

/** Group editors that the arrow keys move between, such as a title and a body. */
export function TextEditorGroup(properties: {
    /** The editors and the content between them. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <TextEditorGroupContext value={new TextEditorGroupState()}>
            {properties.children}
        </TextEditorGroupContext>
    );
}
