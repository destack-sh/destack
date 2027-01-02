import {
    type Field,
    file,
    LocalTextBuffer,
    ObjectFile,
    type TextBuffer,
    type ObjectRow,
    type ObjectType,
    TextSchema,
    TITLE_LINE,
} from "@destack/object";
import { type JsonValue, present, schema } from "@destack/schema";
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    onCleanup,
    onSettled,
    Show,
    untrack,
    useActions,
    useAppearance,
    useEnvironment,
    useLocale,
    useObject,
} from "@destack/view";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { isFocusFree } from "@destack/view/primitives/focus";
import { debounce } from "@destack/view/primitives/scheduled";
import { direction } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";
import { ObjectTitle, useTitleReference } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { TextEditor, TextEditorContent, useTextEditor } from "../text-editor/index.ts";
import { headerMarker } from "../header/marker.stylex.ts";
import { titleMarker } from "./marker.stylex.ts";
import { useWritable } from "./writable.ts";
import { LineText } from "../line-text/index.ts";

/** How long typing pauses before a title writes, past the ~200 ms between keys of steady typing. */
const TITLE_PAUSE = 500;

/** The styles of an object's title. */
const styles = style.create({
    // gray a title that reads untitled, as an empty value's placeholder is
    untitled: {
        color: color.mutedForeground,
    },

    // lay the drawn title over the editor, each hiding the other as the focus moves
    title: {
        display: "grid",
        isolation: "isolate",
    },
    // wrap the title on a page and cut it in a header alone, so without `truncate`
    drawn: {
        gridArea: "1 / 1",
        zIndex: 1,
        minWidth: 0,
        cursor: "text",
        userSelect: "text",
        whiteSpace: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "pre",
        },
        overflow: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "hidden",
        },
        textOverflow: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "ellipsis",
        },
        visibility: {
            default: "visible",
            [style.when.ancestor(":focus-within", titleMarker)]: "hidden",
        },
    },
    under: {
        gridArea: "1 / 1",
        minWidth: 0,
        opacity: { default: 0, ":focus-within": 1 },
    },

    // write the title in its heading's type, on one line within a header
    content: {
        // end a long line in "…" until the person edits it, as a clamp reaches into its paragraph
        display: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: {
                default: "-webkit-box",
                ":focus": "block",
            },
        },
        WebkitBoxOrient: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "vertical",
        },
        WebkitLineClamp: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: {
                default: 1,
                ":focus": "none",
            },
        },
        whiteSpace: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: {
                default: "pre-wrap",
                ":focus": "pre",
            },
        },
        overflow: {
            default: null,
            [style.when.ancestor("[data-slot=header]", headerMarker)]: "hidden",
        },
        fontFamily: "inherit",
        fontSize: "inherit",
        fontWeight: "inherit",
        lineHeight: "inherit",
        letterSpacing: "inherit",
    },

    // rename on one line, over what opens the row
    renamed: {
        position: "relative",
        zIndex: 2,
        whiteSpace: "pre",
        overflow: "hidden",
        cursor: "text",
    },
});

/** The properties of an object's title input. */
export interface ObjectTitleInputProperties {
    /** The object's type, whose presentation says which field titles it. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** Whether it takes the focus once shown, unless a field has it, as a new page's title does. */
    readonly autofocus?: boolean;
    /** The text while the title is empty, the name of the type by default. */
    readonly placeholder?: string;
    /** Whether people only read it, as a preview shows it. */
    readonly readonly?: boolean;
    /**
     * Handle the end of a rename, which begins as the title shows and which Escape undoes.
     *
     * The caller begins one only where the person may write the title.
     */
    readonly onEnd?: () => void;
}

/** The text field an object stores its title in, by name. */
interface TitleField {
    /** The field's name. */
    readonly name: string;
    /** The field. */
    readonly field: Field;
}

/** Render an object's title, edited in place in the object whose text field stores it. */
export function ObjectTitleInput(properties: ObjectTitleInputProperties): JSX.Element {
    const reference = useTitleReference(() => properties);

    return (
        <Show when={reference()} fallback={<OwnTitleInput {...properties} />}>
            {(titling) => <ReferenceTitleInput {...properties} reference={titling()} />}
        </Show>
    );
}

/** Render the title of the object that titles another, such as an embedded file. */
function ReferenceTitleInput(
    properties: ObjectTitleInputProperties & {
        /** The object that titles it. */
        readonly reference: ObjectReference;
    },
): JSX.Element {
    const found = useObject(() => properties.reference);
    const title = () => <ObjectTitle reference={properties.reference} />;

    return (
        <AsyncBoundary fallback={title()}>
            <For
                each={[found()].filter((each) => each !== undefined)}
                keyed={({ row }) => row.id}
                fallback={title()}
            >
                {(object) => (
                    <OwnTitleInput {...properties} object={object().type} row={object().row} />
                )}
            </For>
        </AsyncBoundary>
    );
}

/** Render the title of an object, edited in place when a text field of its own stores it. */
function OwnTitleInput(properties: ObjectTitleInputProperties): JSX.Element {
    // find the editable title field
    const object = untrack(() => properties.object);
    const { title } = object.presentation;
    const field = title === undefined ? undefined : present(object.fields[title], `field ${title}`);
    const isStored = title !== undefined && field?.isObjectReference === false;
    const source =
        title === undefined || field === undefined || !isStored
            ? undefined
            : { name: title, field };
    const appearance = useAppearance(object);
    const shown = () => appearance(properties.row);

    // read it only where asked, without the permission, or while the object's phase refuses changes
    const isWritable = useWritable(() =>
        source === undefined ? undefined : { object, row: properties.row, field: source.name },
    );
    const isEditable = () =>
        properties.readonly !== true && (properties.onEnd !== undefined || isWritable());

    // show a read-only or derived title, grayed while untitled
    return (
        <Show
            when={isEditable() ? source : undefined}
            fallback={
                <span {...style.attrs(shown().isUntitled && styles.untitled)}>
                    <LineText text={shown().title} />
                </span>
            }
        >
            {(target) => (
                <TitleEditor
                    object={object}
                    row={properties.row}
                    source={target()}
                    placeholder={properties.placeholder ?? shown().title}
                    isAutofocus={untrack(() => properties.autofocus === true)}
                    onEnd={untrack(() => properties.onEnd)}
                />
            )}
        </Show>
    );
}

/** Edit an object's title in place, as one line of the page's editor group. */
function TitleEditor(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The text field storing it. */
    readonly source: TitleField;
    /** The text while the title is empty. */
    readonly placeholder: string;
    /** Whether it takes the focus once shown, unless a field has it. */
    readonly isAutofocus: boolean;
    /** Handle the end of a rename, undefined outside one. */
    readonly onEnd: (() => void) | undefined;
}): JSX.Element {
    // read the object's type and its title field, which stay for the editor's lifetime
    const { object, source, isAutofocus, onEnd } = untrack(() => ({
        object: properties.object,
        source: properties.source,
        isAutofocus: properties.isAutofocus,
        onEnd: properties.onEnd,
    }));
    const { clock } = useEnvironment();
    const locale = useLocale();

    // keep the row last shown for the last write
    let last = untrack(() => properties.row);
    createEffect(
        () => properties.row,
        (row) => {
            last = row;
        },
    );

    // write the field of its own object through its action, and report a failed write
    const actions = useActions();
    let element: HTMLElement | undefined;
    const write = async (name: string, value: JsonValue): Promise<void> => {
        const setter = object.setter(name);
        const values = {
            ...setter.on([object.reference(last.scope, last.id)]),
            [name]: value,
        };
        await actions.attempt(setter, element ?? null, values);
    };

    // edit the title as one line of the page's editor group
    const { name } = source;
    const { label, required, isDefault } = source.field;
    const storedIn = (row: ObjectRow) => schema.string().nullish().parse(row[name]) ?? "";
    const text = new LocalTextBuffer(TextSchema.of());
    const draft = () => text.read().read().text();
    const isEditing = () => {
        return element?.contains(element.ownerDocument.activeElement) === true;
    };

    // show the title on its way to the row, else the row's
    const [written, setWritten] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const title = createMemo(() => written() ?? storedIn(properties.row));

    // draw a title with marks, such as code, over its editor
    const isMarked = () => TITLE_LINE.plain(title()) !== title();

    // start the draft at a title, and follow the title until the person edits the draft
    let start = "";
    const open = (value: string) => {
        start = value;
        if (draft() !== value) {
            text.replace(value);
        }
    };
    untrack(() => open(title()));
    createEffect(title, (value) => {
        if (draft() === start && draft().trim() !== value) {
            open(value);
        }
    });

    // show a draft until its write is predicted or fails, unless a later one shows
    let writes = 0;
    const show = (value: string, submitted: Promise<unknown>) => {
        // show it, as the draft the editor starts at now
        writes += 1;
        const latest = writes;
        start = draft();
        setWritten(value);

        // show the row's title again once the write settles
        const clear = () => {
            if (latest === writes && !actions.isEnded()) {
                setWritten(undefined);
                onEnd?.();
            }
        };
        submitted.then(clear, clear);
    };

    // write an edited draft, never an empty required one
    const isEmptied = () => draft().trim() === "" && required && !isDefault;
    const isEdited = () => draft().trim() !== start.trim() && !isEmptied();
    const input = () => (!required && draft().trim() === "" ? null : draft().trim());
    const save = () => {
        if (isEdited() && !actions.isEnded()) {
            show(draft().trim(), write(name, input()));
        }
    };

    // edit the draft, storing it with the edit of another text, such as a page's
    const { method } = present(object.setter(name).call, `the call that sets '${name}'`);
    const buffer: TextBuffer = {
        schema: text.schema,
        end: text.end,
        read: () => text.read(),
        watch: (signal) => text.watch(signal),
        replace: (value) => text.replace(value),
        send: (calls) => text.send(calls),
        edit: (build, send) => {
            // leave typing alone to the pause that writes it
            if (send === undefined) {
                return text.edit(build);
            }

            // write what the person typed before
            paused.clear();
            save();
            text.edit(build);

            // put back a required title left empty, without the other edit
            if (isEmptied()) {
                open(title());

                return text.send([]);
            }

            // send an edited title with the other edit
            const values = { id: last.id, [name]: input() };
            const isChanged = isEdited();
            const submission = send(isChanged ? [object.record(method, values, last.scope)] : []);
            if (isChanged) {
                show(draft().trim(), submission.predicted);
            }

            return submission;
        },
    };

    // write the draft as typing pauses, a rename only at its end
    const paused = debounce(save, TITLE_PAUSE, clock);
    const type = () => {
        if (isEditing() && onEnd === undefined) {
            paused();
        }
    };

    // write the draft as the focus leaves
    const commit = () => {
        paused.clear();

        // put back a required title left empty
        if (isEmptied()) {
            open(title());
        }

        // write an edited title, which ends a rename once settled
        if (isEdited()) {
            save();
        }
        // end a rename that changes nothing
        else {
            onEnd?.();
        }
    };

    // leave the title on Enter or Escape, keeping what the person typed outside a rename
    const leave = (event: KeyboardEvent): void => {
        if ((event.key !== "Enter" && event.key !== "Escape") || !isEditing()) {
            return;
        }
        event.preventDefault();

        // put back a renamed title on Escape, and find the row around it
        const isRenamed = onEnd !== undefined;
        const row = isRenamed ? element?.closest<HTMLElement>("[tabindex]") : undefined;
        if (isRenamed) {
            event.stopPropagation();
        }
        if (isRenamed && event.key === "Escape") {
            open(title());
        }

        // leave the text for the row
        element?.querySelector<HTMLElement>("[contenteditable]")?.blur();
        row?.focus();
    };

    // write the draft as the editor goes, where the focus never left it
    onCleanup(() => {
        paused.clear();
        save();
    });

    // take the focus once shown, unless a field has it
    onSettled(() => {
        const content = element?.querySelector<HTMLElement>("[contenteditable]");
        if (isAutofocus && content !== undefined && content !== null && isFocusFree(content)) {
            content.focus();
        }
    });

    return (
        <div
            ref={(wrapper) => (element = wrapper)}
            data-slot="object-title"
            onFocusOut={commit}
            onKeyDown={leave}
            {...style.attrs(direction.row, isMarked() && styles.title, titleMarker)}
        >
            <TextEditor text={buffer} kinds={[]} marks={[]}>
                {/* Title with its marks, until the person edits it */}
                <Show when={isMarked()}>
                    <DrawnTitle title={title()} />
                </Show>

                {/* Title as written */}
                <TextEditorContent
                    aria-label={locale().capitalize(
                        locale().render(present(label, `field ${name}`)),
                    )}
                    placeholder={properties.placeholder}
                    autofocus={isAutofocus}
                    xstyle={[
                        styles.content,
                        isMarked() && styles.under,
                        onEnd !== undefined && styles.renamed,
                    ]}
                />
                <TitleTyping onType={type} />
                <Show when={onEnd !== undefined}>
                    <TitleSelection end={title().length - extensionOf(object, title()).length} />
                </Show>
            </TextEditor>
        </div>
    );
}

/** Draw a title with its marks over its editor, which a click opens at the character clicked. */
function DrawnTitle(properties: {
    /** The title as written. */
    readonly title: string;
}): JSX.Element {
    const editor = useTextEditor();

    // edit from the caret the browser placed, unless the person selected some of the title
    const edit = (event: MouseEvent & { readonly currentTarget: HTMLElement }): void => {
        // find the caret or the selected text in the title
        const drawn = event.currentTarget;
        const selection = drawn.ownerDocument.getSelection();
        const anchor = selection?.anchorNode ?? null;
        const isInside = anchor !== null && drawn.contains(anchor);

        // leave selected text selected, such as to copy it
        if (isInside && selection?.isCollapsed === false) {
            return;
        }

        // count the text before the caret, all of it where the browser placed none
        const range = drawn.ownerDocument.createRange();
        range.selectNodeContents(drawn);
        if (isInside) {
            range.setEnd(anchor, selection?.anchorOffset ?? 0);
        }
        const offset = TITLE_LINE.offset(properties.title, range.toString().length);

        // move the caret there in the title as written
        editor.state.select(offset);
        editor.focus();
    };

    return (
        <span aria-hidden="true" onClick={edit} {...style.attrs(direction.row, styles.drawn)}>
            <LineText text={properties.title} />
        </span>
    );
}

/** Report each edit of a title's text, as its editor follows them. */
function TitleTyping(properties: {
    /** Take an edit. */
    readonly onType: () => void;
}): JSX.Element {
    // follow the editor's text past its first value
    const editor = useTextEditor();
    createEffect(editor.rope, () => properties.onType(), { defer: true });

    return null;
}

/** Select a title's text once shown, as a rename begins. */
function TitleSelection(properties: {
    /** The characters selected from its start. */
    readonly end: number;
}): JSX.Element {
    const editor = useTextEditor();
    onSettled(() => {
        editor.state.select(0, properties.end);
        editor.focus();
    });

    return null;
}

/** Read the end of a title that a rename leaves alone: a file's extension with its dot. */
function extensionOf(object: ObjectType, title: string): string {
    const extension = object.same(file) ? ObjectFile.extension(title) : "";

    return extension === "" ? "" : `.${extension}`;
}
