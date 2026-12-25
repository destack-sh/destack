import type { TextInlineNode } from "@destack/object";
import * as style from "@destack/style";
import * as typography from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createContext,
    createEffect,
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import { Glyph } from "../glyph/index.ts";
import {
    ListBoxGroup,
    ListBoxGroupLabel,
    ListBoxItem,
    ListBoxItemDescription,
    type ListBoxElementProperties,
    Typeahead,
    TypeaheadState,
} from "../list-box/index.ts";
import type { AnchorBox } from "../position/index.ts";
import type { TextEditorBlock } from "./block.tsx";
import { type TextEditorState, useTextEditor } from "./state.ts";

/** The styles of an editor's menu. */
const styles = style.create({
    item: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    title: {
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    description: {
        display: "flex",
        flexShrink: 0,
        alignItems: "center",
        gap: space[2],
        marginInlineStart: "auto",
        color: color.mutedForeground,
    },
    icon: {
        width: "1em",
        height: "1em",
        fontSize: "1em",
        color: color.mutedForeground,
    },
});

/** The trigger of the menus that place blocks, which a table's cell does not take. */
const BLOCK_TRIGGER = "/";

/** A typeahead in an editor's text, such as a slash for blocks, and what its choices do. */
export class TextEditorMenuState {
    /** The trigger, search and list. */
    readonly typeahead: TypeaheadState;
    /** The trigger's box in the viewport, which places the menu. */
    readonly box: Accessor<AnchorBox | undefined>;
    /** Move the box. */
    readonly #setBox: (box: AnchorBox | undefined) => void;
    /** The editor. */
    readonly #editor: TextEditorState;
    /** Whether its choices place blocks. */
    readonly #isBlock: boolean;

    /** Follow the searches after a trigger in an editor's text, which an owner may answer. */
    constructor(
        editor: TextEditorState,
        trigger: string,
        onSearch: ((search: string) => void) | null,
        names: RegExp | undefined,
    ) {
        // filter the items by title and keywords unless an owner answers, and place the menu at the trigger
        const [box, setBox] = createSignal<AnchorBox | undefined>(undefined, { ownedWrite: true });
        this.typeahead = new TypeaheadState(trigger, onSearch, names);
        this.box = box;
        this.#setBox = (next) => void setBox(() => next);
        this.#editor = editor;
        this.#isBlock = trigger === BLOCK_TRIGGER;
    }

    /** Read the text before the caret outside code, and place the menu at its trigger. */
    update(): void {
        // read the line before a collapsed caret
        const editor = this.#editor;
        const caret = editor.state.from();
        const line = editor.state.lineAt(caret);
        const isPlaced = !this.#isBlock || !editor.state.isCell;
        const isSearching = isPlaced && caret === editor.state.to() && line.type !== "codeBlock";
        const before = isSearching
            ? editor.state.characters(editor.state.start(line), caret)
            : undefined;

        // follow the search, and stand at the trigger
        if (this.typeahead.read(before, caret)) {
            const start = this.typeahead.start();
            this.#setBox(editor.box(start, start + 1));
        }
    }

    /** Replace the trigger and search with an inline node and a space. */
    choose(node: TextInlineNode): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            editor.state.select(this.typeahead.start(), editor.state.from());
            editor.state.put(node);
            editor.state.write(" ");
        });
        this.#finish();
    }

    /** Replace the trigger and search with text and a space. */
    write(text: string): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            editor.state.select(this.typeahead.start(), editor.state.from());
            editor.state.write(`${text} `);
        });
        this.#finish();
    }

    /** Replace the trigger and search with a block kind or its lines. */
    apply(block: Pick<TextEditorBlock, "spans">): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            // erase them, on a new line if the line has other text
            const start = this.typeahead.start();
            editor.state.select(start, editor.state.from());
            editor.state.erase("backward");
            const index = editor.state.lineIndex(start);
            if (editor.state.start(editor.state.lineAt(start)) !== editor.state.end(index)) {
                editor.state.split();
            }

            // turn the line, or insert the block's lines
            editor.apply(block);
        });
        this.#finish();
    }

    /** Erase the trigger and search, then close the menu. */
    clear(): void {
        const editor = this.#editor;
        editor.state.edit(() => {
            editor.state.select(this.typeahead.start(), editor.state.from());
            editor.state.erase("backward");
        });
        this.#finish();
    }

    /** Close the menu and focus the text. */
    #finish(): void {
        this.typeahead.finish();
        untrack(this.#editor.content)?.focus();
    }
}

/** The menu's context. */
const TextEditorMenuContext = createContext<TextEditorMenuState | null>(null);

/** Read the menu's context, or fail outside a menu. */
export function useTextEditorMenu(): TextEditorMenuState {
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
    /** Find the items for the text after the trigger, else the menu filters its own. */
    readonly onSearch?: (search: string) => void;
    /** The names between two triggers, such as :rocket:, else any text up to a space. */
    readonly names?: RegExp;
    /** The menu items. */
    readonly children: JSX.Element;
}

/** Render a trigger's menu and replace the search with the chosen node. */
export function TextEditorMenu(properties: TextEditorMenuProperties): JSX.Element {
    // track the text and selection, and show the menu while searching
    const editor = useTextEditor();
    const locale = useLocale();
    const menu = new TextEditorMenuState(
        editor,
        untrack(() => properties.trigger),
        untrack(() => properties.onSearch) ?? null,
        untrack(() => properties.names),
    );
    editor.menu(menu.typeahead, () => locale().direction);
    createEffect(
        () => [editor.content(), editor.lines(), editor.selection()],
        () => menu.update(),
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
        window.addEventListener("scroll", () => menu.update(), options);
        window.addEventListener("resize", () => menu.update(), options);

        return () => stopping.abort();
    });

    return (
        <TextEditorMenuContext value={menu}>
            {/* Menu below the trigger, which leaves the focus in the text */}
            <Typeahead
                state={menu.typeahead}
                anchor={menu.box()}
                side="bottom"
                align="start"
                data-slot="text-editor-menu"
                aria-label={properties["aria-label"]}
            >
                {properties.children}
            </Typeahead>
        </TextEditorMenuContext>
    );
}

/** The properties of an item of an editor's menu. */
export interface TextEditorMenuItemProperties {
    /** Replace the trigger and search, such as with a mention or a new object's card. */
    readonly onSelect: (menu: TextEditorMenuState) => void;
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
            onSelect={() => properties.onSelect(menu)}
            xstyle={styles.item}
        >
            {properties.children}
        </ListBoxItem>
    );
}

/** Render an item's title on one line, cut where it is too long. */
export function TextEditorMenuItemTitle(properties: {
    /** The title, such as an object's. */
    readonly children: JSX.Element;
}): JSX.Element {
    return <span {...style.attrs(styles.title)}>{properties.children}</span>;
}

/** Render the details at an item's end, such as an object's identifier and type. */
export function TextEditorMenuItemDescription(
    properties: ListBoxElementProperties<JSX.HTMLAttributes<HTMLSpanElement>>,
): JSX.Element {
    return (
        <ListBoxItemDescription
            data-slot="text-editor-menu-item-description"
            {...properties}
            xstyle={[typography.text.sm, styles.description, properties.xstyle]}
        />
    );
}

/** Render the offered block kinds as menu items. */
export function TextEditorMenuBlocks(): JSX.Element {
    // read the menu, the editor and the locale
    const menu = useTextEditorMenu();
    const editor = useTextEditor();
    const locale = useLocale();
    const autocomplete = menu.typeahead.autocomplete;

    // list the kinds best match first, as the search ranks them by title and keywords
    const ranked = () =>
        autocomplete.rank(editor.kinds, (block) => [
            locale().render(block.title),
            ...block.keywords,
        ]);

    // file the kinds in their sections, in the order the first kind of each comes
    const sections = () => Map.groupBy(editor.kinds, (block) => block.category);

    return (
        // list the matches flat while a search ranks them, else in sections
        <Show
            when={autocomplete.isFiltering()}
            fallback={
                <For each={[...sections()]}>
                    {([category, blocks]) => (
                        <ListBoxGroup>
                            <ListBoxGroupLabel>{locale().render(category)}</ListBoxGroupLabel>
                            <For each={blocks}>
                                {(block) => <TextEditorMenuBlock block={block} />}
                            </For>
                        </ListBoxGroup>
                    )}
                </For>
            }
        >
            <For each={ranked()}>{(block) => <TextEditorMenuBlock block={block} />}</For>
        </Show>
    );
}

/** Render a menu item turning the line into one block kind. */
function TextEditorMenuBlock(properties: {
    /** The block kind. */
    readonly block: TextEditorBlock;
}): JSX.Element {
    const menu = useTextEditorMenu();
    const locale = useLocale();

    return (
        <ListBoxItem
            value={properties.block.id}
            textValue={locale().render(properties.block.title)}
            keywords={properties.block.keywords}
            onSelect={() => menu.apply(properties.block)}
            xstyle={styles.item}
        >
            <Glyph glyph={properties.block.icon} xstyle={styles.icon} />
            {locale().render(properties.block.title)}
        </ListBoxItem>
    );
}
