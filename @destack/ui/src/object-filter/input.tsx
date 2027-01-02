import { t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import { color, motion, radius, size, space, stroke, swatch } from "@destack/theme/tokens.stylex";
import { createMemo, createSignal, For, type JSX, omit, useLocale } from "@destack/view";
import { Autocomplete, AutocompleteInput } from "../autocomplete/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import type { InputProperties } from "../input/index.ts";
import { ListBox, ListBoxItem } from "../list-box/index.ts";
import { Popover, PopoverAnchor, PopoverContent } from "../popover/index.ts";
import { useObjectFilter } from "./state.ts";
import { ObjectFilterText, type ObjectFilterToken } from "./text.ts";
import { surfaces } from "@destack/theme/surface.stylex";

/** The width of an idle field: its icon, a gap and the placeholder, at the end of a bar. */
const IDLE_WIDTH = `calc(2 * ${size[4]} + ${space[2]})`;

/** The width of a field in use, about 30 characters of a filter at the small size. */
const OPEN_WIDTH = `calc(8 * ${size[2]})`;

/** The styles of a filter's text field: a ghost control until used, and its words. */
const styles = style.create({
    // frame the icon and the field as a ghost control, filled under the pointer and framed in use
    field: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: IDLE_WIDTH,
        minWidth: 0,
        height: size[2],
        paddingInline: space[2],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: { default: "transparent", ":focus-within": color.ring },
        borderRadius: radius[3],
        color: color.mutedForeground,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus-within": surfaces.ground,
        },
        transitionProperty: "background-color, border-color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // widen the field while the person writes in it or it holds a filter
    open: {
        flexBasis: OPEN_WIDTH,
    },
    // lay the drawn words over the field
    box: {
        position: "relative",
        display: "flex",
        flexGrow: 1,
        minWidth: 0,
    },
    // draw the words where the field writes them, the field's own text hidden over them
    words: {
        position: "absolute",
        insetInline: 0,
        overflow: "hidden",
        whiteSpace: "pre",
        pointerEvents: "none",
        color: color.foreground,
    },
    input: {
        color: "transparent",
        caretColor: color.foreground,
    },
    key: {
        color: swatch.accentText,
    },
    operator: {
        color: color.mutedForeground,
    },
    value: {
        color: color.foreground,
    },
    text: {
        color: color.foreground,
    },
    space: {},
    invalid: {
        color: swatch.destructiveText,
        textDecorationLine: "underline",
        textDecorationStyle: "wavy",
    },
});

/** The properties of a filter's text field, the input's attributes included. */
export type ObjectFilterInputProperties = Omit<
    InputProperties,
    "value" | "onInput" | "onKeyDown" | "role" | "variant"
>;

/** Render the nearest filter as text a person writes, such as `status:todo -priority:low`. */
export function ObjectFilterInput(properties: ObjectFilterInputProperties): JSX.Element {
    // read the filter's text, the person's own while they write
    const filter = useObjectFilter();
    const locale = useLocale();
    const form = createMemo(() => new ObjectFilterText(filter, locale()));
    const label = () => properties["aria-label"] ?? locale().render(t.context("label")`Search`);
    const [draft, setDraft] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const written = () => draft() ?? form().print();
    const segments = createMemo(() => segmentsOf(written(), form().read(written()).tokens));

    // complete the word at the caret while the field has the focus
    const [caret, setCaret] = createSignal(0, { ownedWrite: true });
    const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });
    const completion = createMemo(() => form().complete(written(), caret()));
    const isOpen = () => isFocused() && completion().choices.length > 0;
    let input: HTMLInputElement | undefined;
    let words: HTMLDivElement | undefined;

    // take what the person writes as the filter
    const type = (next: string) => {
        setDraft(next);
        filter.edit(filter.read(form().read(next).where));
    };

    // write a chosen completion in place of its word, a space after a whole value
    const complete = (chosen: string) => {
        // replace the word, then put the caret after it
        const { start, end } = completion();
        const spaced = chosen.endsWith(":") ? chosen : `${chosen} `;
        const next = `${written().slice(0, start)}${spaced}${written().slice(end)}`;
        type(next);
        const at = start + spaced.length;
        input?.setSelectionRange(at, at);
        setCaret(at);
    };

    // follow the caret, and the field's scroll for the drawn words
    const follow = () => {
        setCaret(input?.selectionStart ?? written().length);
        if (words !== undefined && input !== undefined) {
            words.scrollLeft = input.scrollLeft;
        }
    };

    return (
        <Autocomplete value={written()} onValueChange={type} filter={null}>
            <Popover open={isOpen()} onOpenChange={(next) => void setFocused(next)}>
                <PopoverAnchor
                    data-slot="filter-input"
                    xstyle={[
                        text.sm,
                        styles.field,
                        (isFocused() || written() !== "") && styles.open,
                        properties.xstyle,
                    ]}
                >
                    {/* Icon */}
                    <Icon icon="search" />

                    {/* Words over the field */}
                    <div {...style.attrs(styles.box)}>
                        {/* Drawn words */}
                        <div
                            aria-hidden="true"
                            ref={(element) => (words = element)}
                            {...style.attrs(state.typed, styles.words)}
                        >
                            <For each={segments()} keyed={false}>
                                {(segment) => (
                                    <span {...style.attrs(styles[segment().kind])}>
                                        {segment().text}
                                    </span>
                                )}
                            </For>
                        </div>

                        {/* Field */}
                        <AutocompleteInput
                            aria-label={label()}
                            placeholder={locale().render(t.context("label")`Search`)}
                            {...omit(properties, "xstyle")}
                            type="text"
                            variant="plain"
                            xstyle={styles.input}
                            ref={(element: HTMLInputElement) => (input = element)}
                            onFocus={() => {
                                setFocused(true);
                                follow();
                            }}
                            onBlur={() => {
                                setFocused(false);
                                setDraft(undefined);
                            }}
                            onKeyUp={follow}
                            onClick={follow}
                            onSelect={follow}
                            onScroll={follow}
                        />
                    </div>
                </PopoverAnchor>

                {/* Completions, leaving the focus in the field */}
                <PopoverContent popover="manual">
                    <ListBox aria-label={label()} onAction={(option) => complete(option.value())}>
                        <For each={completion().choices} keyed={(choice) => choice.text}>
                            {(choice) => (
                                <ListBoxItem value={choice().text} textValue={choice().title}>
                                    <ChoiceIcon choice={choice()} />
                                    {choice().title}
                                </ListBoxItem>
                            )}
                        </For>
                    </ListBox>
                </PopoverContent>
            </Popover>
        </Autocomplete>
    );
}

/** Split text into its tokens and the spaces between them, each with the text it covers. */
function segmentsOf(
    written: string,
    tokens: readonly ObjectFilterToken[],
): { readonly kind: ObjectFilterToken["kind"] | "space"; readonly text: string }[] {
    // take each space before a token, then the token
    let at = 0;
    const segments = tokens.flatMap((token) => {
        const gap = written.slice(at, token.start);
        at = token.end;

        return [
            ...(gap === "" ? [] : [{ kind: "space" as const, text: gap }]),
            { kind: token.kind, text: written.slice(token.start, token.end) },
        ];
    });

    // then the spaces after the last token
    const rest = written.slice(at);

    return rest === "" ? segments : [...segments, { kind: "space", text: rest }];
}
