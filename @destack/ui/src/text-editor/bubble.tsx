import { t } from "@destack/locale";
import { type Choice, TextType, TextValue } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { text } from "@destack/theme/text";
import { space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    type JSX,
    Show,
    untrack,
    useContext,
    useLocale,
    For,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { CopyButton } from "../copy-button/index.ts";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { AnchorBox } from "../position/index.ts";
import { TextLinkMark } from "../text/index.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../toolbar/index.ts";
import { ActionButton, ActionSelect } from "../action/index.ts";
import {
    alignCells,
    clearCells,
    colorBackground,
    colorText,
    linkText,
    toggleHeaderColumn,
    toggleHeaderRow,
    turnBlock,
} from "./actions.ts";
import { TextEditorSwatch } from "./color.tsx";
import { type TextEditorState, useTextEditor } from "./state.ts";

/** An email address: a name and a host with a dot. */
const EMAIL = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/u;

/** The styles of an editor's bubble. */
const styles = style.create({
    address: {
        width: `calc(64 * ${space[1]})`,
    },
    // a link's address, cut at its end
    link: {
        maxWidth: `calc(64 * ${space[1]})`,
        paddingInline: space[2],
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
});

/** The bubble over an editor's selection, or over the link around its caret. */
export class TextEditorBubbleState {
    /** The editor. */
    readonly editor: TextEditorState;
    /** The box of the selection or the link in the viewport, undefined while hidden. */
    readonly box: Accessor<AnchorBox | undefined>;
    /** Whether it asks for a link address. */
    readonly isLinking: Accessor<boolean>;
    /** The address of the link around a caret, undefined over a selection. */
    readonly href: Accessor<string | undefined>;
    /** Move the box. */
    readonly #setBox: (box: AnchorBox | undefined) => void;
    /** Start or stop asking for a link. */
    readonly #setLinking: (isLinking: boolean) => void;
    /** Show a link's address. */
    readonly #setHref: (href: string | undefined) => void;
    /** Whether the pointer is down in the text. */
    #isPressing: boolean;
    /** The bubble's element, which holds the menus opened from it, undefined before it renders. */
    #content: HTMLElement | undefined;

    /** Place a bubble over an editor's selection. */
    constructor(editor: TextEditorState) {
        // track the box and the link request
        const [box, setBox] = createSignal<AnchorBox | undefined>(undefined, { ownedWrite: true });
        const [isLinking, setLinking] = createSignal(false, { ownedWrite: true });
        const [href, setHref] = createSignal<string | undefined>(undefined, { ownedWrite: true });
        this.editor = editor;
        this.box = box;
        this.isLinking = isLinking;
        this.href = href;
        this.#setBox = (next) => void setBox(() => next);
        this.#setLinking = (next) => void setLinking(next);
        this.#setHref = (next) => void setHref(next);
        this.#isPressing = false;
        this.#content = undefined;
    }

    /** Take the bubble's element, inside which the focus keeps it shown. */
    attach(content: HTMLElement): void {
        this.#content = content;
    }

    /** Hide the bubble while the pointer is down in the text. */
    press(isPressing: boolean): void {
        this.#isPressing = isPressing;
        this.update();
    }

    /** Update the box from the selection, hiding it over one block or break or without focus. */
    update(): void {
        // show while the text or the bubble and its menus are focused, or it asks for a link
        const editor = this.editor;
        const element = untrack(editor.content);
        const { anchor, head, kind } = editor.state.selected();
        const isLinking = untrack(this.isLinking);
        const active = element?.ownerDocument.activeElement ?? null;
        const link = anchor === head ? editor.state.linkAt(head) : undefined;
        const isBlock =
            kind === "blocks" && editor.state.lineAt(anchor) === editor.state.lineAt(head);
        const isBreak =
            Math.abs(anchor - head) === 1 &&
            editor.state.lineIndex(anchor) !== editor.state.lineIndex(head);
        const isFocused = [element, this.#content].some((each) => each?.contains(active) === true);
        if (
            element === undefined ||
            (anchor === head && link === undefined) ||
            isBlock ||
            isBreak ||
            this.#isPressing ||
            (!isFocused && !isLinking)
        ) {
            this.#setBox(undefined);
            this.#setHref(undefined);
            this.#setLinking(false);

            return;
        }

        // place over the selected text or the link, else over the selected blocks or cells
        const { from, to } = link ?? { from: editor.state.from(), to: editor.state.to() };
        this.#setHref(link?.href);
        this.#setBox(kind === "text" ? editor.box(from, to) : editor.selectedBox());
    }

    /** Ask for a link over a shown selection. */
    link(): void {
        // ask only over a shown selection
        if (untrack(this.box) !== undefined) {
            this.#setLinking(true);
        }
    }

    /** Select the link around the caret. */
    #selectLink(): void {
        // find the whole link, which other marks may split
        const { state } = this.editor;
        const { from, to } = present(state.linkAt(state.from()), "the link around the caret");
        state.select(from, to);
    }

    /** Ask for another address of the link around the caret. */
    edit(): void {
        this.#selectLink();
        this.#setLinking(true);
    }

    /** Remove the link around the caret, keeping its text and the caret. */
    unlink(): void {
        // remove it over its whole text, then put the caret back
        const caret = this.editor.state.from();
        this.#selectLink();
        this.apply(null);
        this.editor.state.select(caret);
    }

    /** Link or unlink the selection, then focus the text. */
    apply(href: string | null): void {
        this.editor.state.mark(TextType.link, href === null ? null : { href });
        this.#setLinking(false);
        this.editor.focus();
    }

    /** Stop asking for a link, then focus the text. */
    cancel(): void {
        this.#setLinking(false);
        this.editor.focus();
    }
}

/** The bubble's context. */
const TextEditorBubbleContext = createContext<TextEditorBubbleState | null>(null);

/** Read the bubble's context, or fail outside a bubble. */
function useTextEditorBubble(): TextEditorBubbleState {
    const bubble = useContext(TextEditorBubbleContext);
    if (bubble === null) {
        throw new TypeError("a text editor's bubble parts need a bubble around them");
    }

    return bubble;
}

/** The properties of an editor's bubble. */
export interface TextEditorBubbleProperties {
    /** The bubble's content, such as marks. */
    readonly children: JSX.Element;
}

/** Render a toolbar over the selection, or a link address field. */
export function TextEditorBubble(properties: TextEditorBubbleProperties): JSX.Element {
    // measure again when the text, selection or focus changes
    const editor = useTextEditor();
    const locale = useLocale();
    const bubble = new TextEditorBubbleState(editor);
    editor.bubble(bubble);
    createEffect(
        () => [editor.content(), editor.lines(), editor.selection()],
        () => bubble.update(),
    );
    const isOpen = () => !editor.isEnded() && bubble.box() !== undefined;

    // track presses, blur and scroll
    createEffect(editor.content, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const window = element.ownerDocument.defaultView;
        const stopping = new AbortController();
        const { signal } = stopping;
        element.addEventListener("pointerdown", () => bubble.press(true), { signal });
        window?.addEventListener("pointerup", () => bubble.press(false), { signal });
        element.addEventListener("focusin", () => bubble.update(), { signal });
        element.addEventListener("focusout", () => queueMicrotask(() => bubble.update()), {
            signal,
        });
        window?.addEventListener("scroll", () => bubble.update(), {
            signal,
            capture: true,
            passive: true,
        });
        window?.addEventListener("resize", () => bubble.update(), { signal, passive: true });

        return () => stopping.abort();
    });

    return (
        <TextEditorBubbleContext value={bubble}>
            {/* Bubble over the selection, which leaves the focus in the text */}
            <Popover open={isOpen()}>
                <PopoverContent
                    popover="manual"
                    anchor={bubble.box()}
                    side="top"
                    align="start"
                    width="fit"
                    data-slot="text-editor-bubble"
                    aria-label={locale().render(t.context("label")`Format`)}
                    ref={(element: HTMLElement) => bubble.attach(element)}
                    onFocusOut={() => queueMicrotask(() => bubble.update())}
                    onPointerDown={(event) => {
                        // keep the selection, except to type an address
                        if (!(event.target instanceof HTMLInputElement)) {
                            event.preventDefault();
                        }
                    }}
                >
                    <Show
                        when={bubble.isLinking()}
                        fallback={
                            <Show
                                when={bubble.href()}
                                fallback={
                                    <Toolbar
                                        aria-label={locale().render(t.context("label")`Format`)}
                                    >
                                        {properties.children}
                                    </Toolbar>
                                }
                            >
                                {(href) => <TextEditorBubbleLink href={href()} />}
                            </Show>
                        }
                    >
                        <TextEditorBubbleAddress />
                    </Show>
                </PopoverContent>
            </Popover>
        </TextEditorBubbleContext>
    );
}

/** Render the link around the caret: its address, which opens it, and what changes it. */
function TextEditorBubbleLink(properties: {
    /** The address. */
    readonly href: string;
}): JSX.Element {
    const bubble = useTextEditorBubble();
    const locale = useLocale();

    return (
        <Toolbar aria-label={locale().render(t.context("label")`Link`)}>
            {/* Address */}
            <span {...style.attrs(text.sm, styles.link)}>
                <TextLinkMark href={properties.href}>{properties.href}</TextLinkMark>
            </span>
            <ToolbarSeparator />

            {/* Copy, change and remove */}
            <CopyButton
                value={properties.href}
                label={locale().render(t.context("action")`Copy link`)}
                isIconOnly
                size="sm"
            />
            <ToolbarButton
                size="sm"
                aria-label={locale().render(t.context("action")`Edit link`)}
                onClick={() => bubble.edit()}
            >
                <Icon icon="pencil" />
            </ToolbarButton>
            <ToolbarButton
                size="sm"
                aria-label={locale().render(t.context("action")`Remove link`)}
                onClick={() => bubble.unlink()}
            >
                <Icon icon="link-broken" />
            </ToolbarButton>
        </Toolbar>
    );
}

/** Render the link address field, with the current address. */
function TextEditorBubbleAddress(): JSX.Element {
    // start from the current address
    const bubble = useTextEditorBubble();
    const editor = bubble.editor;
    const locale = useLocale();
    const mark = untrack(() => editor.state.markAt(TextType.link.name, editor.state.from()));
    const href = mark === undefined ? undefined : TextValue.link.parse(mark).href;
    const [address, setAddress] = createSignal(href ?? "");
    const [isInvalid, setInvalid] = createSignal(false);

    return (
        <Toolbar aria-label={locale().render(t.context("label")`Link`)}>
            <Input
                size="sm"
                type="url"
                autofocus
                value={address()}
                placeholder={locale().render(t.context("label")`Paste or type a link`)}
                aria-label={locale().render(t.context("label")`Address`)}
                aria-invalid={isInvalid() ? "true" : undefined}
                onInput={(event) => {
                    setAddress(event.currentTarget.value);
                    setInvalid(false);
                }}
                xstyle={styles.address}
                ref={(element: HTMLInputElement) => queueMicrotask(() => element.focus())}
                onKeyDown={(event) => {
                    // link on Enter or mark an address of no link, and cancel on Escape
                    const typed = event.currentTarget.value.trim();
                    if (event.key === "Enter") {
                        event.preventDefault();
                        const link = typed === "" ? null : addressOf(typed);
                        if (link === undefined) {
                            setInvalid(true);
                        } else {
                            bubble.apply(link);
                        }
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        bubble.cancel();
                    }
                }}
            />
            <Show when={href !== undefined}>
                <ToolbarButton
                    size="sm"
                    aria-label={locale().render(t.context("action")`Remove link`)}
                    onClick={() => bubble.apply(null)}
                >
                    <Icon icon="link-broken" />
                </ToolbarButton>
            </Show>
        </Toolbar>
    );
}

/** Read a typed address as a link's: as is, an email address or a bare host, none for others. */
function addressOf(typed: string): string | undefined {
    // take it as is, else with the scheme it lacks
    const scheme = EMAIL.test(typed) ? "mailto:" : "https://";
    const isHost = /[.:]/u.test(typed);

    return [typed, ...(isHost ? [`${scheme}${typed}`] : [])].find(
        (href) => TextValue.link.safeParse({ href }).success,
    );
}

/** Render buttons whose menus set or clear the text color and the background color. */
export function TextEditorBubbleColors(): JSX.Element {
    // show each as a letter in its color, the default plain
    const editor = useTextEditorBubble().editor;

    return (
        <>
            <ActionSelect action={colorText} finalFocus={() => editor.focus()}>
                {(chosen) => (
                    <TextEditorSwatch icon={colorText.icon} text={hueOf(chosen)} tint={undefined} />
                )}
            </ActionSelect>
            <ActionSelect action={colorBackground} finalFocus={() => editor.focus()}>
                {(chosen) => (
                    <TextEditorSwatch
                        icon={colorBackground.icon}
                        text={undefined}
                        tint={hueOf(chosen)}
                    />
                )}
            </ActionSelect>
        </>
    );
}

/** Render the table's actions on the selected cells: alignment, headers and clearing. */
function TextEditorBubbleCells(): JSX.Element {
    const editor = useTextEditorBubble().editor;

    return (
        <>
            {/* Alignment, as an icon alone */}
            <ToolbarSeparator />
            <ActionSelect action={alignCells} finalFocus={() => editor.focus()}>
                {([only, ...others]) => (
                    <Show
                        when={others.length === 0 ? only : undefined}
                        fallback={<Icon icon="text-align-start" />}
                    >
                        {(choice) => <ChoiceIcon choice={choice()} />}
                    </Show>
                )}
            </ActionSelect>
            <ToolbarSeparator />

            {/* Headers and clearing */}
            <For each={[toggleHeaderRow, toggleHeaderColumn, clearCells]}>
                {(action) => <ActionButton action={action} isIconOnly size="sm" variant="ghost" />}
            </For>
        </>
    );
}

/** Render the bubble's actions: turn into, the offered marks, colors, the link, and a table's. */
export function TextEditorBubbleActions(): JSX.Element {
    // run each on the selected text or cells
    const editor = useTextEditorBubble().editor;
    const marks = editor.text.schema.marks;
    const isCells = () => editor.selection().kind === "cells";

    return (
        <>
            {/* Turn into */}
            <Show when={!isCells()}>
                <ActionSelect action={turnBlock} finalFocus={() => editor.focus()} />
                <ToolbarSeparator />
            </Show>

            {/* Marks */}
            <For each={editor.marks}>
                {(mark) => (
                    <ActionButton
                        action={mark.action}
                        icon={mark.icon}
                        isIconOnly
                        size="sm"
                        variant="ghost"
                    />
                )}
            </For>
            <ToolbarSeparator />

            {/* Colors and link */}
            <Show when={marks.has(TextType.color.name) && marks.has(TextType.background.name)}>
                <TextEditorBubbleColors />
            </Show>
            <Show when={marks.has(TextType.link.name) && !isCells()}>
                <ActionButton action={linkText} icon="link" isIconOnly size="sm" variant="ghost" />
            </Show>

            {/* Table */}
            <Show when={isCells()}>
                <TextEditorBubbleCells />
            </Show>
        </>
    );
}

/** Read the hue of a color choice, undefined for the default or several. */
function hueOf(chosen: readonly Choice[]): Hue | undefined {
    const value = chosen.length === 1 ? chosen[0]?.value : undefined;

    return value === undefined || value === "default" ? undefined : Hue.parse(value);
}
