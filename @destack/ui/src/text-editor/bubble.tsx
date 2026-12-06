import linkIcon from "@destack/icon/phosphor/link";
import linkBreakIcon from "@destack/icon/phosphor/link-break";
import { t } from "@destack/locale";
import { TextType } from "@destack/object";
import { schema } from "@destack/schema";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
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
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../dropdown-menu/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { AnchorBox } from "../position/index.ts";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../toolbar/index.ts";
import { ActionButton, ActionSelect } from "../action/index.ts";
import { MenuActionInput, MenuLabel, MenuSeparator } from "../menu/index.ts";
import { colorBackground, colorText, linkText, turnBlock } from "./actions.ts";
import { TextEditorSwatch } from "./color.tsx";
import { type TextEditorControl, useTextEditor } from "./control.ts";

/** The value of a link mark. */
const Link = schema.looseObject({ href: schema.string() });

/** The styles of an editor's bubble. */
const styles = style.create({
    address: {
        width: `calc(64 * ${space[1]})`,
    },
});

/** The bubble over an editor's selection. */
export class TextEditorBubbleControl {
    /** The editor. */
    readonly editor: TextEditorControl;
    /** The selection's box in the viewport, undefined while hidden. */
    readonly box: Accessor<AnchorBox | undefined>;
    /** Whether it asks for a link address. */
    readonly isLinking: Accessor<boolean>;
    /** Move the box. */
    readonly #setBox: (box: AnchorBox | undefined) => void;
    /** Start or stop asking for a link. */
    readonly #setLinking: (isLinking: boolean) => void;
    /** Whether the pointer is down in the text. */
    #isPressing: boolean;
    /** The bubble's element, which holds the menus opened from it, undefined before it renders. */
    #content: HTMLElement | undefined;

    /** Place a bubble over an editor's selection. */
    constructor(editor: TextEditorControl) {
        // track the box and the link request
        const [box, setBox] = createSignal<AnchorBox | undefined>(undefined, { ownedWrite: true });
        const [isLinking, setLinking] = createSignal(false, { ownedWrite: true });
        this.editor = editor;
        this.box = box;
        this.isLinking = isLinking;
        this.#setBox = (next) => void setBox(() => next);
        this.#setLinking = (next) => void setLinking(next);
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

    /** Update the box from the selection, hiding it without text or focus. */
    update(): void {
        // show while the text or the bubble and its menus are focused, or it asks for a link
        const editor = this.editor;
        const element = untrack(editor.content);
        const { anchor, head, kind } = editor.state.selected();
        const isLinking = untrack(this.isLinking);
        const active = element?.ownerDocument.activeElement ?? null;
        const isFocused = [element, this.#content].some((each) => each?.contains(active) === true);
        if (
            element === undefined ||
            anchor === head ||
            kind !== "text" ||
            this.#isPressing ||
            (!isFocused && !isLinking)
        ) {
            this.#setBox(undefined);
            this.#setLinking(false);

            return;
        }

        // place over the selected text
        this.#setBox(editor.box(editor.state.from(), editor.state.to()));
    }

    /** Ask for a link over a shown selection. */
    link(): void {
        // ask only over a shown selection
        if (untrack(this.box) !== undefined) {
            this.#setLinking(true);
        }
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
const TextEditorBubbleContext = createContext<TextEditorBubbleControl | null>(null);

/** Read the bubble's context, or fail outside a bubble. */
function useTextEditorBubble(): TextEditorBubbleControl {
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
    const control = new TextEditorBubbleControl(editor);
    editor.bubble(control);
    createEffect(
        () => [editor.content(), editor.lines(), editor.selection()],
        () => control.update(),
    );

    // track presses, blur and scroll
    createEffect(editor.content, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const window = element.ownerDocument.defaultView;
        const stopping = new AbortController();
        const { signal } = stopping;
        element.addEventListener("pointerdown", () => control.press(true), { signal });
        window?.addEventListener("pointerup", () => control.press(false), { signal });
        element.addEventListener("focusin", () => control.update(), { signal });
        element.addEventListener("focusout", () => queueMicrotask(() => control.update()), {
            signal,
        });
        window?.addEventListener("scroll", () => control.update(), {
            signal,
            capture: true,
            passive: true,
        });
        window?.addEventListener("resize", () => control.update(), { signal, passive: true });

        return () => stopping.abort();
    });

    return (
        <TextEditorBubbleContext value={control}>
            {/* Bubble over the selection, which leaves the focus in the text */}
            <Popover open={control.box() !== undefined}>
                <PopoverContent
                    popover="manual"
                    anchor={control.box()}
                    side="top"
                    align="center"
                    width="fit"
                    data-slot="text-editor-bubble"
                    aria-label={locale.render(t.context("label")`Format`)}
                    ref={(element: HTMLElement) => control.attach(element)}
                    onFocusOut={() => queueMicrotask(() => control.update())}
                    onPointerDown={(event) => {
                        // keep the selection, except to type an address
                        if (!(event.target instanceof HTMLInputElement)) {
                            event.preventDefault();
                        }
                    }}
                >
                    <Show
                        when={control.isLinking()}
                        fallback={
                            <Toolbar aria-label={locale.render(t.context("label")`Format`)}>
                                {properties.children}
                            </Toolbar>
                        }
                    >
                        <TextEditorBubbleAddress />
                    </Show>
                </PopoverContent>
            </Popover>
        </TextEditorBubbleContext>
    );
}

/** Render the link address field, with the current address. */
function TextEditorBubbleAddress(): JSX.Element {
    // start from the current address
    const bubble = useTextEditorBubble();
    const editor = bubble.editor;
    const locale = useLocale();
    const link = untrack(() => editor.state.markAt(TextType.link.name, editor.state.from()));
    const href = link === undefined ? undefined : Link.parse(link).href;

    return (
        <Toolbar aria-label={locale.render(t.context("label")`Link`)}>
            <Input
                autofocus
                size="sm"
                type="url"
                value={href ?? ""}
                placeholder={locale.render(t`Paste or type a link…`)}
                aria-label={locale.render(t.context("label")`Address`)}
                xstyle={styles.address}
                ref={(element: HTMLInputElement) => queueMicrotask(() => element.focus())}
                onKeyDown={(event) => {
                    // link on Enter, cancel on Escape
                    const value = event.currentTarget.value.trim();
                    if (event.key === "Enter") {
                        event.preventDefault();
                        bubble.apply(value === "" ? null : value);
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        bubble.cancel();
                    }
                }}
            />
            <Show when={href !== undefined}>
                <ToolbarButton
                    size="sm"
                    aria-label={locale.render(t.context("action")`Remove link`)}
                    onClick={() => bubble.apply(null)}
                >
                    <Icon icon={linkBreakIcon} />
                </ToolbarButton>
            </Show>
        </Toolbar>
    );
}

/** The properties of the text and background color button. */
export interface TextEditorBubbleColorProperties {
    /** The accessible label, such as Color. */
    readonly "aria-label": string;
}

/** Render a button whose menu sets or clears text and background colors. */
export function TextEditorBubbleColor(properties: TextEditorBubbleColorProperties): JSX.Element {
    // read the colors of the first selected character
    const bubble = useTextEditorBubble();
    const editor = bubble.editor;
    const locale = useLocale();
    const hueAt = (type: string) => {
        editor.lines();
        const hue = editor.state.markAt(type, editor.state.from());

        return hue === undefined ? undefined : Hue.parse(hue);
    };

    return (
        <DropdownMenu finalFocus={() => editor.focus()}>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <ToolbarButton {...attributes} aria-label={properties["aria-label"]} />
                )}
            >
                <TextEditorSwatch text={hueAt("color")} tint={hueAt("background")} />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
                {/* Text colors, then backgrounds; the first of each clears it */}
                <MenuLabel>{locale.render(colorText.title)}</MenuLabel>
                <MenuActionInput action={colorText} />
                <MenuSeparator />
                <MenuLabel>{locale.render(colorBackground.title)}</MenuLabel>
                <MenuActionInput action={colorBackground} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render the bubble's actions: turn into, the offered marks, colors and the link. */
export function TextEditorBubbleActions(): JSX.Element {
    // run each on the selected text
    const locale = useLocale();
    const editor = useTextEditorBubble().editor;
    const marks = editor.text.schema.marks;

    return (
        <>
            {/* Turn into */}
            <ActionSelect action={turnBlock} finalFocus={() => editor.focus()} />
            <ToolbarSeparator />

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
                <TextEditorBubbleColor aria-label={locale.render(t.context("action")`Color`)} />
            </Show>
            <Show when={marks.has(TextType.link.name)}>
                <ActionButton
                    action={linkText}
                    icon={linkIcon}
                    isIconOnly
                    size="sm"
                    variant="ghost"
                />
            </Show>
        </>
    );
}
