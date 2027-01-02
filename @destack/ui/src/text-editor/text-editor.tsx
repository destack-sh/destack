import { nth, present, Uuid } from "@destack/schema";
import { useShell } from "@destack/view/frame";
import { autofocus } from "@destack/view/primitives/focus";
import {
    Keybinding,
    type TextBlock,
    type TextBuffer,
    type TextLine,
    type TextMarkType,
    TextRange,
    TextType,
    TextValue,
} from "@destack/object";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, stroke, swatch } from "@destack/theme/tokens.stylex";
import { swatches } from "@destack/theme/swatch";
import { type AnchorBox, Position } from "../position/index.ts";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    Show,
    omit,
    redo,
    undo,
    handle,
    untrack,
    useActions,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { type Localization, t } from "@destack/locale";
import { contentMarker } from "./marker.stylex.ts";
import { Text, type TextEditing, type TextProperties } from "../text/index.ts";
import {
    addColumnAfter,
    addColumnBefore,
    addRowAbove,
    addRowBelow,
    checkTodo,
    colorBackground,
    colorText,
    removeBlock,
    removeColumns,
    removeRows,
    duplicateRows,
    duplicateColumns,
    alignCells,
    clearCells,
    duplicateBlock,
    indentLine,
    linkText,
    insertBlock,
    moveBlock,
    outdentLine,
    toggleHeaderColumn,
    toggleHeaderRow,
    turnBlock,
} from "./actions.ts";
import { placeItems } from "../action/place.ts";
import type { TextEditorBlock } from "./block.tsx";
import { TextEditorContext, TextEditorState, useTextEditor } from "./state.ts";
import type { TextEditorMark } from "./mark.tsx";
import { useTextEditorGroup } from "./group.tsx";

/** The mark each formatting input type toggles. */
const FORMATS: Readonly<Record<string, string>> = {
    formatBold: "bold",
    formatItalic: "italic",
    formatUnderline: "underline",
    formatStrikeThrough: "strike",
};

/** The margin a mouse sweeps lines from: a 24 pixel grip, its 4 pixel gap, and 20 more. */
const GUTTER = 48;

/** The styles of an editor's content. */
const styles = style.create({
    // leave the layout to the parts inside
    root: {
        display: "contents",
    },
    // edit in place and preserve line breaks
    content: {
        outline: "none",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        minBlockSize: "1lh",
        caretColor: color.foreground,
    },
    // a line where dropped files land
    drop: {
        position: "fixed",
        height: stroke.ring,
        borderRadius: radius[1],
        backgroundColor: swatch.accentMark,
        pointerEvents: "none",
    },
    // reach into the margin a mouse sweeps lines from
    gutter: {
        marginInline: { default: 0, [media.hover]: `-${String(GUTTER)}px` },
        paddingInline: { default: 0, [media.hover]: `${String(GUTTER)}px` },
    },
    // hide the caret and native selection while blocks or cells are selected
    blocking: {
        caretColor: "transparent",
        [color.highlight]: "transparent",
    },
});

/** The properties of a text editor. */
export interface TextEditorProperties {
    /** The text field, read once. */
    readonly text: TextBuffer;
    /** The block kinds it offers where the schema allows them, read once. */
    readonly kinds: readonly TextEditorBlock[];
    /** The marks it offers where the schema allows them, read once. */
    readonly marks: readonly TextEditorMark[];
    /** The editor's children, such as its content. */
    readonly children: JSX.Element;
}

/** Edit a text field; all children share one text and selection. */
export function TextEditor(properties: TextEditorProperties): JSX.Element {
    // join the surrounding group, if any
    const editor = untrack(
        () =>
            new TextEditorState(properties.text, {
                kinds: properties.kinds,
                marks: properties.marks,
            }),
    );
    useTextEditorGroup()?.add(editor);

    return <TextEditorRoot state={editor}>{properties.children}</TextEditorRoot>;
}

/** Render the element around an editor's parts, such as its content and grips, with its actions. */
export function TextEditorRoot(properties: {
    /** The editor. */
    readonly state: TextEditorState;
    /** The editor's parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const editor = untrack(() => properties.state);

    return (
        <TextEditorContext value={editor}>
            <div
                data-slot="text-editor"
                ref={actionsOf(editor, locale())}
                {...style.attrs(styles.root)}
            >
                {properties.children}
            </div>
        </TextEditorContext>
    );
}

/** The properties of an editor's content, with the native element's attributes. */
export type TextEditorContentProperties = Omit<
    TextProperties,
    | "contenteditable"
    | "blocks"
    | "isStreaming"
    | "reveal"
    | "editing"
    | "isOpen"
    | "onOpenChange"
    | "onValueChange"
> & {
    /** The placeholder of an empty text. */
    readonly placeholder?: string;
    /** Whether people only read the text, as an earlier version shows it, as on a textarea. */
    readonly readonly?: boolean;
    /** Take files pasted or dropped at the caret, such as to send and embed them. */
    readonly onFiles?: (files: readonly File[]) => void;
};

/** Render a text's lines for editing. */
export function TextEditorContent(properties: TextEditorContentProperties): JSX.Element {
    // read only as asked, or once the text takes no more edits
    const editor = useTextEditor();
    const isReadonly = () => properties.readonly === true || editor.isEnded();
    const focus = autofocus();

    // track the DOM selection, and restore it after each change while focused
    const shell = useShell();
    const actions = useActions();
    const [redrawn, setRedrawn] = createSignal<ReadonlyMap<string, number>>(new Map(), {
        ownedWrite: true,
    });
    const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });
    const caret = createMemo(() => {
        const { anchor, head } = editor.selection();

        return anchor === head
            ? editor.state.current()[editor.state.lineIndex(anchor)]?.key
            : undefined;
    });
    let composed:
        | { readonly from: number; readonly to: number; readonly isTargeted: boolean }
        | undefined;
    let shown = editor.state.selected();
    let synced:
        | {
              readonly element: HTMLElement;
              readonly selection: typeof shown;
              readonly lines: readonly TextLine[];
              readonly redrawn: ReturnType<typeof redrawn>;
          }
        | undefined;

    // pass files on, else paste the transfer as text
    const take = (transfer: DataTransfer) => {
        const files = [...transfer.files];
        // pass the files on
        if (properties.onFiles !== undefined && files.length > 0) {
            properties.onFiles(files);
        }
        // paste the text
        else {
            editor.paste(transfer, shell);
        }
    };

    // note each change made here, apart from changes made elsewhere
    let isMoved = false;
    onCleanup(
        editor.state.listen(() => {
            isMoved = true;
        }),
    );

    // follow the DOM selection into the text
    const follow = () => {
        // read the DOM selection, except while composing
        //  or while the DOM selection is older than the text's
        const element = untrack(editor.content);
        const selection = element?.ownerDocument.getSelection();
        const { anchorNode, focusNode } = selection ?? {};
        if (
            element === undefined ||
            selection === null ||
            selection === undefined ||
            composed !== undefined ||
            !TextRange.isSame(editor.state.selected(), shown) ||
            anchorNode === null ||
            anchorNode === undefined ||
            focusNode === null ||
            focusNode === undefined ||
            !element.contains(anchorNode)
        ) {
            return;
        }
        // skip a DOM selection that already matches
        const anchor = editor.offsetAt(element, anchorNode, selection.anchorOffset);
        const head = editor.offsetAt(element, focusNode, selection.focusOffset);
        const isBlocks = shown.kind === "blocks";
        const placed = isBlocks ? { anchor: shown.head, head: shown.head } : shown;
        if (anchor !== placed.anchor || head !== placed.head) {
            editor.state.select(anchor, head);
            shown = editor.state.selected();
            synced = {
                element,
                selection: shown,
                lines: untrack(editor.lines),
                redrawn: untrack(redrawn),
            };
        }
    };
    createEffect(
        () => ({
            element: editor.content(),
            lines: editor.lines(),
            selection: editor.selection(),
            redrawn: redrawn(),
        }),
        ({ element, lines, selection, redrawn: currentRedrawn }) => {
            // show the selection in the DOM only while focused
            //  with a caret at the head while blocks are selected
            shown = selection;
            const matched = synced;
            const isOwn = isMoved;
            synced = undefined;
            isMoved = false;
            if (
                matched !== undefined &&
                matched.element === element &&
                matched.lines === lines &&
                matched.redrawn === currentRedrawn &&
                TextRange.isSame(matched.selection, selection)
            ) {
                return;
            }
            const document = element?.ownerDocument;
            if (element === undefined || !element.contains(document?.activeElement ?? null)) {
                return;
            }
            const anchor = editor.pointAt(
                element,
                selection.kind === "blocks" ? selection.head : selection.anchor,
            );
            const head = editor.pointAt(element, selection.head);
            document
                ?.getSelection()
                ?.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);

            // keep a caret the person moved or wrote at in view
            if (isOwn && selection.anchor === selection.head) {
                editor.reveal();
            }
        },
    );

    // track selection changes while the content is mounted
    createEffect(editor.content, (element) => {
        if (element === undefined) {
            return undefined;
        }
        const document = element.ownerDocument;
        document.addEventListener("selectionchange", follow);

        return () => document.removeEventListener("selectionchange", follow);
    });

    // move the caret to the previous or next editor at the text's edges
    const group = useTextEditorGroup();
    const pass = (event: KeyboardEvent): void => {
        // read the caret, and skip selections, compositions and modifiers
        const { anchor, head, kind } = editor.state.selected();
        const length = editor.state.length();
        const first = nth(editor.state.current(), 0);
        const isModified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
        if (
            group === null ||
            kind !== "text" ||
            anchor !== head ||
            event.isComposing ||
            isModified
        ) {
            return;
        }

        // find the neighbors and whether the caret is on the first or last row
        const before = group.next(editor, -1);
        const after = group.next(editor, 1);
        const rowOf = (offset: number) => editor.box(offset, offset)?.y;
        const isFirstRow = () => rowOf(head) === rowOf(editor.state.start(first));
        const isLastRow = () => rowOf(head) === rowOf(length);

        // step into the previous editor
        if (
            before !== undefined &&
            ((event.key === "ArrowLeft" && head === editor.state.start(first)) ||
                (event.key === "ArrowUp" && isFirstRow()))
        ) {
            before.state.select(before.state.length());
            before.focus();
        }
        // step into the next editor
        else if (
            after !== undefined &&
            ((event.key === "ArrowRight" && head === length) ||
                (event.key === "ArrowDown" && isLastRow()))
        ) {
            after.state.select(after.state.start(nth(after.state.current(), 0)));
            after.focus();
        }
        // step onto the next editor's empty first paragraph from the end of a line
        else if (
            after !== undefined &&
            event.key === "Enter" &&
            editor.state.isLine &&
            head === length &&
            after.isFirstLineEmpty()
        ) {
            after.state.select(after.state.start(nth(after.state.current(), 0)));
            after.focus();
        }
        // move the text after the caret to a new first line of the next editor
        else if (after !== undefined && event.key === "Enter" && editor.state.isLine) {
            const rest = editor.state.slice(head, length);
            const erase = () => {
                if (head < length) {
                    editor.state.select(head, length);
                    editor.state.erase("backward");
                }
            };
            const open = () => {
                // open a first line in the next editor and write the rest into it
                after.state.select(after.state.start(nth(after.state.current(), 0)));
                after.split();
                after.state.select(after.state.start(nth(after.state.current(), 0)));
                after.state.insert(rest);
                after.state.select(after.state.start(nth(after.state.current(), 0)));
            };
            after.state.edit(open, { text: editor.state, change: erase });
            after.focus();
        }
        // join a first paragraph onto the end of the previous editor
        else if (
            before !== undefined &&
            event.key === "Backspace" &&
            head === editor.state.start(first) &&
            first.type === "paragraph" &&
            (editor.state.current()[1]?.depth ?? 0) === 0
        ) {
            const rest = editor.state.slice(editor.state.start(first), editor.state.end(0));
            const end = before.state.length();
            const append = () => {
                before.state.select(end);
                before.state.insert(rest);
                before.state.select(end);
            };
            const remove = () => {
                editor.state.selectBlocks(0, 0);
                editor.state.remove();
            };
            editor.state.edit(remove, { text: before.state, change: append });
            before.focus();
        }
        // leave other keys to the browser
        else {
            return;
        }
        event.preventDefault();
    };

    // find each line's text by key, and mark selected and empty lines
    const editing: TextEditing = {
        isEditing: true,
        attributes: (block) => ({
            "data-line": block.key,
            "data-type": block.type,
            "data-selected": isSelected(block) ? "" : undefined,
        }),
        placeholder: (block) => placeholderOf(block),
        isSelected: (block) => isSelected(block),
        hasCaret: (block) => isFocused() && caret() === block.key,
        select: (block) => {
            const index = present(editor.state.indexOf(block.key), `the line '${block.key}'`);
            editor.state.select(editor.state.end(index));
            editor.focus();
        },
        drawn: (block) => redrawn().get(block.key) ?? 0,
    };

    // select a line as a block or a cell
    const isSelected = (block: TextBlock): boolean => editor.selectedKeys().has(block.key);

    // show a placeholder in an empty line: the text's, else the type's title
    //  each block reads only its line, the caret's line and whether the text is empty
    const locale = useLocale();
    const isBlank = createMemo(() => editor.rope().length === 0);
    const placeholderOf = (block: TextBlock): string | undefined => {
        // check whether the block has text
        const isEmpty = block.spans.length === 0 && editor.state.contentOf(block) === "text";

        // show nothing on a line with text
        if (!isEmpty) {
            return undefined;
        }
        // show the text's placeholder in a blank text
        else if (isBlank() && properties.placeholder !== undefined) {
            return properties.placeholder;
        }
        // show the block hint on the caret's empty paragraph
        else if (block.type === "paragraph" && isFocused() && caret() === block.key) {
            return editor.kinds.length > 0
                ? locale().render(t.context("label")`Write, or type / for blocks`)
                : undefined;
        }

        return nameOf(block, locale());
    };

    // undo or redo while the page has a change to
    const restore = (action: typeof undo, element: Element | null) => {
        if (actions.has(action, element)) {
            actions.start(action, element);
        }
    };

    // undo and redo through the page, since browsers take these keys in fields
    //  else leave the key to the editor
    const press = (event: KeyboardEvent) => {
        // read the selection before a key acts on it, since selectionchange may come later
        follow();
        const keyboard = actions.keyboard();
        const history = [undo, redo].find((action) =>
            actions
                .keybindings(action)
                .some((binding) =>
                    Keybinding.on(binding, keyboard).some((key) => keyboard.matches(key, event)),
                ),
        );
        if (history !== undefined) {
            event.preventDefault();
            restore(history, untrack(editor.content) ?? null);
        }
        // select the line's text, then every line
        else if (keyboard.matches("mod+a", event)) {
            event.preventDefault();
            editor.state.selectAll();
        }
        // steer menus and selected blocks, then move between editors
        else if (!editor.press(event)) {
            pass(event);
        }
    };

    // apply each input to the text instead of the DOM
    const input = (event: InputEvent) => {
        // leave selected blocks to their keys
        if (editor.state.selected().kind === "blocks") {
            event.preventDefault();

            return;
        }

        // read the selection and the input's target range, then edit by input type
        follow();
        const element = untrack(editor.content);
        const [range] = event.getTargetRanges?.() ?? [];
        const target = () =>
            range === undefined || element === undefined
                ? undefined
                : {
                      from: editor.offsetAt(element, range.startContainer, range.startOffset),
                      to: editor.offsetAt(element, range.endContainer, range.endOffset),
                  };
        switch (event.inputType) {
            case "insertText":
            case "insertReplacementText": {
                event.preventDefault();
                const replaced = event.inputType === "insertReplacementText" ? target() : undefined;
                if (replaced !== undefined) {
                    editor.state.select(replaced.from, replaced.to);
                }
                editor.state.write(event.data ?? event.dataTransfer?.getData("text/plain") ?? "");
                break;
            }
            case "insertFromDrop": {
                // paste a drop where it lands
                event.preventDefault();
                const dropped = target();
                if (dropped !== undefined) {
                    editor.state.select(dropped.from);
                }
                if (event.dataTransfer !== null) {
                    take(event.dataTransfer);
                }
                break;
            }
            case "insertParagraph": {
                event.preventDefault();
                editor.split();
                break;
            }
            case "insertLineBreak": {
                // break the line, except in a single-line text
                event.preventDefault();
                if (!editor.state.isLine) {
                    editor.state.write("\n");
                }
                break;
            }
            case "deleteContentBackward":
            case "deleteContentForward": {
                event.preventDefault();
                editor.state.erase(
                    event.inputType === "deleteContentBackward" ? "backward" : "forward",
                );
                break;
            }
            case "formatBold":
            case "formatItalic":
            case "formatUnderline":
            case "formatStrikeThrough": {
                // toggle the offered mark of the input
                event.preventDefault();
                const name = FORMATS[event.inputType];
                const mark = editor.marks.find(({ type }) => type.name === name);
                if (mark !== undefined) {
                    editor.apply(mark);
                }
                break;
            }
            case "insertCompositionText": {
                // take the range the composition replaces from its first input, such as a word
                //  a keyboard corrects
                const replaced = composed?.isTargeted === false ? target() : undefined;
                if (replaced !== undefined) {
                    composed = { ...replaced, isTargeted: true };
                }
                break;
            }
            case "historyUndo":
            case "historyRedo": {
                // undo through the page history, which has every change
                event.preventDefault();
                restore(event.inputType === "historyUndo" ? undo : redo, element ?? null);
                break;
            }
            default: {
                // erase word, line and cut deletions, and refuse other inputs
                event.preventDefault();
                const erased = event.inputType.startsWith("delete") ? target() : undefined;
                if (erased !== undefined) {
                    editor.state.select(erased.from, erased.to);
                    editor.state.erase("backward");
                }
            }
        }
    };

    // write composed text, such as from an input method, once it ends
    const compose = (event: CompositionEvent) => {
        // note the selection when the composition starts
        if (event.type === "compositionstart") {
            follow();
            composed = { from: editor.state.from(), to: editor.state.to(), isTargeted: false };
        }
        // write the composed text, then render the lines again
        else if (composed !== undefined) {
            const { from, to } = composed;
            composed = undefined;
            editor.state.select(from, to);
            editor.state.write(event.data);
            redraw(editor.state.lineIndex(from));
        }
    };

    // render again the top block that the composition changed
    const redraw = (index: number) => {
        // walk up to the top line and count one more render
        const lines = editor.state.current();
        let top = index;
        while (top > 0 && nth(lines, top).depth > 0) {
            top -= 1;
        }
        const { key } = nth(lines, top);
        setRedrawn((before) => new Map(before).set(key, (before.get(key) ?? 0) + 1));
    };

    // copy, cut and paste through the clipboard instead of the DOM
    const copy = (event: ClipboardEvent) => {
        follow();
        if (event.clipboardData !== null && editor.copy(event.clipboardData)) {
            event.preventDefault();
            if (event.type === "cut") {
                editor.state.erase("backward");
            }
        }
    };
    const paste = (event: ClipboardEvent) => {
        // leave files without a text to the zone around
        const { files = [] } = event.clipboardData ?? {};
        const isText = (event.clipboardData?.getData("text/plain") ?? "") !== "";
        if (properties.onFiles === undefined && files.length > 0 && !isText) {
            return;
        }

        // paste at the caret
        follow();
        event.preventDefault();
        if (event.clipboardData !== null) {
            take(event.clipboardData);
        }
    };

    // mark where dragged files land
    const [target, setTarget] = createSignal<
        { readonly line: number | undefined; readonly box: AnchorBox } | undefined
    >(undefined, { ownedWrite: true });
    const aim = (event: DragEvent) => {
        // leave text to the editor and files to the zone around
        const element = untrack(editor.content);
        if (!hasFiles(event) || element === undefined || properties.onFiles === undefined) {
            return;
        }
        event.preventDefault();

        // land before the first line below the pointer, else after the last
        const lines = [...element.querySelectorAll<HTMLElement>("[data-line]")];
        const below = lines.find((line) => {
            const box = line.getBoundingClientRect();

            return event.clientY < box.top + box.height / 2;
        });
        const edge = below ?? lines.at(-1);
        const { left, width } = element.getBoundingClientRect();
        const y = edge === undefined ? 0 : edge.getBoundingClientRect()[below ? "top" : "bottom"];
        const key = below?.dataset["line"];
        setTarget({
            line: key === undefined ? undefined : editor.state.indexOf(key),
            box: { x: left, y: y - 1, width, height: 2 },
        });
    };
    const leave = (event: DragEvent) => {
        // clear the mark once the drag leaves the text
        const element = untrack(editor.content);
        if (!(
            event.relatedTarget instanceof Node && element?.contains(event.relatedTarget) === true
        )) {
            setTarget(undefined);
        }
    };

    // take dropped files at the mark
    const drop = (event: DragEvent) => {
        // leave text to the editor and files to the zone around
        const place = untrack(target);
        setTarget(undefined);
        const { onFiles } = properties;
        if (!hasFiles(event) || event.dataTransfer === null || onFiles === undefined) {
            return;
        }
        event.preventDefault();

        // put the caret at the mark and take them
        const lines = editor.state.current();
        const line = place?.line;
        editor.state.select(
            line === undefined
                ? editor.state.end(lines.length - 1)
                : editor.state.start(nth(lines, line)),
        );
        take(event.dataTransfer);
    };

    // tell a press below a last block that is no line of text, such as a table or code
    const isBelowLast = (content: Element, y: number): boolean => {
        const last = [...content.querySelectorAll("[data-line]")].at(-1);
        const root = editor.state.current().findLast(({ depth }) => depth === 0);

        return (
            !isReadonly() &&
            last !== undefined &&
            root !== undefined &&
            editor.state.contentOf(root) !== "text" &&
            y > last.getBoundingClientRect().bottom
        );
    };

    // sweep lines into a block selection from a press beside them
    const sweep = (event: PointerEvent) => {
        // start in a gutter of the content with the primary button
        const content = event.currentTarget;
        if (event.button !== 0 || event.target !== content || !(content instanceof Element)) {
            return;
        }
        const box = content.getBoundingClientRect();
        const gutter = Number.parseFloat(getComputedStyle(content).paddingInlineStart);
        if (event.clientX >= box.left + gutter && event.clientX <= box.right - gutter) {
            if (isBelowLast(content, event.clientY)) {
                event.preventDefault();
                editor.state.openBelow(
                    editor.state.current().findLastIndex((each) => each.depth === 0),
                );
                editor.focus();
            }

            return;
        }
        event.preventDefault();

        // select the lines the pointer crosses until it lifts
        const stopping = new AbortController();
        const { signal } = stopping;
        const start = event.clientY;
        editor.sweep(start, start);
        editor.focus();
        const page = content.ownerDocument;
        page.addEventListener("pointermove", (moved) => editor.sweep(start, moved.clientY), {
            signal,
        });
        page.addEventListener("pointerup", () => stopping.abort(), { signal });
        page.addEventListener("pointercancel", () => stopping.abort(), { signal });
    };

    // track block selection as a boolean so text selection changes do not restyle the content
    const isBlocking = createMemo(() => editor.selection().kind !== "text");

    // render the rich text and the drop mark
    return (
        <>
            <Text
                {...omit(properties, "placeholder", "readonly", "onFiles", "xstyle")}
                blocks={editor.blocks()}
                editing={editing}
                isOpen={(block) => editor.isOpen(block)}
                onOpenChange={(block, isOpen) => editor.open(block, isOpen)}
                onValueChange={(block, value) =>
                    editor.state.change(
                        present(editor.state.indexOf(block.key), "a block's line"),
                        value,
                    )
                }
                ref={(element: HTMLElement) => {
                    editor.setContent(element);
                    focus(element);
                }}
                contenteditable={isReadonly() ? "false" : "true"}
                role="textbox"
                aria-readonly={isReadonly() ? "true" : undefined}
                tabindex={0}
                aria-multiline={editor.text.schema.isLine ? "false" : "true"}
                xstyle={[
                    styles.content,
                    !editor.text.schema.isLine && styles.gutter,
                    isBlocking() && styles.blocking,
                    contentMarker,
                    properties.xstyle,
                ]}
                onBeforeInput={textOnly(input)}
                onKeyDown={textOnly(press)}
                onCopy={textOnly(copy)}
                onCut={textOnly(copy)}
                onPaste={textOnly(paste)}
                onDragOver={textOnly(aim)}
                onDragLeave={textOnly(leave)}
                onDrop={textOnly(drop)}
                onFocusIn={() => setFocused(true)}
                onFocusOut={() => {
                    setFocused(false);
                    editor.close();
                }}
                onCompositionStart={textOnly(compose)}
                onCompositionEnd={textOnly(compose)}
                onPointerDown={sweep}
            />
            <Show when={target()}>
                {(place) => (
                    <div
                        aria-hidden="true"
                        data-slot="text-editor-drop"
                        {...style.attrs(styles.drop, Position.box(place().box))}
                    />
                )}
            </Show>
        </>
    );
}

/** Decide whether a drag has files, such as one from the desktop. */
function hasFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes("Files") === true;
}

/** Wrap a handler to skip the events of controls in void blocks, such as a caption input. */
function textOnly<Handled extends Event>(
    handler: (event: Handled) => void,
): (event: Handled) => void {
    return (event) => {
        // handle the events of the editable text only
        const { target, currentTarget } = event;
        if (!(target instanceof Element) || target.closest("[contenteditable]") === currentTarget) {
            handler(event);
        }
    };
}

/** Handle the table actions in a table. */
function tableHandlers(editor: TextEditorState): ((element: Element) => void)[] {
    // make new column identifiers from the page's randomness
    const { random } = useEnvironment();
    const column = () => Uuid.v4(random);
    const table = () => {
        // read it anew as the text or the selection changes
        editor.lines();
        editor.selection();

        return editor.state.table();
    };
    const isTable = () => table() !== undefined;

    // act on rows and columns from a cell, and on one of them where the cells span the other
    const isCell = () => isTable() && editor.selection().kind !== "blocks";
    const extent = () => table()?.extent(editor.state) ?? { isRows: false, isColumns: false };
    const isRow = () => isCell() && (extent().isRows || !extent().isColumns);
    const isColumn = () => isCell() && (extent().isColumns || !extent().isRows);

    return [
        handle(toggleHeaderRow, {
            run: () => {
                const { hasHeaderRow } = present(table(), "the table").value;
                table()?.header("row", !hasHeaderRow, editor.state);
            },
            isOn: () => table()?.value.hasHeaderRow === true,
            isEnabled: isTable,
        }),
        handle(toggleHeaderColumn, {
            run: () => {
                const { hasHeaderColumn } = present(table(), "the table").value;
                table()?.header("column", !hasHeaderColumn, editor.state);
            },
            isOn: () => table()?.value.hasHeaderColumn === true,
            isEnabled: isTable,
        }),
        handle(alignCells, {
            run: ({ values }) => table()?.align(values.align, editor.state),
            current: () => {
                // read the selected columns' alignments
                const shown = table();
                if (shown === undefined || !isCell()) {
                    return [];
                }
                const { first, last } = shown.columnsSelected(editor.state);

                return [
                    ...new Set(
                        shown.value.columns.slice(first, last + 1).map(({ align }) => align),
                    ),
                ];
            },
            isEnabled: isCell,
        }),
        handle(addRowAbove, {
            run: () => table()?.addRow("before", editor.state),
            isEnabled: isRow,
        }),
        handle(addRowBelow, {
            run: () => table()?.addRow("after", editor.state),
            isEnabled: isRow,
        }),
        handle(addColumnBefore, {
            run: () => table()?.addColumn("before", column(), editor.state),
            isEnabled: isColumn,
        }),
        handle(addColumnAfter, {
            run: () => table()?.addColumn("after", column(), editor.state),
            isEnabled: isColumn,
        }),
        handle(duplicateRows, {
            run: () => table()?.duplicateRows(editor.state),
            isEnabled: isRow,
        }),
        handle(duplicateColumns, {
            run: () => {
                // name each copied column anew
                const shown = present(table(), "the table");
                const { first, last } = shown.columnsSelected(editor.state);
                const names = Array.from({ length: last - first + 1 }, column);
                shown.duplicateColumns(names, editor.state);
            },
            isEnabled: isColumn,
        }),
        handle(clearCells, {
            run: () => table()?.clear(editor.state),
            isEnabled: isCell,
        }),
        handle(removeRows, {
            run: () => table()?.removeRows(editor.state),
            isEnabled: isRow,
        }),
        handle(removeColumns, {
            run: () => table()?.removeColumns(editor.state),
            isEnabled: isColumn,
        }),
    ];
}

/** Read the placeholder title of an empty line's type, none for a paragraph. */
function nameOf(line: Pick<TextLine, "type" | "value">, locale: Localization): string | undefined {
    switch (line.type) {
        case "heading": {
            const level = String(TextValue.heading.parse(line.value).level);

            return locale.render(t.context("label")`Heading ${level}`);
        }
        case "list":
            return locale.render(t.context("label")`List`);
        case "todo":
            return locale.render(t.context("label")`To-do`);
        case "quote":
            return locale.render(t.context("label")`Quote`);
        case "toggle":
            return locale.render(t.context("label")`Toggle`);
        case "callout":
            return locale.render(t.context("label")`Callout`);
        case "mathBlock":
            return locale.render(t.context("label")`Equation`);
        default:
            return undefined;
    }
}

/** Handle turning lines into the editor's turnable kinds, or inserting the others. */
function onKind(
    action: typeof turnBlock | typeof insertBlock,
    isTurned: boolean,
    editor: TextEditorState,
    localization: Localization,
): (element: Element) => void {
    const kinds = () => editor.kinds.filter((kind) => editor.isTurnable(kind) === isTurned);

    return handle(action, {
        isEnabled: () => kinds().length > 0 && editor.selection().kind !== "cells",
        choices: () =>
            kinds().map((kind) => ({
                value: kind.id,
                title: localization.render(kind.title),
                icon: kind.icon,
            })),
        current: () => {
            const kind = isTurned ? editor.kind() : undefined;

            return kind === undefined ? [] : [kind.id];
        },
        accepts: ({ kind }) => kind === undefined || kinds().some((each) => each.id === kind),
        run: ({ values }) => {
            const kind = kinds().find((each) => each.id === values.kind);
            editor.apply(present(kind, `the block kind '${values.kind}'`));
        },
    });
}

/** Handle coloring the selected text by a mark, or painting the selected cells' background. */
function onColor(
    action: typeof colorText,
    type: TextMarkType,
    editor: TextEditorState,
): (element: Element) => void {
    // read the table whose selected cells it paints, undefined where it marks text
    const painted = () => {
        editor.lines();
        const isCells = editor.selection().kind === "cells";

        return isCells && type === TextType.background ? editor.state.table() : undefined;
    };

    return handle(action, {
        isEnabled: () => editor.text.schema.marks.has(type.name),
        current: () => {
            const hues = painted()?.backgrounds(editor.state) ?? [
                editor.state.markAt(type.name, editor.state.from()),
            ];

            return [...hues].map((hue) => hue ?? "default");
        },
        preview: ({ color: picked }) => {
            // leave cells as they are, as only text previews
            if (painted() !== undefined) {
                return () => undefined;
            }

            // paint the text as the mark would, the default as plain text
            const hue = picked === undefined || picked === "default" ? undefined : swatches[picked];
            const isText = type === TextType.color;

            return editor.preview({
                text: (isText ? hue?.text : hue?.tintText) ?? "currentcolor",
                tint: isText ? "transparent" : (hue?.tint ?? "transparent"),
            });
        },
        run: ({ values }) => {
            // paint cells in a table, else mark the text
            const hue = values.color === "default" ? null : values.color;
            const table = painted();
            if (table !== undefined) {
                table.paint(hue, editor.state);
            } else {
                editor.state.mark(type, hue);
            }
        },
    });
}

/** Handle toggling a mark, on while the whole selection has it. */
function onMark(mark: TextEditorMark, editor: TextEditorState): (element: Element) => void {
    return handle(mark.action, {
        isOn: () => {
            editor.lines();
            editor.selection();

            return editor.state.isMarkedThroughout(mark.type.name);
        },
        run: () => editor.apply(mark),
    });
}

/** Handle the editor's actions on what its parts are on. */
function actionsOf(editor: TextEditorState, locale: Localization): ((element: Element) => void)[] {
    // leave block actions to the page in single-line texts, and line actions to tables in cells
    const isBlocks = () => !editor.text.schema.isLine;
    const isLines = () => isBlocks() && editor.selection().kind !== "cells";
    const isIndented = () => !editor.state.isLine;

    return [
        placeItems({ targets: () => (isBlocks() ? editor.items() : []) }),
        onKind(turnBlock, true, editor, locale),
        onKind(insertBlock, false, editor, locale),
        ...editor.marks.map((mark) => onMark(mark, editor)),
        onColor(colorText, TextType.color, editor),
        onColor(colorBackground, TextType.background, editor),
        handle(linkText, { run: () => editor.link(), isEnabled: () => editor.isLinkable() }),
        handle(duplicateBlock, { run: () => void editor.state.duplicate(), isEnabled: isLines }),
        handle(removeBlock, { run: () => void editor.state.remove(), isEnabled: isLines }),
        handle(moveBlock, {
            isEnabled: isLines,
            accepts: ({ direction }) => direction !== "left" && direction !== "right",
            run: ({ values }) => void editor.state.move(values.direction === "up" ? -1 : 1),
        }),
        handle(checkTodo, {
            run: () => editor.state.check(),
            isEnabled: () => isLines() && editor.state.todos().length > 0,
        }),
        handle(indentLine, { run: () => void editor.state.indent(1), isEnabled: isIndented }),
        handle(outdentLine, { run: () => void editor.state.indent(-1), isEnabled: isIndented }),
        ...tableHandlers(editor),
    ];
}
