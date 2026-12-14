import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
} from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    omit,
    useContext,
    useLocale,
} from "@destack/view";
import { Autocomplete, AutocompleteInput } from "../autocomplete/index.ts";
import { CompactContext } from "../button/index.ts";
import { header } from "../header/container.stylex.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import type { InputProperties } from "../input/index.ts";
import { ListBox, ListBoxItem } from "../list-box/index.ts";
import { Popover, PopoverAnchor, PopoverContent } from "../popover/index.ts";
import { useFilter } from "./state.ts";
import { FilterText, type FilterToken } from "./text.ts";

/** The width of an idle field: its icon, a gap and the placeholder, at the end of a bar. */
const IDLE_WIDTH = "6.5rem";

/** The width of a field in use, about 30 characters of a filter at the small size. */
const OPEN_WIDTH = "16rem";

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
        [icons.size]: icon.base,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
            ":focus-within": color.background,
        },
        transitionProperty: "background-color, border-color, flex-basis",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    // widen the field while the person writes in it or it holds a filter
    open: {
        flexBasis: OPEN_WIDTH,
    },
    // fold an idle field to the square of its icon where its header is narrow
    compact: {
        flexBasis: { default: IDLE_WIDTH, [header.narrow]: size[2] },
        gap: { default: space[2], [header.narrow]: 0 },
        paddingInline: {
            default: space[2],
            [header.narrow]: `calc((${size[2]} - ${icon.base}) / 2 - ${stroke.border})`,
        },
        overflow: { default: null, [header.narrow]: "clip" },
    },
    // hide a compact field's words, which stay focusable
    compactBox: {
        opacity: { default: null, [header.narrow]: 0 },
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
export type FilterInputProperties = Omit<
    InputProperties,
    "value" | "onInput" | "onKeyDown" | "role" | "variant"
>;

/** Render the nearest filter as text a person writes, such as `status:todo -priority:low`. */
export function FilterInput(properties: FilterInputProperties): JSX.Element {
    // read the filter's text, the person's own while they write
    const control = useFilter();
    const locale = useLocale();
    const form = createMemo(() => new FilterText(control, locale()));
    const label = () => properties["aria-label"] ?? locale().render(t.context("label")`Search`);
    const [draft, setDraft] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const written = () => draft() ?? form().print();
    const segments = createMemo(() => segmentsOf(written(), form().read(written()).tokens));

    // complete the word at the caret while the field has the focus
    const [caret, setCaret] = createSignal(0, { ownedWrite: true });
    const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });
    const completion = createMemo(() => form().complete(written(), caret()));
    const isOpen = () => isFocused() && completion().choices.length > 0;
    const isUsed = () => isFocused() || written() !== "";
    const isCompact = useContext(CompactContext);
    let input: HTMLInputElement | undefined;
    let words: HTMLDivElement | undefined;

    // take what the person writes as the filter
    const type = (next: string) => {
        setDraft(next);
        control.edit(form().read(next).root);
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

    // focus the field on a click anywhere in it, such as on the icon of a compact one
    return (
        <Autocomplete value={written()} onValueChange={type} filter={null}>
            <Popover open={isOpen()} onOpenChange={(next) => void setFocused(next)}>
                <PopoverAnchor
                    data-slot="filter-input"
                    onClick={() => input?.focus()}
                    xstyle={[
                        text.sm,
                        styles.field,
                        isUsed() ? styles.open : isCompact && styles.compact,
                        properties.xstyle,
                    ]}
                >
                    {/* Icon */}
                    <Icon icon="search" />

                    {/* Words over the field */}
                    <div {...style.attrs(styles.box, !isUsed() && isCompact && styles.compactBox)}>
                        {/* Drawn words */}
                        <div
                            aria-hidden="true"
                            ref={(element) => (words = element)}
                            {...style.attrs(styles.words)}
                        >
                            <For each={segments()}>
                                {(segment) => (
                                    <span {...style.attrs(styles[segment.kind])}>
                                        {segment.text}
                                    </span>
                                )}
                            </For>
                        </div>

                        {/* Field */}
                        <AutocompleteInput
                            aria-label={label()}
                            placeholder={locale().render(t.context("label")`Search…`)}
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

                {/* Completions */}
                <PopoverContent>
                    <ListBox aria-label={label()} onAction={(option) => complete(option.value())}>
                        <For each={completion().choices}>
                            {(choice) => (
                                <ListBoxItem value={choice.text} textValue={choice.title}>
                                    <ChoiceIcon choice={choice} />
                                    {choice.title}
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
    tokens: readonly FilterToken[],
): { readonly kind: FilterToken["kind"] | "space"; readonly text: string }[] {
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
