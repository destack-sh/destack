import { type Direction, t } from "@destack/locale";
import type { TextInlineNode } from "@destack/object";
import * as style from "@destack/style";
import { color, size, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    For,
    type JSX,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { AutocompleteContext, AutocompleteControl } from "../autocomplete/index.ts";
import { Glyph } from "../glyph/index.ts";
import { ListBox, ListBoxControl, ListBoxEmpty, ListBoxItem } from "../list-box/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import type { AnchorBox } from "../position/index.ts";
import type { TextEditorBlock } from "./block.tsx";
import { type TextEditorControl, useTextEditor } from "./control.ts";

/** The styles of an editor's menu. */
const styles = style.create({
    content: {
        width: `calc(56 * ${space[1]})`,
        maxHeight: `calc(10 * ${size[3]})`,
        overflowY: "auto",
    },
    item: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    icon: {
        color: color.mutedForeground,
    },
});

/** A search after a trigger in an editor's text, such as a slash, and its menu. */
export class TextEditorMenuControl {
    /** The search text. */
    readonly autocomplete: AutocompleteControl;
    /** The list of choices. */
    readonly list: ListBoxControl;
    /** The trigger and search before the caret, undefined without one. */
    readonly search: Accessor<string | undefined>;
    /** The trigger's box in the viewport, which places the menu. */
    readonly box: Accessor<AnchorBox | undefined>;
    /** Move the box. */
    readonly #setBox: (box: AnchorBox | undefined) => void;
    /** The editor. */
    readonly #editor: TextEditorControl;
    /** The trigger and search before the caret. */
    readonly #pattern: RegExp;
    /** Set the search. */
    readonly #setSearch: (search: string | undefined) => void;
    /** The trigger's offset. */
    #start: number;
    /** The offset of a closed trigger, which stays closed. */
    #closed: number | undefined;

    /** Track the searches after a trigger in an editor's text. */
    constructor(editor: TextEditorControl, trigger: string) {
        // filter the blocks by title and keywords
        const [search, setSearch] = createSignal<string | undefined>(undefined, {
            ownedWrite: true,
        });
        this.search = search;
        this.#setSearch = (next) => void setSearch(() => next);
        const [box, setBox] = createSignal<AnchorBox | undefined>(undefined, { ownedWrite: true });
        this.box = box;
        this.#setBox = (next) => void setBox(() => next);
        this.autocomplete = new AutocompleteControl({
            get value() {
                return search() ?? "";
            },
        });
        this.list = new ListBoxControl({ autocomplete: this.autocomplete });
        this.#editor = editor;
        const escaped = RegExp.escape(trigger);
        this.#pattern = new RegExp(`(?:^|\\s)${escaped}((?:(?!${escaped})\\S)*)$`, "u");
        this.#start = 0;
        this.#closed = undefined;
    }

    /** Update the search and box from the text before the caret, outside code. */
    update(): void {
        // find a trigger at a word's start before a collapsed caret
        const editor = this.#editor;
        const caret = editor.state.from();
        const line = editor.state.lineAt(caret);
        const before = editor.state.characters(editor.state.start(line), caret);
        const isSearching = caret === editor.state.to() && line.type !== "codeBlock";
        const search = isSearching ? this.#pattern.exec(before)?.[1] : undefined;
        const start = search === undefined ? undefined : caret - search.length - 1;

        // show the search, unless the person closed this trigger
        if (search === undefined || start === undefined || start === this.#closed) {
            this.#setSearch(undefined);
        } else {
            this.#closed = undefined;
            this.#start = start;
            this.#setBox(editor.box(start, start + 1));
            if (search !== untrack(this.search)) {
                this.#setSearch(search);
                this.list.focus.reset();
            }
        }
    }

    /** Close the menu for this trigger. */
    close(): void {
        this.#closed = untrack(this.search) === undefined ? undefined : this.#start;
        this.#setSearch(undefined);
    }

    /** Handle a key in the open menu, and report whether it did. */
    press(event: KeyboardEvent, direction: Direction): boolean {
        // skip keys while closed
        if (untrack(this.search) === undefined || event.isComposing) {
            return false;
        }

        // close on Escape, choose on Tab or Enter, and move with arrows
        if (event.key === "Escape") {
            event.preventDefault();
            this.close();

            return true;
        } else if (event.key === "Tab" && !event.shiftKey) {
            const active = this.list.focus.current();
            if (active === undefined) {
                return false;
            }
            event.preventDefault();
            this.list.choose(active);

            return true;
        }

        return this.autocomplete.steer(event, direction);
    }

    /** Replace the trigger and search with an inline node and a space. */
    choose(node: TextInlineNode): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            editor.state.select(this.#start, editor.state.from());
            editor.state.put(node);
            editor.state.write(" ");
        });
        this.#finish();
    }

    /** Replace the trigger and search with a block kind. */
    apply(block: TextEditorBlock): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            // erase them, on a new line if the line has other text
            editor.state.select(this.#start, editor.state.from());
            editor.state.erase("backward");
            const index = editor.state.lineIndex(this.#start);
            if (editor.state.start(editor.state.lineAt(this.#start)) !== editor.state.end(index)) {
                editor.state.split();
            }

            // turn the line, or insert the block's lines
            editor.apply(block);
        });
        this.#finish();
    }

    /** Close the menu and focus the text. */
    #finish(): void {
        this.#setSearch(undefined);
        untrack(this.#editor.content)?.focus();
    }
}

/** The menu's context. */
const TextEditorMenuContext = createContext<TextEditorMenuControl | null>(null);

/** Read the menu's context, or fail outside a menu. */
function useTextEditorMenu(): TextEditorMenuControl {
    const menu = useContext(TextEditorMenuContext);
    if (menu === null) {
        throw new TypeError("a text editor's menu items need a menu around them");
    }

    return menu;
}

/** The properties of an editor's menu. */
export interface TextEditorMenuProperties {
    /** The trigger characters, such as a slash for blocks. */
    readonly trigger: string;
    /** The accessible label, such as Blocks. */
    readonly "aria-label": string;
    /** The menu items. */
    readonly children: JSX.Element;
}

/** Render a trigger's menu and replace the search with the chosen node. */
export function TextEditorMenu(properties: TextEditorMenuProperties): JSX.Element {
    // track the text and selection, and show the menu while searching
    const editor = useTextEditor();
    const locale = useLocale();
    const control = new TextEditorMenuControl(
        editor,
        untrack(() => properties.trigger),
    );
    editor.menu(control, () => locale.direction);
    createEffect(
        () => [editor.content(), editor.lines(), editor.selection()],
        () => control.update(),
    );

    // place the menu again on scroll and resize
    createEffect(editor.content, (element) => {
        // wait for the window
        const window = element?.ownerDocument.defaultView;
        if (window === undefined || window === null) {
            return undefined;
        }

        // measure the trigger on each scroll and resize
        const stopping = new AbortController();
        const options = { signal: stopping.signal, capture: true, passive: true };
        window.addEventListener("scroll", () => control.update(), options);
        window.addEventListener("resize", () => control.update(), options);

        return () => stopping.abort();
    });

    return (
        <TextEditorMenuContext value={control}>
            {/* Menu below the trigger, which leaves the focus in the text */}
            <Popover open={control.search() !== undefined}>
                <PopoverContent
                    popover="manual"
                    anchor={control.box()}
                    side="bottom"
                    align="start"
                    width="fit"
                    data-slot="text-editor-menu"
                    aria-label={properties["aria-label"]}
                    xstyle={styles.content}
                >
                    <AutocompleteContext value={control.autocomplete}>
                        <ListBox control={control.list} aria-label={properties["aria-label"]}>
                            {properties.children}
                            <ListBoxEmpty>
                                {locale.render(t.context("title")`No results.`)}
                            </ListBoxEmpty>
                        </ListBox>
                    </AutocompleteContext>
                </PopoverContent>
            </Popover>
        </TextEditorMenuContext>
    );
}

/** The properties of an item of an editor's menu. */
export interface TextEditorMenuItemProperties {
    /** The inline node to insert, such as a mention. */
    readonly node: TextInlineNode;
    /** The title to search by. */
    readonly textValue: string;
    /** Other search words, such as h1. */
    readonly keywords?: readonly string[];
    /** The item's content, such as an icon and title. */
    readonly children: JSX.Element;
}

/** Render a menu item. */
export function TextEditorMenuItem(properties: TextEditorMenuItemProperties): JSX.Element {
    const menu = useTextEditorMenu();

    return (
        <ListBoxItem
            value={properties.textValue}
            textValue={properties.textValue}
            keywords={properties.keywords ?? []}
            onSelect={() => menu.choose(properties.node)}
            xstyle={styles.item}
        >
            {properties.children}
        </ListBoxItem>
    );
}

/** Render the offered block kinds as menu items. */
export function TextEditorMenuBlocks(): JSX.Element {
    // read the menu, the editor and the locale
    const menu = useTextEditorMenu();
    const editor = useTextEditor();
    const locale = useLocale();

    return (
        <For each={editor.kinds}>
            {(block) => (
                <ListBoxItem
                    value={block.id}
                    textValue={locale.render(block.title)}
                    keywords={block.keywords}
                    onSelect={() => menu.apply(block)}
                    xstyle={styles.item}
                >
                    <Glyph glyph={block.icon} xstyle={styles.icon} />
                    {locale.render(block.title)}
                </ListBoxItem>
            )}
        </For>
    );
}
