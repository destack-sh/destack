import { definePlaceKey, Place, TextSelection } from "@destack/object";
import { Hue } from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import {
    createEffect,
    createMemo,
    type JSX,
    Loading,
    mapArray,
    type PersonPresence,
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
                () => new Place().with(caret, { field: properties.field, ...editor.edges() }),
                element,
            );
        }

        return undefined;
    });

    return (
        <Loading>
            <ObjectTextCarets {...properties} />
        </Loading>
    );
}

/** Draw the others' carets in the text once their presences load. */
function ObjectTextCarets(properties: ObjectTextPresenceProperties): JSX.Element {
    // read each person's name beside their presence
    const people = usePresences(() => properties.reference);
    const named = mapArray(
        people,
        (person) => ({ person, appearance: useObjectAppearance(() => person().principal) }),
        { keyed: (person: PersonPresence) => person.principal.id },
    );

    // draw each caret in this field, in the person's hue
    const ranges = createMemo(() =>
        named().flatMap(({ person, appearance }): TextEditorRange[] => {
            // take the person's selection in this field's text, once their name reads
            const { principal, place } = person();
            const selection = caret.read([place]);
            const shown = appearance();
            const isHere = selection?.field === properties.field && selection.kind === "text";

            return selection === undefined || shown === undefined || !isHere
                ? []
                : [
                      {
                          key: principal.id,
                          anchor: selection.anchor,
                          head: selection.head,
                          color: Hue.of(principal.id),
                          title: shown.title,
                      },
                  ];
        }),
    );

    return <TextEditorCursors ranges={ranges()} />;
}
