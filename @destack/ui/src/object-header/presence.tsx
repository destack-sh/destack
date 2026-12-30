import { definePlaceKey, Place, TextSelection } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import type { ObjectReference } from "@destack/sync";
import {
    createEffect,
    createMemo,
    type JSX,
    mapArray,
    type Presence,
    useActions,
    useObjectAppearance,
    usePresences,
} from "@destack/view";
import { type TextEditorRange, TextEditorCursors, useTextEditor } from "../text-editor/index.ts";

/** Where a person's caret and selection are in an object's text, which the others on it see. */
export const caret = definePlaceKey({ name: "caret", schema: TextSelection, isShared: true });

/** The properties of the people in an object's text. */
export interface ObjectTextPresenceProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The text field. */
    readonly field: string;
}

/** Show the person's caret in an object's text to the others on it, and theirs to the person. */
export function ObjectTextPresence(properties: ObjectTextPresenceProperties): JSX.Element {
    // give the caret to the places in the text
    const editor = useTextEditor();
    const actions = useActions();
    createEffect(editor.content, (element) => {
        if (element !== undefined) {
            return actions.place(
                () =>
                    new Place().with(caret, () => ({ field: properties.field, ...editor.edges() })),
                element,
            );
        }

        return undefined;
    });

    return (
        <AsyncBoundary fallback={null}>
            <ObjectTextCarets {...properties} />
        </AsyncBoundary>
    );
}

/** Draw the others' carets in the text once their presences load. */
function ObjectTextCarets(properties: ObjectTextPresenceProperties): JSX.Element {
    // read each presence in view beside its person's appearance
    const presences = usePresences(() => properties.reference);
    const named = mapArray(
        () => presences().filter(({ status }) => status !== "idle"),
        (presence) => ({
            presence,
            appearance: useObjectAppearance(() => presence().principal),
        }),
        { keyed: (presence: Presence) => presence.id },
    );

    // draw each caret in its person's color
    const ranges = createMemo(() =>
        named().flatMap(({ presence, appearance }): TextEditorRange[] => {
            // take the person's selection in this field
            const { id, place } = presence();
            const selection = caret.read([place]);
            const { title, color } = appearance() ?? {};
            const isHere = selection?.field === properties.field && selection.kind === "text";

            return selection === undefined || title === undefined || color === undefined || !isHere
                ? []
                : [
                      {
                          key: id,
                          anchor: selection.anchor,
                          head: selection.head,
                          kind: selection.kind,
                          color,
                          title,
                      },
                  ];
        }),
    );

    return <TextEditorCursors ranges={ranges()} />;
}
