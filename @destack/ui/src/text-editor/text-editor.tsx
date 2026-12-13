import { nth, present, Uuid } from "@destack/schema";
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
import { color } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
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
    colorBackground,
    colorText,
    removeBlock,
    removeColumns,
    removeRows,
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
import { TextEditorContext, TextEditorControl, useTextEditor } from "./control.ts";
import type { TextEditorMark } from "./mark.tsx";
import { useTextEditorGroup } from "./group.tsx";

/** The mark each formatting input type toggles. */
const FORMATS: Readonly<Record<string, string>> = {
    formatBold: "bold",
    formatItalic: "italic",
    formatUnderline: "underline",
    formatStrikeThrough: "strike",
};

/** The margin a press sweeps lines from: a 24 pixel grip, its 4 pixel gap, and 20 more. */
const GUTTER = 48;

/** The styles of an editor's content. */
const styles = style.create({
    // leave the layout to the parts inside
    root: {
        display: "contents",
    },
    // edit in place and preserve line breaks
    content: {
        marginInline: `-${String(GUTTER)}px`,
        paddingInline: `${String(GUTTER)}px`,
        outline: "none",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        minBlockSize: "1lh",
        caretColor: color.foreground,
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
    const control = untrack(
        () =>
            new TextEditorControl(properties.text, {
                kinds: properties.kinds,
                marks: properties.marks,
            }),
    );
    useTextEditorGroup()?.add(control);

    return <TextEditorRoot control={control}>{properties.children}</TextEditorRoot>;
}

/** Render the element around an editor's parts, such as its content and grips, with its actions. */
export function TextEditorRoot(properties: {
    /** The editor. */
    readonly control: TextEditorControl;
    /** The editor's parts. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const control = untrack(() => properties.control);

    return (
        <TextEditorContext value={control}>
            <div
                data-slot="text-editor"
                ref={actionsOf(control, locale())}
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
};

/** Render a text's lines for editing. */
export function TextEditorContent(properties: TextEditorContentProperties): JSX.Element {
    // track the DOM selection, and restore it after each change while focused
    const control = useTextEditor();
    const actions = useActions();
    const [redrawn, setRedrawn] = createSignal<ReadonlyMap<string, number>>(new Map(), {
        ownedWrite: true,
    });
    const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });
    const caret = createMemo(() => {
        const { anchor, head } = control.selection();

        return anchor === head
            ? control.state.current()[control.state.lineIndex(anchor)]?.key
            : undefined;
    });
    let composed:
        | { readonly from: number; readonly to: number; readonly isTargeted: boolean }
        | undefined;
    let shown = control.state.selected();
    const follow = () => {
        // read the DOM selection, except while composing
        //  or while the DOM selection is older than the text's
        const element = untrack(control.content);
        const selection = element?.ownerDocument.getSelection();
        const { anchorNode, focusNode } = selection ?? {};
        if (
            element === undefined ||
            selection === null ||
            selection === undefined ||
            composed !== undefined ||
            !TextRange.isSame(control.state.selected(), shown) ||
            anchorNode === null ||
            anchorNode === undefined ||
            focusNode === null ||
            focusNode === undefined ||
            !element.contains(anchorNode)
        ) {
            return;
        }
        // skip a DOM selection that already matches
        const anchor = control.offsetAt(element, anchorNode, selection.anchorOffset);
        const head = control.offsetAt(element, focusNode, selection.focusOffset);
        const isBlocks = shown.kind === "blocks";
        const placed = isBlocks ? { anchor: shown.head, head: shown.head } : shown;
        if (anchor !== placed.anchor || head !== placed.head) {
            control.state.select(anchor, head);
            shown = control.state.selected();
        }
    };
    createEffect(
        () => ({
            element: control.content(),
            lines: control.lines(),
            selection: control.selection(),
            redrawn: redrawn(),
        }),
        ({ element, selection }) => {
            // show the selection in the DOM only while focused
            //  with a caret at the head while blocks are selected
            shown = selection;
            const document = element?.ownerDocument;
            if (element === undefined || !element.contains(document?.activeElement ?? null)) {
                return;
            }
            const anchor = control.pointAt(
                element,
                selection.kind === "blocks" ? selection.head : selection.anchor,
            );
            const head = control.pointAt(element, selection.head);
            document
                ?.getSelection()
                ?.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
        },
    );

    // track selection changes while the content is mounted
    createEffect(control.content, (element) => {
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
        const { anchor, head, kind } = control.state.selected();
        const length = control.state.length();
        const first = nth(control.state.current(), 0);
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
        const before = group.next(control, -1);
        const after = group.next(control, 1);
        const rowOf = (offset: number) => control.box(offset, offset)?.y;
        const isFirstRow = () => rowOf(head) === rowOf(control.state.start(first));
        const isLastRow = () => rowOf(head) === rowOf(length);

        // step into the previous editor
        if (
            before !== undefined &&
            ((event.key === "ArrowLeft" && head === control.state.start(first)) ||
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
        // move the text after the caret to a new first line of the next editor
        else if (after !== undefined && event.key === "Enter" && control.state.isLine) {
            const rest = control.state.slice(head, length);
            if (head < length) {
                control.state.select(head, length);
                control.state.erase("backward");
            }
            after.state.edit(() => {
                // open a first line in the next editor and write the rest into it
                after.state.select(after.state.start(nth(after.state.current(), 0)));
                after.split();
                after.state.select(after.state.start(nth(after.state.current(), 0)));
                after.state.insert(rest);
                after.state.select(after.state.start(nth(after.state.current(), 0)));
            });
            after.focus();
        }
        // join a first paragraph onto the end of the previous editor
        else if (
            before !== undefined &&
            event.key === "Backspace" &&
            head === control.state.start(first) &&
            first.type === "paragraph" &&
            (control.state.current()[1]?.depth ?? 0) === 0
        ) {
            const rest = control.state.slice(control.state.start(first), control.state.end(0));
            const end = before.state.length();
            control.state.selectBlocks(0, 0);
            control.state.remove();
            before.state.edit(() => {
                // append the paragraph's text to the previous editor
                before.state.select(end);
                before.state.insert(rest);
                before.state.select(end);
            });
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
            const index = present(control.state.indexOf(block.key), `the line '${block.key}'`);
            control.state.select(control.state.end(index));
            control.focus();
        },
        drawn: (block) => redrawn().get(block.key) ?? 0,
    };

    // select a line as a block or a cell
    const isSelected = (block: TextBlock): boolean => control.selectedKeys().has(block.key);

    // show a placeholder in an empty line: the text's, else the type's title
    //  each block reads only its line, the caret's line and whether the text is empty
    const locale = useLocale();
    const isBlank = createMemo(() => control.rope().length === 0);
    const placeholderOf = (block: TextBlock): string | undefined => {
        // check whether the block has text
        const isEmpty = block.spans.length === 0 && control.state.contentOf(block) === "text";
        const { placeholder } = properties;

        // show the text's placeholder in an empty text and at the focused caret, else the title
        if (!isEmpty) {
            return undefined;
        } else if (isBlank() && placeholder !== undefined) {
            return placeholder;
        } else if (block.type === "paragraph" && isFocused() && caret() === block.key) {
            return placeholder;
        }

        return nameOf(block, locale());
    };

    // undo and redo through the page, since browsers take these keys in fields
    //  else leave the key to the editor
    const press = (event: KeyboardEvent) => {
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
            actions.start(history, untrack(control.content) ?? null);
        }
        // select the line's text, then every line
        else if (keyboard.matches("mod+a", event)) {
            event.preventDefault();
            control.state.selectAll();
        }
        // steer menus and selected blocks, then move between editors
        else if (!control.press(event)) {
            pass(event);
        }
    };

    // apply each input to the text instead of the DOM
    const input = (event: InputEvent) => {
        // leave selected blocks to their keys
        if (control.state.selected().kind === "blocks") {
            event.preventDefault();

            return;
        }

        // read the selection and the input's target range, then edit by input type
        follow();
        const element = untrack(control.content);
        const [range] = event.getTargetRanges?.() ?? [];
        const target = () =>
            range === undefined || element === undefined
                ? undefined
                : {
                      from: control.offsetAt(element, range.startContainer, range.startOffset),
                      to: control.offsetAt(element, range.endContainer, range.endOffset),
                  };
        switch (event.inputType) {
            case "insertText":
            case "insertReplacementText": {
                event.preventDefault();
                const replaced = event.inputType === "insertReplacementText" ? target() : undefined;
                if (replaced !== undefined) {
                    control.state.select(replaced.from, replaced.to);
                }
                control.state.write(event.data ?? event.dataTransfer?.getData("text/plain") ?? "");
                break;
            }
            case "insertFromDrop": {
                // paste a drop where it lands
                event.preventDefault();
                const dropped = target();
                if (dropped !== undefined) {
                    control.state.select(dropped.from);
                }
                if (event.dataTransfer !== null) {
                    control.paste(event.dataTransfer);
                }
                break;
            }
            case "insertParagraph": {
                event.preventDefault();
                control.split();
                break;
            }
            case "insertLineBreak": {
                // break the line, except in a single-line text
                event.preventDefault();
                if (!control.state.isLine) {
                    control.state.write("\n");
                }
                break;
            }
            case "deleteContentBackward":
            case "deleteContentForward": {
                event.preventDefault();
                control.state.erase(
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
                const mark = control.marks.find(({ type }) => type.name === name);
                if (mark !== undefined) {
                    control.apply(mark);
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
                actions.start(event.inputType === "historyUndo" ? undo : redo, element ?? null);
                break;
            }
            default: {
                // erase word, line and cut deletions, and refuse other inputs
                event.preventDefault();
                const erased = event.inputType.startsWith("delete") ? target() : undefined;
                if (erased !== undefined) {
                    control.state.select(erased.from, erased.to);
                    control.state.erase("backward");
                }
            }
        }
    };

    // write composed text, such as from an input method, once it ends
    const compose = (event: CompositionEvent) => {
        // note the selection when the composition starts
        if (event.type === "compositionstart") {
            follow();
            composed = { from: control.state.from(), to: control.state.to(), isTargeted: false };
        }
        // write the composed text, then render the lines again
        else if (composed !== undefined) {
            const { from, to } = composed;
            composed = undefined;
            control.state.select(from, to);
            control.state.write(event.data);
            redraw(control.state.lineIndex(from));
        }
    };

    // render again the top block that the composition changed
    const redraw = (index: number) => {
        // walk up to the top line and count one more render
        const lines = control.state.current();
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
        if (event.clipboardData !== null && control.copy(event.clipboardData)) {
            event.preventDefault();
            if (event.type === "cut") {
                control.state.erase("backward");
            }
        }
    };
    const paste = (event: ClipboardEvent) => {
        follow();
        event.preventDefault();
        if (event.clipboardData !== null) {
            control.paste(event.clipboardData);
        }
    };

    // sweep lines into a block selection from a press beside them
    const sweep = (event: PointerEvent) => {
        // start in a gutter of the content with the primary button
        const content = event.currentTarget;
        if (event.button !== 0 || event.target !== content || !(content instanceof Element)) {
            return;
        }
        const box = content.getBoundingClientRect();
        if (event.clientX > box.left + GUTTER && event.clientX < box.right - GUTTER) {
            return;
        }
        event.preventDefault();

        // select the lines the pointer crosses until it lifts
        const stopping = new AbortController();
        const { signal } = stopping;
        const start = event.clientY;
        control.sweep(start, start);
        control.focus();
        const page = content.ownerDocument;
        page.addEventListener("pointermove", (moved) => control.sweep(start, moved.clientY), {
            signal,
        });
        page.addEventListener("pointerup", () => stopping.abort(), { signal });
        page.addEventListener("pointercancel", () => stopping.abort(), { signal });
    };

    // render the rich text for editing
    return (
        <Text
            {...omit(properties, "placeholder", "xstyle")}
            blocks={control.blocks()}
            editing={editing}
            isOpen={(block) => control.isOpen(block)}
            onOpenChange={(block, isOpen) => control.open(block, isOpen)}
            onValueChange={(block, value) =>
                control.state.change(
                    present(control.state.indexOf(block.key), "a block's line"),
                    value,
                )
            }
            ref={control.setContent}
            contenteditable="true"
            role="textbox"
            aria-multiline="true"
            xstyle={[
                styles.content,
                control.selection().kind !== "text" && styles.blocking,
                contentMarker,
                properties.xstyle,
            ]}
            onBeforeInput={input}
            onKeyDown={press}
            onCopy={copy}
            onCut={copy}
            onPaste={paste}
            onFocusIn={() => setFocused(true)}
            onFocusOut={() => {
                setFocused(false);
                control.close();
            }}
            onCompositionStart={compose}
            onCompositionEnd={compose}
            onPointerDown={sweep}
        />
    );
}

/** Handle the table actions in a table. */
function tableHandlers(control: TextEditorControl): ((element: Element) => void)[] {
    // make new column identifiers from the page's randomness
    const { random } = useEnvironment();
    const column = () => Uuid.v4(random);
    const isTable = () => control.state.table() !== undefined;
    const header = (edge: "row" | "column") => {
        // flip the edge's header on the caret's table
        const table = control.state.table();
        if (table !== undefined) {
            const isHeader =
                edge === "row" ? table.value.hasHeaderRow : table.value.hasHeaderColumn;
            table.header(edge, !isHeader, control.state);
        }
    };

    return [
        handle(addRowAbove, {
            run: () => control.state.table()?.addRow("before", control.state),
            isEnabled: isTable,
        }),
        handle(addRowBelow, {
            run: () => control.state.table()?.addRow("after", control.state),
            isEnabled: isTable,
        }),
        handle(addColumnBefore, {
            run: () => control.state.table()?.addColumn("before", column(), control.state),
            isEnabled: isTable,
        }),
        handle(addColumnAfter, {
            run: () => control.state.table()?.addColumn("after", column(), control.state),
            isEnabled: isTable,
        }),
        handle(removeRows, {
            run: () => control.state.table()?.removeRows(control.state),
            isEnabled: isTable,
        }),
        handle(removeColumns, {
            run: () => control.state.table()?.removeColumns(control.state),
            isEnabled: isTable,
        }),
        handle(toggleHeaderRow, { run: () => header("row"), isEnabled: isTable }),
        handle(toggleHeaderColumn, { run: () => header("column"), isEnabled: isTable }),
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
    control: TextEditorControl,
    localization: Localization,
): (element: Element) => void {
    const kinds = () => control.kinds.filter((kind) => control.isTurnable(kind) === isTurned);

    return handle(action, {
        isEnabled: () => kinds().length > 0 && control.selection().kind !== "cells",
        choices: () =>
            kinds().map((kind) => ({
                value: kind.id,
                title: localization.render(kind.title),
                icon: kind.icon,
            })),
        chosen: () => {
            const kind = isTurned ? control.kind() : undefined;

            return kind === undefined ? [] : [kind.id];
        },
        accepts: ({ kind }) => kind === undefined || kinds().some((each) => each.id === kind),
        run: ({ values }) => {
            const kind = kinds().find((each) => each.id === values.kind);
            control.apply(present(kind, `the block kind '${values.kind}'`));
        },
    });
}

/** Handle coloring the selected text by a mark, or painting the selected cells' background. */
function onColor(
    action: typeof colorText,
    type: TextMarkType,
    control: TextEditorControl,
): (element: Element) => void {
    return handle(action, {
        isEnabled: () => control.text.schema.marks.has(type.name),
        chosen: () => {
            control.lines();

            return [control.state.markAt(type.name, control.state.from()) ?? "default"];
        },
        run: ({ values }) => {
            // paint cells in a table, else mark the text
            const hue = values.color === "default" ? null : values.color;
            const table = control.state.table();
            const isCells = control.state.selected().kind === "cells";
            if (type === TextType.background && isCells && table !== undefined) {
                table.paint(hue, control.state);
            } else {
                control.state.mark(type, hue);
            }
        },
    });
}

/** Handle toggling a mark, on while the whole selection has it. */
function onMark(mark: TextEditorMark, control: TextEditorControl): (element: Element) => void {
    return handle(mark.action, {
        isOn: () => {
            control.lines();
            const { anchor, head } = control.selection();

            return control.state.isMarked(
                mark.type.name,
                Math.min(anchor, head),
                Math.max(anchor, head),
            );
        },
        run: () => control.apply(mark),
    });
}

/** Handle the editor's actions on what its parts are on. */
function actionsOf(
    control: TextEditorControl,
    locale: Localization,
): ((element: Element) => void)[] {
    // leave block actions to the page in single-line texts, and line actions to tables in cells
    const isBlocks = () => !control.text.schema.isLine;
    const isLines = () => isBlocks() && control.selection().kind !== "cells";
    const isIndented = () => !control.state.isLine;

    return [
        placeItems({ targets: () => (isBlocks() ? control.items() : []) }),
        onKind(turnBlock, true, control, locale),
        onKind(insertBlock, false, control, locale),
        ...control.marks.map((mark) => onMark(mark, control)),
        onColor(colorText, TextType.color, control),
        onColor(colorBackground, TextType.background, control),
        handle(linkText, { run: () => control.link(), isEnabled: () => control.isLinkable() }),
        handle(duplicateBlock, { run: () => void control.state.duplicate(), isEnabled: isLines }),
        handle(removeBlock, { run: () => void control.state.remove(), isEnabled: isLines }),
        handle(moveBlock, {
            isEnabled: isLines,
            accepts: ({ direction }) => direction !== "left" && direction !== "right",
            run: ({ values }) => void control.state.move(values.direction === "up" ? -1 : 1),
        }),
        handle(indentLine, { run: () => void control.state.indent(1), isEnabled: isIndented }),
        handle(outdentLine, { run: () => void control.state.indent(-1), isEnabled: isIndented }),
        ...tableHandlers(control),
    ];
}
