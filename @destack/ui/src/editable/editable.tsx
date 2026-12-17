import { isFocusFree } from "@destack/view/primitives/focus";
import { Input } from "../input/index.ts";
import { field } from "@destack/object";
import { present } from "@destack/schema";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { color, radius, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createControllableSignal,
    createSignal,
    flush,
    type JSX,
    merge,
    omit,
    onSettled,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { type FieldState, readText, useFieldState, useFieldValue } from "../field/state.ts";
import { Icon } from "../icon/index.ts";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    renderElement,
} from "../render/index.ts";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** How a text is changed and kept where its owner does not say. */
const DEFAULTS = { activationMode: "click", submitMode: "both" } as const;

/** The properties people change in an editable text's controls and inspector. */
const EDITABLE_PROPERTIES = {
    placeholder: Input.properties.placeholder,
    disabled: field
        .boolean()
        .labeled(t.context("label")`disabled`)
        .described(
            t`Refuses changes where the text cannot change now, as its field does when absent.`,
        )
        .optional(),
    readOnly: field
        .boolean()
        .labeled(t.context("label")`read only`)
        .described(t`Shows the text, which a person cannot change.`)
        .default(false),
};

/** The styles of a text changed in place and its parts. */
const styles = style.create({
    editable: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        minWidth: 0,
    },
    // take the same room read and written, whatever the text around it is
    text: {
        boxSizing: "border-box",
        minWidth: 0,
        margin: 0,
        marginInline: `calc(-1 * ${space[1]})`,
        paddingInline: space[1],
        paddingBlock: 0,
        borderWidth: 0,
        borderRadius: radius[2],
        backgroundColor: "transparent",
        color: "inherit",
        fontFamily: "inherit",
        fontSize: "inherit",
        fontWeight: "inherit",
        lineHeight: "inherit",
        letterSpacing: "inherit",
        textAlign: "inherit",
        overflowWrap: "anywhere",
    },
    preview: {
        whiteSpace: "pre",
        overflow: "hidden",
        textOverflow: "ellipsis",
        cursor: { default: "text", ":is([data-disabled])": "default" },
        backgroundColor: {
            default: "transparent",
            ":hover": { default: "transparent", [media.hover]: color.hover },
            ":is([data-disabled]):hover": "transparent",
        },
        minHeight: "1lh",
    },
    // wrap a text with lines as it breaks them
    lines: {
        whiteSpace: "pre-wrap",
        overflow: "visible",
    },
    empty: {
        color: color.mutedForeground,
    },
    input: {
        width: "100%",
        outlineStyle: "none",
        backgroundColor: color.muted,
        resize: "none",
        fieldSizing: "content",
        maxWidth: "100%",
    },
    line: {
        minWidth: "4ch",
        width: "auto",
    },
});

/** The properties of an element of a text changed in place, the native attributes included. */
export type EditableElementProperties<Target extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties of an editable text besides its declared ones: its text, modes and form. */
export type EditableAttributes = EditableElementProperties & {
    /** Whether the text has lines, which Enter breaks and the command key with Enter keeps. */
    readonly multiline?: boolean;
    /** The text. */
    readonly value?: string;
    /** The text at first while uncontrolled, none by default. */
    readonly defaultValue?: string;
    /** Handle the text as it is typed. */
    readonly onValueChange?: (value: string) => void;
    /** Commit the text a person submits, and settle once the write settles. */
    readonly onValueCommitted?: (value: string) => Promise<void> | void;
    /** Handle the text as it was, as a person leaves the change. */
    readonly onValueReverted?: (value: string) => void;
    /** Whether the text is being changed. */
    readonly edit?: boolean;
    /** Whether the text is being changed at first while uncontrolled. */
    readonly defaultEdit?: boolean;
    /** Handle the change beginning and ending. */
    readonly onEditChange?: (isEdited: boolean) => void;
    /** What begins the change: a press by default, two, or only the owner's button. */
    readonly activationMode?: "click" | "dblclick" | "none";
    /** What keeps the change: Enter, leaving it, both by default, or only the owner's button. */
    readonly submitMode?: "enter" | "blur" | "both" | "none";
    /** The element that takes the focus as Enter keeps the change, the text as read by default. */
    readonly finalFocus?: () => HTMLElement | undefined;
    /** Whether the text is selected as the change begins, as it is by default. */
    readonly selectOnFocus?: boolean;
    /** The most characters it has, any number by default. */
    readonly maxLength?: number;
    /** Whether an empty text is put back as it was, as a title's is. */
    readonly required?: boolean;
    /** The form field name it submits its text under. */
    readonly name?: string;
    /** The id of the form it belongs to, its ancestor form by default. */
    readonly form?: string;
};

/** A text a person types or submits, and the committed text it began from. */
interface EditableDraft {
    /** The text typed or submitted. */
    readonly text: string;
    /** The committed text when the change began. */
    readonly from: string;
}

/** A text and whether it is being changed. */
export class EditableState {
    /** The text. */
    readonly value: Accessor<string>;
    /** Whether the text is being changed. */
    readonly isEdited: Accessor<boolean>;
    /** The field around it, null outside one. */
    readonly field: FieldState | null;
    /** The properties. */
    readonly properties: RenderProperties<EditableAttributes, typeof EDITABLE_PROPERTIES>;
    /** The element around it. */
    element: HTMLElement | undefined;
    /** The committed text: the owner's value, or the control's while uncontrolled. */
    readonly #committed: Accessor<string>;
    /** Set the committed text while uncontrolled. */
    readonly #setCommitted: (value: string) => void;
    /** Set whether the text is being changed. */
    readonly #setEdited: (isEdited: boolean) => void;
    /** The text typed, or the text submitted until the committed text changes. */
    readonly #draft: Accessor<EditableDraft | undefined>;
    /** Set the text typed or submitted. */
    readonly #setDraft: (draft: EditableDraft | undefined) => void;
    /** The text before the change. */
    #before = "";
    /** Whether the next text shown starts the change it mounted with. */
    #isMounting: boolean;

    /** Follow a text. */
    constructor(
        properties: RenderProperties<EditableAttributes, typeof EDITABLE_PROPERTIES>,
        fieldState: FieldState | null,
    ) {
        // follow the controlled or uncontrolled text, and the draft over it
        const [committed, setCommitted] = createControllableSignal<string>({
            isControlled: () => "value" in properties,
            value: () => properties.value ?? "",
            defaultValue: untrack(() => properties.defaultValue) ?? "",
        });
        const [draft, setDraft] = createSignal<EditableDraft | undefined>(undefined, {
            ownedWrite: true,
        });
        const [isEdited, setEdited] = createControllableSignal<boolean>({
            isControlled: () => "edit" in properties,
            value: () => properties.edit === true,
            defaultValue: untrack(() => properties.defaultEdit) === true,
            onChange: (next) => properties.onEditChange?.(next),
        });
        // show the draft while edited, or after submit until the committed text changes
        this.value = () => {
            const shown = draft();
            const isShown = shown !== undefined && (isEdited() || committed() === shown.from);

            return isShown ? shown.text : committed();
        };
        this.isEdited = isEdited;
        this.properties = properties;
        this.field = fieldState;
        this.#committed = committed;
        this.#setCommitted = setCommitted;
        this.#draft = draft;
        this.#setDraft = setDraft;
        this.#setEdited = setEdited;
        this.#isMounting = untrack(isEdited);
    }

    /** Report whether it refuses the person, by its own value or its field's. */
    isDisabled(): boolean {
        return this.properties.disabled === true || this.field?.isDisabled() === true;
    }

    /** Report whether a person changes it. */
    isEditable(): boolean {
        return !this.isDisabled() && !this.properties.readOnly;
    }

    /** Begin the change. */
    begin(): void {
        if (this.isEditable() && !this.isEdited()) {
            this.remember();
            this.#setEdited(true);
            flush();
        }
    }

    /** Type text. */
    type(text: string): void {
        this.#setDraft({ text, from: this.#before });
        this.properties.onValueChange?.(text);
        flush();
    }

    /** Remember the text a change begins with, also where the owner begins it. */
    remember(): void {
        const committed = untrack(this.#committed);
        this.#before = committed;
        this.#setDraft({ text: committed, from: committed });
    }

    /** Commit the change, or put back a required text left empty. */
    submit(): void {
        // end it once
        if (!this.isEdited()) {
            return;
        }
        const text = this.value();

        // put back an empty required text
        if (this.properties.required === true && text.trim() === "") {
            this.cancel();
        }
        // commit a changed text, and show the text until the owner's write settles
        else if (text !== this.#before) {
            const submitted = untrack(this.#draft);
            this.#setEdited(false);
            this.#setCommitted(text);
            const settled = this.properties.onValueCommitted?.(text);
            Promise.resolve(settled).then(
                () => this.#settle(submitted),
                (error: unknown) => {
                    this.#settle(submitted);
                    globalThis.reportError(error);
                },
            );
            flush();
        }
        // end an unchanged one
        else {
            this.#setEdited(false);
            this.#setDraft(undefined);
            flush();
        }
    }

    /** Leave the change, and put the text back. */
    cancel(): void {
        if (this.isEdited()) {
            // tell the owner that the typed text is undone
            const isTyped = untrack(this.value) !== this.#before;
            this.#setEdited(false);
            this.#setDraft(undefined);
            if (isTyped) {
                this.properties.onValueChange?.(this.#before);
            }
            this.properties.onValueReverted?.(this.#before);
            flush();
        }
    }

    /** Clear a submitted draft once its write settles, unless another draft began. */
    #settle(submitted: EditableDraft | undefined): void {
        if (untrack(this.#draft) === submitted) {
            this.#setDraft(undefined);
        }
    }

    /** Focus the text being changed, where the change it mounts with leaves a typed field alone. */
    focusText(text: HTMLElement): boolean {
        // leave a person's focus to a change they did not begin
        const isMounting = this.#isMounting;
        this.#isMounting = false;
        if (isMounting && !isFocusFree(text)) {
            return false;
        }
        text.focus();

        return true;
    }

    /** Focus the text as it is read. */
    focus(): void {
        this.element?.querySelector<HTMLElement>("[data-slot=editable-preview]")?.focus();
    }
}

/** The nearest text changed in place, null outside one. */
const EditableContext = createContext<EditableState | null>(null);

/** Read the nearest text changed in place, refusing a part outside one. */
export function useEditable(): EditableState {
    const editable = useContext(EditableContext);
    if (editable === null) {
        throw new TypeError("an editable part needs an editable around it");
    }

    return editable;
}

/** Render a text a person changes where it stands. */
export const Editable = defineComponent({
    name: "editable",
    properties: EDITABLE_PROPERTIES,
    render(given: RenderProperties<EditableAttributes, typeof EDITABLE_PROPERTIES>): JSX.Element {
        // edit the value of the field's form
        const bound = useFieldValue(given, {
            value: "value",
            change: "onValueChange",
            read: readText,
        });
        const properties = merge(DEFAULTS, bound);
        const editable = new EditableState(properties, useFieldState());
        const rest = omit(
            properties,
            "value",
            "defaultValue",
            "onValueChange",
            "onValueCommitted",
            "onValueReverted",
            "edit",
            "defaultEdit",
            "onEditChange",
            "activationMode",
            "submitMode",
            "finalFocus",
            "selectOnFocus",
            "multiline",
            "placeholder",
            "maxLength",
            "required",
            "disabled",
            "readOnly",
            "name",
            "form",
            "children",
        );

        return (
            <EditableContext value={editable}>
                {renderElement("div", "editable", rest, styles.editable, {
                    ref: (element: HTMLElement) => (editable.element = element),
                    get "data-editing"() {
                        return editable.isEdited() ? "" : undefined;
                    },
                    get "data-disabled"() {
                        return editable.isDisabled() ? "" : undefined;
                    },
                    get "data-readonly"() {
                        return properties.readOnly ? "" : undefined;
                    },
                    get children() {
                        return (
                            <>
                                {contentOr(properties, () => (
                                    <>
                                        <EditablePreview />
                                        <EditableInput />
                                    </>
                                ))}
                                <Show when={properties.name}>
                                    <input
                                        type="hidden"
                                        name={properties.name}
                                        form={properties.form}
                                        value={editable.value()}
                                    />
                                </Show>
                            </>
                        );
                    },
                })}
            </EditableContext>
        );
    },
});

/** The properties of an editable text, its text, modes and form included. */
export type EditableProperties = ComponentProperties<typeof Editable>;

/** Render the text as it is read, which a press or Enter begins to change. */
export function EditablePreview(
    properties: EditableElementProperties<HTMLSpanElement>,
): JSX.Element {
    // show the placeholder while it is empty
    const editable = useEditable();
    const locale = useLocale();
    const isActivated = (): boolean =>
        editable.isEditable() && editable.properties.activationMode !== "none";

    return (
        <Show when={!editable.isEdited()}>
            {renderElement(
                "span",
                "editable-preview",
                properties,
                () => [
                    state.focus,
                    styles.text,
                    styles.preview,
                    editable.properties.multiline === true && styles.lines,
                    transition.hover,
                    editable.value() === "" && styles.empty,
                ],
                {
                    get role() {
                        return isActivated() ? ("button" as const) : undefined;
                    },
                    get tabindex() {
                        return isActivated() ? 0 : undefined;
                    },
                    get "aria-description"() {
                        return isActivated() ? locale().render(t`Press Enter to edit`) : undefined;
                    },
                    get "data-disabled"() {
                        return editable.isEditable() ? undefined : "";
                    },
                    onClick: ({
                        currentTarget,
                    }: Event & { readonly currentTarget: HTMLElement }) => {
                        // leave a press that selects text
                        const selection = currentTarget.ownerDocument.getSelection();
                        const isSelecting = selection?.isCollapsed === false;
                        if (editable.properties.activationMode === "click" && !isSelecting) {
                            editable.begin();
                        }
                    },
                    onDblClick: () => {
                        if (editable.properties.activationMode === "dblclick") {
                            editable.begin();
                        }
                    },
                    onKeyDown: (event: KeyboardEvent) => {
                        const isBegun = event.key === "Enter" || event.key === "F2";
                        if (isBegun && isActivated() && event.target === event.currentTarget) {
                            event.preventDefault();
                            editable.begin();
                        }
                    },
                    get children() {
                        return contentOr(properties, () =>
                            editable.value() === ""
                                ? (editable.properties.placeholder ?? "")
                                : editable.value(),
                        );
                    },
                },
            )}
        </Show>
    );
}

/** The properties of the text as it is written, the native element's attributes included. */
export type EditableInputProperties = Omit<
    JSX.InputHTMLAttributes<HTMLInputElement> & JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
    "class" | "value" | "onInput" | "ref" | "onKeyDown" | "onBlur"
> &
    ElementProperties;

/** Render the text as it is written, selected whole. */
export function EditableInput(properties: EditableInputProperties): JSX.Element {
    const editable = useEditable();

    return (
        <Show when={editable.isEdited()}>
            <EditableText {...properties} />
        </Show>
    );
}

/** Render the text while it is changed, kept by Enter or leaving it, left by Escape. */
function EditableText(properties: EditableInputProperties): JSX.Element {
    // focus and select the text once it settles
    const editable = useEditable();
    const locale = useLocale();
    editable.remember();
    type Text = HTMLInputElement | HTMLTextAreaElement;
    let text: Text | undefined;
    const take = (element: Text): void => {
        text = element;
    };
    onSettled(() => {
        const element = present(text, "the editable's text");
        const isFocused = editable.focusText(element);
        if (isFocused && editable.properties.selectOnFocus !== false) {
            element.select();
        }
    });
    const press = (event: KeyboardEvent): void => {
        // break a line by Enter in a text with lines
        const isHeld = event.metaKey || event.ctrlKey;
        const isEnter = event.key === "Enter" && !event.isComposing;
        const isKept = editable.properties.multiline === true ? isHeld : !event.shiftKey;
        const mode = editable.properties.submitMode;
        if (isEnter && isKept && (mode === "enter" || mode === "both")) {
            event.preventDefault();
            editable.submit();

            // focus the owner's element, else the text
            const final = editable.properties.finalFocus?.();
            if (final === undefined) {
                editable.focus();
            } else {
                final.focus();
            }
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            editable.cancel();
            editable.focus();
        }
    };
    const leave = (event: FocusEvent): void => {
        // stay while the focus goes to a button beside it
        const { relatedTarget } = event;
        const isInside =
            relatedTarget instanceof Node && editable.element?.contains(relatedTarget) === true;
        const mode = editable.properties.submitMode;
        if (!isInside && (mode === "blur" || mode === "both")) {
            editable.submit();
        }
    };
    const rest = omit(properties, "xstyle", "style");
    const shared = {
        ...editable.field?.attributes(),
        "data-slot": "editable-input",
        get "aria-label"() {
            return editable.field === null ? locale().render(t.context("label")`Text`) : undefined;
        },
        get placeholder() {
            return editable.properties.placeholder;
        },
        get maxlength() {
            return editable.properties.maxLength;
        },
        get value() {
            return editable.value();
        },
    };

    return (
        <Show
            when={editable.properties.multiline === true}
            fallback={
                <input
                    {...shared}
                    {...rest}
                    ref={take}
                    onInput={(event) => editable.type(event.currentTarget.value)}
                    onKeyDown={press}
                    onBlur={leave}
                    {...style.attributes(
                        [state.typed, styles.text, styles.input, styles.line, properties.xstyle],
                        properties.style,
                    )}
                />
            }
        >
            <textarea
                {...shared}
                {...rest}
                rows={1}
                ref={take}
                onInput={(event) => editable.type(event.currentTarget.value)}
                onKeyDown={press}
                onBlur={leave}
                {...style.attributes(
                    [state.typed, styles.text, styles.input, properties.xstyle],
                    properties.style,
                )}
            />
        </Show>
    );
}

/** Render the button that begins the change, gone while it goes on. */
export function EditableTrigger(properties: ButtonProperties): JSX.Element {
    const editable = useEditable();
    const locale = useLocale();

    return (
        <Show when={!editable.isEdited() && editable.isEditable()}>
            <Button
                isIconOnly
                data-slot="editable-trigger"
                variant="ghost"
                size="sm"
                aria-label={locale().render(t.context("action")`Edit`)}
                {...mergeProperties({ onClick: () => editable.begin() }, properties)}
            >
                {contentOr(properties, () => (
                    <Icon icon="pencil" />
                ))}
            </Button>
        </Show>
    );
}

/** Render the button that keeps the change, there while it goes on. */
export function EditableSubmit(properties: ButtonProperties): JSX.Element {
    const editable = useEditable();
    const locale = useLocale();

    return (
        <Show when={editable.isEdited()}>
            <Button
                isIconOnly
                data-slot="editable-submit"
                size="sm"
                aria-label={locale().render(t.context("action")`Save`)}
                {...mergeProperties(
                    {
                        onClick: () => {
                            editable.submit();
                            editable.focus();
                        },
                    },
                    properties,
                )}
            >
                {contentOr(properties, () => (
                    <Icon icon="check" />
                ))}
            </Button>
        </Show>
    );
}

/** Render the button that leaves the change, there while it goes on. */
export function EditableCancel(properties: ButtonProperties): JSX.Element {
    const editable = useEditable();
    const locale = useLocale();

    return (
        <Show when={editable.isEdited()}>
            <Button
                isIconOnly
                data-slot="editable-cancel"
                variant="ghost"
                size="sm"
                aria-label={locale().render(t.context("action")`Cancel`)}
                {...mergeProperties(
                    {
                        onClick: () => {
                            editable.cancel();
                            editable.focus();
                        },
                    },
                    properties,
                )}
            >
                {contentOr(properties, () => (
                    <Icon icon="x" />
                ))}
            </Button>
        </Show>
    );
}
