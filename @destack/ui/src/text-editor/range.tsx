import { t } from "@destack/locale";
import { type TextMark, type TextRange, TextType } from "@destack/object";
import type { SwatchName } from "@destack/style";
import * as style from "@destack/style";
import { transitionProperty } from "@destack/theme/motion.stylex";
import { surface } from "@destack/theme/surface";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { motion, radius, space, stroke, weight } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    For,
    handle,
    type JSX,
    Show,
    useLocale,
    untrack,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { Toolbar, ToolbarButton } from "../toolbar/index.ts";
import { acceptSuggestion, rejectSuggestion } from "./actions.ts";
import { type AnchorBox, Position } from "../position/index.ts";
import { type TextEditorState, useTextEditor } from "./state.ts";

/** The tint of a range, and the stronger tint at the caret. */
const TINT = { rest: "20%", active: "40%" } as const;

/** A range of text that others select or comment on. */
export interface TextEditorRange extends TextRange {
    /** The identifier, such as a writer or thread. */
    readonly key: string;
    /** The hue. */
    readonly color: SwatchName;
    /** The label, such as a person's name. */
    readonly title: string;
}

/** The fields that place a range. */
type Placed = Pick<TextEditorRange, "key" | keyof TextRange>;

/** A drawn range: its row boxes and caret box, relative to the overlay. */
interface Drawn<Range extends Placed> {
    /** The range. */
    readonly range: Range;
    /** The boxes of its rows. */
    readonly rows: readonly AnchorBox[];
    /** The box of its head, undefined if hidden. */
    readonly caret: AnchorBox | undefined;
}

/** The styles of ranges over a text. */
const styles = style.create({
    // an overlay at the editor's corner that ignores pointers
    overlay: {
        position: "absolute",
        inlineSize: 0,
        blockSize: 0,
        pointerEvents: "none",
    },
    // a box over the text
    box: (box: AnchorBox) => ({
        position: "absolute",
        insetInlineStart: `${String(box.x)}px`,
        insetBlockStart: `${String(box.y)}px`,
        inlineSize: `${String(box.width)}px`,
        blockSize: `${String(box.height)}px`,
    }),
    // a range row in its hue
    tint: (fill: string, amount: string) => ({
        backgroundColor: `color-mix(in oklab, ${fill} ${amount}, transparent)`,
    }),
    // a commented row, underlined in its hue
    underline: (fill: string) => ({
        boxShadow: `inset 0 calc(-1 * ${stroke.ring}) 0 ${fill}`,
    }),
    // a ring around commented blocks in their hue
    ring: (fill: string) => ({
        borderRadius: radius[2],
        outlineWidth: stroke.ring,
        outlineStyle: "solid",
        outlineColor: fill,
        outlineOffset: stroke.ring,
    }),
    // glide a person's caret between places, as their presence moves it
    glide: {
        transitionProperty: transitionProperty.indicator,
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // another person's caret in their hue
    caret: (fill: string) => ({
        inlineSize: stroke.ring,
        marginInlineStart: `calc(${stroke.ring} / -2)`,
        backgroundColor: fill,
    }),
    // the bar under a suggestion's end
    bar: (box: AnchorBox) => ({
        position: "absolute",
        insetInlineStart: `${String(box.x + box.width)}px`,
        insetBlockStart: `${String(box.y + box.height)}px`,
        marginBlockStart: space[1],
        padding: space[1],
        pointerEvents: "auto",
        translate: "-50% 0",
    }),
    // the name label over a caret
    label: (fill: string, ink: string) => ({
        position: "absolute",
        insetBlockEnd: "100%",
        insetInlineStart: 0,
        paddingInline: space[1],
        borderRadius: radius[1],
        borderEndStartRadius: 0,
        backgroundColor: fill,
        color: ink,
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
    }),
});

/** Draw other people's carets and selections with their names. */
export function TextEditorCursors(properties: {
    /** The selections. */
    readonly ranges: readonly TextEditorRange[];
}): JSX.Element {
    const { setOverlay, drawn } = useDrawn(() => properties.ranges);

    return (
        <div ref={setOverlay} aria-hidden="true" {...style.attrs(styles.overlay)}>
            <For each={drawn()} keyed={(each) => each.range.key}>
                {(each) => {
                    const swatch = () => swatches[each().range.color];

                    return (
                        <>
                            {/* Selection */}
                            <For each={each().rows}>
                                {(row) => (
                                    <div
                                        {...style.attrs(
                                            styles.box(row),
                                            styles.tint(swatch().solid, TINT.rest),
                                        )}
                                    />
                                )}
                            </For>

                            {/* Caret and label */}
                            <Show when={each().caret}>
                                {(caret) => (
                                    <div
                                        data-slot="text-editor-cursor"
                                        {...style.attrs(
                                            styles.box(caret()),
                                            styles.glide,
                                            styles.caret(swatch().solid),
                                        )}
                                    >
                                        <span
                                            {...style.attrs(
                                                text.xs,
                                                styles.label(swatch().solid, swatch().label),
                                            )}
                                        >
                                            {each().range.title}
                                        </span>
                                    </div>
                                )}
                            </Show>
                        </>
                    );
                }}
            </For>
        </div>
    );
}

/** Draw commented ranges, with the caret's range stronger. */
export function TextEditorHighlights(properties: {
    /** The commented ranges. */
    readonly ranges: readonly TextEditorRange[];
    /** Handle the caret entering a range, or undefined when it leaves all. */
    readonly onActiveChange?: (key: string | undefined) => void;
}): JSX.Element {
    // find the caret's range
    const { setOverlay, drawn } = useDrawn(() => properties.ranges);
    const active = useActive(() => properties.ranges);

    // report changes of the caret's range
    createEffect(active, (key, before) => {
        if (key !== before) {
            properties.onActiveChange?.(key);
        }
    });

    return (
        <div ref={setOverlay} aria-hidden="true" {...style.attrs(styles.overlay)}>
            <For each={drawn()} keyed={(each) => each.range.key}>
                {(each) => {
                    // color it in its hue, stronger at the caret
                    const fill = () => swatches[each().range.color].mark;
                    const amount = () => (active() === each().range.key ? TINT.active : TINT.rest);

                    // ring blocks as one, leaving a picture's colors, and tint rows and cells
                    const isBlocks = () => each().range.kind === "blocks" && each().rows.length > 0;
                    const boxes = () => (isBlocks() ? [Position.around(each().rows)] : each().rows);

                    return (
                        <For each={boxes()}>
                            {(box) => (
                                <div
                                    data-slot="text-editor-highlight"
                                    data-active={active() === each().range.key ? "" : undefined}
                                    {...style.attrs(
                                        styles.box(box),
                                        ...(isBlocks()
                                            ? [styles.ring(fill())]
                                            : [
                                                  styles.tint(fill(), amount()),
                                                  styles.underline(fill()),
                                              ]),
                                    )}
                                />
                            )}
                        </For>
                    );
                }}
            </For>
        </div>
    );
}

/** Show accept and reject buttons under the suggestion at the caret. */
export function TextEditorSuggestions(properties: {
    /** Accept a suggestion: apply its insertions and deletions. */
    readonly onAccept: (mark: TextMark) => void;
    /** Reject a suggestion. */
    readonly onReject: (mark: TextMark) => void;
}): JSX.Element {
    // read the suggestions and the caret's suggestion
    const editor = useTextEditor();
    const locale = useLocale();
    const marks = createMemo(() =>
        editor
            .rope()
            .chunks.flatMap((chunk) => chunk.marks)
            .filter((mark) => mark.type === TextType.suggestion.name),
    );
    const ranges = createMemo(() =>
        marks().map((mark): Placed => ({
            key: mark.id,
            anchor: mark.start,
            head: mark.end,
            kind: "text",
        })),
    );
    const { setOverlay, drawn } = useDrawn(ranges);
    const active = useActive(ranges);
    const shown = () => drawn().find((each) => each.range.key === active());
    const mark = () => marks().find((each) => each.id === active());

    // handle the shortcut keys too
    const run = (resolve: (mark: TextMark) => void) => () => {
        const at = mark();
        if (at !== undefined) {
            resolve(at);
        }
    };
    const attach = [
        handle(acceptSuggestion, { run: run((at) => properties.onAccept(at)) }),
        handle(rejectSuggestion, { run: run((at) => properties.onReject(at)) }),
    ];
    createEffect(editor.content, (element) => {
        if (element !== undefined) {
            attach.forEach((each) => each(element));
        }
    });

    return (
        <div ref={setOverlay} {...style.attrs(styles.overlay)}>
            <Show when={shown()?.rows.at(-1)}>
                {(row) => (
                    <div
                        data-slot="text-editor-suggestion"
                        {...style.attrs(surface.overlay, styles.bar(row()))}
                        onMouseDown={(event) => event.preventDefault()}
                    >
                        <Toolbar aria-label={locale().render(t.context("title")`Suggestion`)}>
                            <ToolbarButton
                                size="sm"
                                aria-label={locale().render(t.context("action")`Accept suggestion`)}
                                onClick={run((at) => properties.onAccept(at))}
                            >
                                <Icon icon="check" />
                            </ToolbarButton>
                            <ToolbarButton
                                size="sm"
                                aria-label={locale().render(t.context("action")`Reject suggestion`)}
                                onClick={run((at) => properties.onReject(at))}
                            >
                                <Icon icon="x" />
                            </ToolbarButton>
                        </Toolbar>
                    </div>
                )}
            </Show>
        </div>
    );
}

/** Read a range by the offsets of its edges in the text now. */
function offsetsOf(editor: TextEditorState, { anchor, head, kind }: TextRange): TextRange<number> {
    return { anchor: editor.state.offset(anchor), head: editor.state.offset(head), kind };
}

/** Track the shortest range at the caret, undefined outside all. */
function useActive(ranges: () => readonly Placed[]): Accessor<string | undefined> {
    const editor = useTextEditor();

    return createMemo(() => {
        // read the caret and the range offsets
        const { head } = editor.selection();
        const line = () => editor.state.current()[editor.state.lineIndex(head)]?.key;

        // follow the text's edits, which move the ranges
        editor.rope();
        const around = ranges()
            .map((range) => {
                // read whether the caret is in its text, or in one of its blocks or cells
                const own = offsetsOf(editor, range);
                const from = Math.min(own.anchor, own.head);
                const to = Math.max(own.anchor, own.head);
                const isAround =
                    own.kind === "text"
                        ? from <= head && head <= to && from < to
                        : editor.state.covered(own).some(({ key }) => key === line());

                return { key: range.key, from, to, isAround };
            })
            .filter(({ isAround }) => isAround)
            .toSorted((left, right) => left.to - left.from - (right.to - right.from));

        return around[0]?.key;
    });
}

/** Measure ranges relative to an overlay, again on text and size changes. */
function useDrawn<Range extends Placed>(
    ranges: () => readonly Range[],
): {
    readonly setOverlay: (element: HTMLElement) => void;
    readonly drawn: Accessor<readonly Drawn<Range>[]>;
} {
    // track the overlay and content resizes
    const editor = useTextEditor();
    const [overlay, setOverlay] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const [resized, setResized] = createSignal(0, { ownedWrite: true });
    const [drawn, setDrawn] = createSignal<readonly Drawn<Range>[]>([], { ownedWrite: true });
    createEffect(editor.content, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const observer = new ResizeObserver(() => setResized((count) => count + 1));
        observer.observe(element);

        return () => observer.disconnect();
    });

    // measure each range relative to the overlay
    const measure = (): readonly Drawn<Range>[] => {
        // measure nothing before the overlay mounts
        const element = overlay();
        if (element === undefined) {
            return [];
        }

        // offset each box by the overlay's corner
        const corner = element.getBoundingClientRect();
        const moved = (box: AnchorBox): AnchorBox => ({
            x: box.x - corner.x,
            y: box.y - corner.y,
            width: box.width,
            height: box.height,
        });

        return ranges().map((range) => {
            // read the offsets, then measure rows and head
            const own = offsetsOf(editor, range);
            const caret = editor.box(own.head, own.head);

            return {
                range,
                rows: editor.boxes(own).map(moved),
                caret: caret === undefined ? undefined : moved(caret),
            };
        });
    };

    // measure again as the text, the ranges or the sizes change
    createEffect(
        () => [overlay(), editor.rope(), editor.lines(), ranges(), resized()],
        () => void setDrawn(untrack(measure)),
    );

    return { setOverlay: (element) => void setOverlay(element), drawn };
}
