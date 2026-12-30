import { field, type TextBuffer } from "@destack/object";
import { type Direction, t } from "@destack/locale";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import {
    color,
    motion,
    radius,
    shadow,
    size,
    space,
    stroke,
    swatch,
} from "@destack/theme/tokens.stylex";
import {
    createContext,
    type JSX,
    omit,
    onCleanup,
    useActions,
    useContext,
    useLocale,
    type ActionRegistry,
    submit,
} from "@destack/view";
import { TOUCH } from "../interaction/index.ts";
import { Button, type ButtonProperties } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import {
    TEXT_EDITOR_MARKS,
    TextEditor,
    TextEditorContent,
    TextEditorGroupContext,
} from "../text-editor/index.ts";
import { Textarea, type TextareaProperties } from "../textarea/index.ts";
import type { ComposerMentionState } from "./mention.tsx";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import { surface } from "@destack/theme/surface";

/** The tallest the text grows before it scrolls. */
const TALLEST = `calc(48 * ${space[1]})`;

/** The corners of the frame, a padding rounder than the cards inside, square where they are. */
const CORNER = `calc(5 / 3 * ${radius[5]})`;

/** A send button with nothing to send, or one that takes no press. */
const QUIET = ":is(:disabled, [aria-disabled=true])";

/** The styles of a composer and its parts. */
const styles = style.create({
    composer: {
        width: "100%",
        minWidth: 0,
    },
    // stand the header over the text, the footer below it, and addons beside it
    frame: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
        gridTemplateAreas: '"header header header" "start text end" "footer footer footer"',
        alignItems: "end",
        minWidth: 0,
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: {
            default: color.border,
            ":has([data-slot=composer-input]:focus)": color.ring,
        },
        color: color.foreground,
        cursor: { default: "text", ":is([data-disabled])": "not-allowed" },
        opacity: { default: 1, ":is([data-disabled])": 0.5 },
        transitionProperty: "border-color",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    input: {
        gridArea: "text",
        alignSelf: "center",
        boxSizing: "border-box",
        width: "100%",
        minWidth: 0,
        // stand a small row tall in a bare frame, as a line of text
        minHeight: { default: size[2], ":is([data-variant=plain] > *)": size[1] },
        maxHeight: TALLEST,
        paddingBlock: {
            default: `calc((${size[2]} - 1lh) / 2)`,
            ":is([data-variant=plain] > *)": `calc((${size[1]} - 1lh) / 2)`,
        },
        paddingInline: { default: space[2], ":is([data-variant=plain] > *)": 0 },
        color: "inherit",
        fontFamily: "inherit",
        // write in the frame's size where it is smaller
        fontSize: { default: null, ":is([data-size=sm] > *)": "inherit" },
        overflowY: "auto",
    },
    // drop the page's line margin, and write in the composer's size
    editor: {
        marginInline: 0,
        paddingInline: 0,
        fontSize: "inherit",
        lineHeight: "inherit",
    },
    header: {
        gridArea: "header",
        display: { default: "flex", ":empty": "none" },
        flexWrap: "wrap",
        alignItems: "flex-start",
        gap: space[2],
        minWidth: 0,
        marginBlockEnd: space[2],
        cursor: "default",
    },
    footer: {
        gridArea: "footer",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
        marginBlockStart: space[1],
        cursor: "default",
    },
    // stand a row tall, so its parts center on the text's line
    addon: {
        display: "flex",
        alignItems: "center",
        minHeight: { default: size[2], ":is([data-variant=plain] > *)": size[1] },
        gap: space[1],
        cursor: "default",
    },
    start: { gridArea: "start" },
    end: { gridArea: "end" },
    submit: {
        // quiet a send with nothing to send to a neutral fill, instead of a faded accent
        backgroundColor: {
            default: swatch.accentSolid,
            [QUIET]: `color-mix(in oklab, ${color.foreground} 10%, transparent)`,
        },
        color: { default: swatch.accentLabel, [QUIET]: color.mutedForeground },
        opacity: 1,
        // show a bare frame's send only while the person writes in it
        display: {
            default: "inline-flex",
            ":is([data-variant=plain]:not(:focus-within) *)": "none",
        },
        marginInlineStart: "auto",
        transitionProperty: "opacity, background-color, transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
});

/** The room and corners of each size. */
const sizes = style.create({
    default: {
        padding: space[2],
        borderRadius: CORNER,
    },
    sm: {
        padding: space[1],
        borderRadius: radius[4],
    },
});

/** The surface of each frame. */
const frames = style.create({
    raised: {
        boxShadow: shadow.raised,
    },
    muted: {
        borderColor: {
            default: "transparent",
            ":has([data-slot=composer-input]:focus)": color.ring,
        },
        backgroundColor: color.muted,
    },
    outline: {
        backgroundColor: "transparent",
    },
    // draw no frame, so the text sits on what is under it
    plain: {
        borderColor: "transparent",
        backgroundColor: "transparent",
        padding: 0,
    },
});

/** How a composer is sent by the keys: Enter, Enter with the command key, or not at all. */
export type ComposerSubmitMode = "enter" | "ctrlEnter" | "none";

/** How a composer is sent and stopped, which any text in it uses. */
export class ComposerState {
    /** The composer's form. */
    form: HTMLFormElement | undefined;
    /** The composer's text area. */
    input: HTMLTextAreaElement | undefined;
    /** The mention list its @ searches show, undefined without one. */
    #mention:
        | { readonly state: ComposerMentionState; readonly direction: () => Direction }
        | undefined;
    /** The composer's properties. */
    readonly #properties: RenderProperties<ComposerAttributes, typeof COMPOSER_PROPERTIES>;
    /** The page's actions, whose submit sends by its keys. */
    readonly #actions: ActionRegistry;

    /** Follow a composer's properties, sent by the page's submit keys. */
    constructor(
        properties: RenderProperties<ComposerAttributes, typeof COMPOSER_PROPERTIES>,
        actions: ActionRegistry,
    ) {
        // start without its form, its text or a mention list, which mount after it
        this.#properties = properties;
        this.#actions = actions;
        this.form = undefined;
        this.input = undefined;
        this.#mention = undefined;
    }

    /** Show a mention list for the @ searches of its text until the list unmounts. */
    mention(mention: ComposerMentionState, direction: () => Direction): void {
        this.#mention = { state: mention, direction };
        onCleanup(() => {
            if (this.#mention?.state === mention) {
                this.#mention = undefined;
            }
        });
    }

    /** Read the @ search before the caret of its text, for its mention list. */
    read(input: HTMLTextAreaElement): void {
        this.#mention?.state.read(input);
    }

    /** Close its mention list, as the text loses the focus. */
    leave(): void {
        this.#mention?.state.typeahead.close();
    }

    /** Read how the keys send it. */
    submitMode(): ComposerSubmitMode {
        return this.#properties.submitMode ?? "enter";
    }

    /** Report whether an answer is under way. */
    isBusy(): boolean {
        return this.#properties.busy === true;
    }

    /** Report whether it takes nothing. */
    isDisabled(): boolean {
        return this.#properties.disabled;
    }

    /** Send what is written, unless its button is disabled, as a form's own Enter does. */
    submit(): void {
        const button = this.form?.querySelector<HTMLButtonElement>("button[type=submit]");
        if (button?.disabled !== true) {
            this.form?.requestSubmit();
        }
    }

    /** Stop the answer under way. */
    stop(): void {
        this.#properties.onStop?.();
    }

    /** Send or stop by a key pressed in its text, a text area or any editor. */
    press(event: KeyboardEvent): void {
        // leave the keys to an open mention list first
        const mention = this.#mention;
        if (mention !== undefined && mention.state.typeahead.press(event, mention.direction())) {
            return;
        }

        // read whether Enter is pressed, and what with
        const isTouch = event.view?.matchMedia(TOUCH).matches === true;
        const isHeld = event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;
        const isEnter = event.key === "Enter" && !event.isComposing && !event.defaultPrevented;
        const keys = this.#actions.shortcut(submit);
        const isSubmit =
            keys !== undefined &&
            this.#actions.keyboard().matches(keys, event) &&
            !event.isComposing &&
            !event.defaultPrevented;
        const mode = this.submitMode();
        const isSent =
            (mode === "enter" && isEnter && !isHeld && !isTouch) || (mode !== "none" && isSubmit);

        // send by Enter alone or the submit keys, as the composer is sent
        if (isSent) {
            event.preventDefault();
            this.submit();
        }
        // keep a text area from sending where no key does
        else if (isSubmit) {
            event.preventDefault();
        }
        // stop the answer under way by Escape
        else if (event.key === "Escape" && this.isBusy() && !event.defaultPrevented) {
            event.preventDefault();
            this.stop();
        }
    }
}

/** The nearest composer, null outside one. */
const ComposerContext = createContext<ComposerState | null>(null);

/** The properties of an element of a composer, the native element's attributes included. */
export type ComposerElementProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class"> &
    ElementProperties;

/** The properties people change in a composer's controls and inspector. */
const COMPOSER_PROPERTIES = {
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(t`Accepts no messages, like an archived channel.`)
        .default(false),
};

/** The properties of a composer besides its declared ones: its form attributes and handlers. */
export type ComposerAttributes = Omit<
    JSX.FormHTMLAttributes<HTMLFormElement>,
    "class" | "onSubmit"
> &
    ElementProperties & {
        /** Send what is written. */
        readonly onSubmit?: (event: SubmitEvent) => void;
        /** How the keys send it, by Enter alone by default. */
        readonly submitMode?: ComposerSubmitMode;
        /** Whether an answer is under way, which the button stops in place of sending. */
        readonly busy?: boolean;
        /** Stop the answer under way. */
        readonly onStop?: () => void;
    };

/** Render the box a message is written in, as a form around its parts. */
export const Composer = defineComponent({
    name: "composer",
    properties: COMPOSER_PROPERTIES,
    render(
        properties: RenderProperties<ComposerAttributes, typeof COMPOSER_PROPERTIES>,
    ): JSX.Element {
        // send by the form, so its fields, drafts and errors work as any other's
        const composer = new ComposerState(properties, useActions());
        const rest = omit(properties, "onSubmit", "submitMode", "busy", "onStop", "disabled");

        return (
            <ComposerContext value={composer}>
                {renderElement("form", "composer", rest, styles.composer, {
                    ref: (form: HTMLFormElement) => (composer.form = form),
                    get "data-busy"() {
                        return properties.busy === true ? "" : undefined;
                    },
                    get "data-disabled"() {
                        return properties.disabled ? "" : undefined;
                    },
                    onSubmit: (event: SubmitEvent) => {
                        event.preventDefault();
                        if (!composer.isDisabled()) {
                            properties.onSubmit?.(event);
                        }
                    },
                })}
            </ComposerContext>
        );
    },
});

/** The properties of a composer, the native form's attributes included. */
export type ComposerProperties = ComponentProperties<typeof Composer>;

/** The properties people change in a composer frame's controls and inspector. */
const COMPOSER_FRAME_PROPERTIES = {
    variant: field
        .enum({
            raised: { title: t.context("option")`Raised` },
            muted: { title: t.context("option")`Muted` },
            outline: { title: t.context("option")`Outline` },
            plain: { title: t.context("option")`Plain` },
        })
        .labeled(t.context("label")`variant`)
        .described(
            t`Whether the frame is raised from the page, filled, drawn by its edge, or bare.`,
        )
        .default("raised"),
    size: field
        .enum({
            default: { title: t.context("option")`Default` },
            sm: { title: t.context("option")`Small` },
        })
        .labeled(t.context("label")`size`)
        .described(t`A chat's size, or smaller for a comment.`)
        .default("default"),
};

/** Render the frame of a composer around its parts, whose free room goes to the text. */
export const ComposerFrame = defineComponent({
    name: "composerFrame",
    properties: COMPOSER_FRAME_PROPERTIES,
    render(
        properties: RenderProperties<ComposerElementProperties, typeof COMPOSER_FRAME_PROPERTIES>,
    ): JSX.Element {
        // lay the parts out, and focus the text by a press between them
        const composer = useComposer();
        const rest = omit(properties, "variant", "size");

        return renderElement(
            "div",
            "composer-frame",
            rest,
            () => [
                text.sm,
                styles.frame,
                sizes[properties.size],
                properties.variant === "raised" && surface.card,
                frames[properties.variant],
            ],
            {
                get "data-size"() {
                    return properties.size;
                },
                get "data-variant"() {
                    return properties.variant;
                },
                get "data-disabled"() {
                    return composer.isDisabled() ? "" : undefined;
                },
                onPointerDown: (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
                    // write by a press between the parts
                    const { currentTarget, target } = event;
                    const isFree =
                        target === currentTarget ||
                        (target instanceof HTMLElement &&
                            target.dataset["slot"] === "composer-footer");
                    if (isFree) {
                        event.preventDefault();
                        currentTarget
                            .querySelector<HTMLElement>("[data-slot=composer-input]")
                            ?.focus();
                    }
                },
            },
        );
    },
});

/** The properties of a composer's frame, its native attributes included. */
export type ComposerFrameProperties = ComponentProperties<typeof ComposerFrame>;

/** Render the text of a composer, which Enter sends and Shift with Enter breaks. */
export function ComposerInput(properties: TextareaProperties): JSX.Element {
    // send and stop by its keys, whichever element it renders
    const composer = useComposer();
    const locale = useLocale();

    return (
        <Textarea
            variant="plain"
            data-slot="composer-input"
            rows={1}
            aria-label={locale().render(t.context("label")`Message`)}
            disabled={composer.isDisabled()}
            {...mergeProperties(
                {
                    ref: (element: HTMLTextAreaElement) => (composer.input = element),
                    onKeyDown: (event: KeyboardEvent) => composer.press(event),
                    onInput: (
                        event: InputEvent & { readonly currentTarget: HTMLTextAreaElement },
                    ) => composer.read(event.currentTarget),
                    onKeyUp: (
                        event: KeyboardEvent & { readonly currentTarget: HTMLTextAreaElement },
                    ) => composer.read(event.currentTarget),
                    onPointerUp: (
                        event: PointerEvent & { readonly currentTarget: HTMLTextAreaElement },
                    ) => composer.read(event.currentTarget),
                    onBlur: () => composer.leave(),
                },
                properties,
            )}
            xstyle={[text.base, styles.input, properties.xstyle]}
        />
    );
}

/** The properties of a composer's rich text. */
export interface ComposerTextProperties {
    /** The text it edits. */
    readonly text: TextBuffer;
    /** The label of the text. */
    readonly "aria-label": string;
    /** The placeholder of an empty text. */
    readonly placeholder: string;
    /** Whether it takes the focus once shown. */
    readonly autofocus?: boolean;
    /** The menus of the text. */
    readonly children?: JSX.Element;
}

/** Render the rich text of a composer. */
export function ComposerText(properties: ComposerTextProperties): JSX.Element {
    // send on Enter
    const composer = useComposer();

    return (
        <div {...style.attrs(text.base, styles.input)} onKeyDown={(event) => composer.press(event)}>
            {/* Apart from the page's editors */}
            <TextEditorGroupContext value={null}>
                <TextEditor text={properties.text} kinds={[]} marks={TEXT_EDITOR_MARKS}>
                    {/* Text */}
                    <TextEditorContent
                        data-slot="composer-input"
                        aria-label={properties["aria-label"]}
                        placeholder={properties.placeholder}
                        autofocus={properties.autofocus === true}
                        readonly={composer.isDisabled()}
                        xstyle={styles.editor}
                    />

                    {/* Menus */}
                    {properties.children}
                </TextEditor>
            </TextEditorGroupContext>
        </div>
    );
}

/** Render what stands over the text of a composer, such as what it answers and its files. */
export function ComposerHeader(properties: ComposerElementProperties): JSX.Element {
    return renderElement("div", "composer-header", properties, styles.header);
}

/** Render what stands below the text of a composer, such as its buttons. */
export function ComposerFooter(properties: ComposerElementProperties): JSX.Element {
    return renderElement("div", "composer-footer", properties, styles.footer);
}

/** The properties people change in a composer addon's controls and inspector. */
const COMPOSER_ADDON_PROPERTIES = {
    align: field
        .enum({
            "inline-start": { title: t.context("option")`Start` },
            "inline-end": { title: t.context("option")`End` },
        })
        .labeled(t.context("label")`align`)
        .described(t`The side of the text it stands at.`)
        .default("inline-end"),
};

/** Render what stands beside the text of a composer, as in one that takes one row. */
export const ComposerAddon = defineComponent({
    name: "composerAddon",
    properties: COMPOSER_ADDON_PROPERTIES,
    render(
        properties: RenderProperties<ComposerElementProperties, typeof COMPOSER_ADDON_PROPERTIES>,
    ): JSX.Element {
        const rest = omit(properties, "align");
        const isStart = (): boolean => properties.align === "inline-start";

        return renderElement(
            "div",
            "composer-addon",
            rest,
            () => [styles.addon, isStart() ? styles.start : styles.end],
            {
                get "data-align"() {
                    return properties.align;
                },
            },
        );
    },
});

/** The properties of what stands beside a composer's text, its native attributes included. */
export type ComposerAddonProperties = ComponentProperties<typeof ComposerAddon>;

/** Render the button that sends a composer, or stops the answer under way. */
export function ComposerSubmit(properties: ButtonProperties): JSX.Element {
    // send or stop
    const composer = useComposer();
    const locale = useLocale();
    const label = (): string =>
        composer.isBusy()
            ? locale().render(t.context("action")`Stop`)
            : locale().render(t.context("action")`Send`);

    return (
        <Button
            isIconOnly
            data-slot="composer-submit"
            type={composer.isBusy() ? "button" : "submit"}

            shape="round"
            aria-label={label()}
            disabled={composer.isDisabled()}
            {...mergeProperties(
                { onClick: () => (composer.isBusy() ? composer.stop() : undefined) },
                properties,
            )}
            xstyle={[state.hoverFill, styles.submit, properties.xstyle]}
        >
            {contentOr(properties, () => (
                <Icon icon={composer.isBusy() ? "square" : "arrow-up"} />
            ))}
        </Button>
    );
}

/** Read the nearest composer, refusing a part outside one. */
export function useComposer(): ComposerState {
    const composer = useContext(ComposerContext);
    if (composer === null) {
        throw new TypeError("a composer part needs a composer around it");
    }

    return composer;
}
