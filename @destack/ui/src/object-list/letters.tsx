import type { ObjectGroup, ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    Show,
    untrack,
    useEnvironment,
} from "@destack/view";
import { createMediaQuery } from "@destack/view/primitives/media";
import { createElementSize } from "@destack/view/primitives/resize-observer";
import { Move, TOUCH } from "../interaction/index.ts";
import { createContainer } from "../position/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import type { ObjectListState } from "./object-list.tsx";

/** The number of objects from which the letters show, about five phone screens. */
const SCROLLED_ROWS = 50;

/** The height of a letter in pixels. */
const LETTER_HEIGHT = 16;

/** The styles of the letters. */
const styles = style.create({
    // center the letters at the end of the list
    letters: {
        position: "absolute",
        // cover the sticky headings
        zIndex: 1,
        insetBlock: 0,
        insetInlineEnd: 0,
        marginBlock: "auto",
        display: "flex",
        flexDirection: "column",
        width: space[5],
        height: "fit-content",
        maxHeight: "100%",
        touchAction: "none",
        userSelect: "none",
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
    letter: (height: string) => ({
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        height,
        lineHeight: 1,
    }),
});

/** The properties of the letters. */
export type ObjectListLettersProperties<Row extends ObjectRow> = ElementProperties & {
    /** The list. */
    readonly state: ObjectListState<Row>;
};

/** Render a long list's letters, which scroll the list. */
export function ObjectListLetters<Row extends ObjectRow>(
    properties: ObjectListLettersProperties<Row>,
): JSX.Element {
    // show the letters on touch screens for long lists
    const isTouch = createMediaQuery(TOUCH);
    const letters = () => properties.state.letters();
    const isShown = createMemo(
        () =>
            isTouch() &&
            letters().reduce((count, group) => count + group.rows.length, 0) > SCROLLED_ROWS,
    );

    return (
        <Show when={isShown()}>
            <Letters state={properties.state} letters={letters()} xstyle={properties.xstyle} />
        </Show>
    );
}

/** Render the letters. */
function Letters<Row extends ObjectRow>(
    properties: ObjectListLettersProperties<Row> & {
        /** The list's groups, one per letter. */
        readonly letters: readonly ObjectGroup<Row>[];
    },
): JSX.Element {
    // measure the list
    const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const container = createContainer();
    const size = createElementSize(container.element);
    const drawn = () => {
        // draw every letter that fits
        const { letters } = properties;
        const room = Math.max(2, Math.floor((size.height ?? Infinity) / LETTER_HEIGHT));
        if (letters.length <= room) {
            return letters;
        }

        // skip letters evenly
        const step = (letters.length - 1) / (room - 1);

        return Array.from({ length: room }, (_each, index) => Math.round(index * step)).flatMap(
            (index) => letters.slice(index, index + 1),
        );
    };

    // scroll to a letter
    const show = (clientY: number) => {
        // find the letter at the height
        const { letters, state } = properties;
        const box = untrack(element)?.getBoundingClientRect();
        if (box === undefined) {
            return;
        }
        const index = Math.floor(((clientY - box.top) / box.height) * letters.length);
        const letter = letters[Math.max(0, Math.min(letters.length - 1, index))];

        // scroll to its first object
        const [first] = letter?.rows ?? [];
        if (first !== undefined) {
            state.grid.show(first.id);
        }
    };

    // follow the finger
    const { clock } = useEnvironment();
    const move = new Move({ distance: 0, keys: [], onMove: ({ clientY }) => show(clientY) }, clock);
    const attributes = mergeProperties(move.attributes(), {
        ref: (mounted: HTMLElement) => {
            setElement(mounted);
            container.attach(mounted);
        },
        onPointerDown: (event: PointerEvent) => show(event.clientY),
        // hide the letters from screen readers
        "aria-hidden": "true" as const,
    });

    return renderElement(
        "div",
        "object-list-letters",
        omit(properties, "state", "letters"),
        [text.xs, styles.letters],
        mergeProperties(attributes, {
            get children() {
                return (
                    <For each={drawn()} keyed={(group) => group.key}>
                        {(group) => (
                            <span {...style.attrs(styles.letter(`${String(LETTER_HEIGHT)}px`))}>
                                {String(group().value)}
                            </span>
                        )}
                    </For>
                );
            },
        }),
    );
}
