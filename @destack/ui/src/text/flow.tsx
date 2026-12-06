import { type TextBlock, TextValue } from "@destack/object";
import { nth } from "@destack/schema";
import * as style from "@destack/style";
import { color, motion, radius, swatch } from "@destack/theme/tokens.stylex";
import {
    createComponent,
    createMemo,
    dynamic,
    For,
    type Accessor,
    type JSX,
    Show,
    untrack,
    useContext,
} from "@destack/view";
import { type TextBlockProperties, TextContext, type TextEditing } from "./context.ts";
import { SpanView, shapeOf } from "./span.tsx";

/** The reveal animation of new text. */
export const rise = style.keyframes({
    from: { opacity: 0 },
});

/** The indent of nested blocks, as in a list. */
export const NESTED_INDENT = "1.5em";

/** The average groups per page: 10,000 blocks make ~160 pages of ~64 rows. */
const PAGE_GROUPS = 64;

/** The FNV-1a offset basis. */
const HASH_BASIS = 0x81_1c_9d_c5;

/** The FNV-1a prime. */
const HASH_PRIME = 0x01_00_01_93;

/** The accent layer over a selected block or cell, lighter than text selection. */
const SELECTED = `linear-gradient(color-mix(in oklab, ${swatch.accentSolid} 15%, transparent) 0 0)`;

/** The heading elements by level. */
export const HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

/** The elements of a block's text. */
export type TextElement = "p" | "span" | "div" | "pre" | (typeof HEADINGS)[number];

/** The styles of blocks in a text. */
const styles = style.create({
    todos: {
        paddingInlineStart: 0,
        listStyleType: "none",
    },
    // an empty block's placeholder, over its text element
    placeholder: {
        position: "absolute",
        color: color.mutedForeground,
        pointerEvents: "none",
        userSelect: "none",
    },
    frame: {
        position: "relative",
    },
});

/** The styles of all block kinds. */
export const textStyles = style.create({
    // indent nested blocks outside lists
    nested: {
        paddingInlineStart: NESTED_INDENT,
    },
    // a theme color on a block or text
    tinted: (background: string) => ({
        backgroundColor: background,
    }),
    fading: {
        animationDuration: motion.durationMedium,
        animationName: rise,
        animationTimingFunction: "ease-out",
    },
    // reveal with the first line
    marked: {
        opacity: {
            default: 1,
            ":is(:has([data-slot=text-stretch]):not(:has([data-revealed])))": 0,
        },
        transitionDuration: motion.durationLong,
        transitionProperty: "opacity",
        transitionTimingFunction: "ease-out",
    },
    waiting: {
        opacity: { default: 0, ":is([data-revealed])": 1 },
        animationDuration: motion.durationLong,
        animationName: { default: "none", ":is([data-revealed])": rise },
        animationTimingFunction: "ease-out",
    },
    // a selected block, with the accent over its background
    selected: {
        borderRadius: radius[2],
        backgroundImage: SELECTED,
    },
});

/** A single block, or the items of one list. */
interface Group {
    /** The key. */
    readonly key: string;
    /** The list element and style, null for a single block. */
    readonly list: "bullet" | "number" | "todo" | null;
    /** The blocks. */
    readonly blocks: readonly TextBlock[];
}

/** Groups rendered in one element; a hashed key starts each page so edits stay local. */
interface Page {
    /** The key, from the first group. */
    readonly key: string;
    /** The groups. */
    readonly groups: readonly Group[];
}

/** Render a text's blocks in pages, so an edit renders one page again. */
export function Pages(properties: {
    /** The blocks. */
    readonly blocks: readonly TextBlock[];
}): JSX.Element {
    // cut the groups into pages, reusing unchanged pages
    const groups = useGroups(() => properties.blocks);
    const pages = createMemo((previous: readonly Page[] = []) => {
        const kept = new Map(previous.map((page) => [page.key, page]));

        return pagesOf(groups()).map((page) => {
            const old = kept.get(page.key);
            const isSame =
                old !== undefined &&
                old.groups.length === page.groups.length &&
                old.groups.every((group, index) => group === page.groups[index]);

            return isSame ? old : page;
        });
    });

    return (
        <For each={pages()} keyed={(page) => page.key}>
            {(page) => (
                <div data-page="">
                    <Groups groups={page().groups} />
                </div>
            )}
        </For>
    );
}

/** Render nested blocks, with list items grouped. */
export function TextBlocks(properties: {
    /** The blocks. */
    readonly blocks: readonly TextBlock[];
}): JSX.Element {
    const groups = useGroups(() => properties.blocks);

    return <Groups groups={groups()} />;
}

/** Render groups, with list items in one list. */
function Groups(properties: {
    /** The groups. */
    readonly groups: readonly Group[];
}): JSX.Element {
    return (
        <For each={properties.groups} keyed={(group) => group.key}>
            {(group) => (
                <Show when={group().list} fallback={<BlockView block={nth(group().blocks, 0)} />}>
                    {(list) => <List list={list()} blocks={group().blocks} />}
                </Show>
            )}
        </For>
    );
}

/** Group blocks, reusing unchanged groups. */
function useGroups(blocks: () => readonly TextBlock[]): Accessor<readonly Group[]> {
    const { editing } = useContext(TextContext);

    return createMemo((previous: readonly Group[] = []) => {
        const kept = new Map(previous.map((group) => [group.key, group]));

        return groupsOf(blocks(), editing).map((group) => {
            const old = kept.get(group.key);
            const isSame =
                old !== undefined &&
                old.list === group.list &&
                old.blocks.length === group.blocks.length &&
                old.blocks.every((block, index) => block === group.blocks[index]);

            return isSame ? old : group;
        });
    });
}

/** Cut groups into pages where a key's hash says, never after a heading. */
function pagesOf(groups: readonly Group[]): Page[] {
    const pages: { readonly key: string; readonly groups: Group[] }[] = [];
    for (const group of groups) {
        // start a page at a cut, else append to the last page
        const last = pages.at(-1);
        const before = last?.groups.at(-1);
        const isCut =
            hashOf(group.key) % PAGE_GROUPS === 0 && before?.blocks[0]?.type !== "heading";
        if (last === undefined || isCut) {
            pages.push({ key: group.key, groups: [group] });
        } else {
            last.groups.push(group);
        }
    }

    return pages;
}

/** Hash a key with 32-bit FNV-1a. */
function hashOf(key: string): number {
    let hash = HASH_BASIS;
    for (let index = 0; index < key.length; index += 1) {
        hash = Math.imul(hash ^ key.charCodeAt(index), HASH_PRIME);
    }

    return hash >>> 0;
}

/** Build a block's render key, which changes with its type. */
function keyOf(block: TextBlock, editing: TextEditing): string {
    return `${block.type} ${block.key} ${String(editing.drawn(block))}`;
}

/** Group blocks by their lists. */
function groupsOf(blocks: readonly TextBlock[], editing: TextEditing): Group[] {
    const groups: (Group & { readonly blocks: TextBlock[] })[] = [];
    for (const block of blocks) {
        const list = listOf(block);
        const last = groups.at(-1);
        if (last !== undefined && list !== null && last.list === list) {
            last.blocks.push(block);
        } else {
            groups.push({ key: keyOf(block, editing), list, blocks: [block] });
        }
    }

    return groups;
}

/** Read a block's list, null for other blocks. */
function listOf({ type, value }: TextBlock): Group["list"] {
    if (type === "todo") {
        return "todo";
    }

    return type === "list" ? TextValue.list.parse(value).style : null;
}

/** Render a list and its items. */
function List(properties: {
    /** The list element and style. */
    readonly list: NonNullable<Group["list"]>;
    /** The items. */
    readonly blocks: readonly TextBlock[];
}): JSX.Element {
    // render each item by type, keyed by type
    const { editing } = useContext(TextContext);
    const items = () => (
        <For each={properties.blocks} keyed={(block) => keyOf(block, editing)}>
            {(block) => <BlockView block={block()} />}
        </For>
    );
    const start = () => {
        const item = TextValue.list.parse(nth(properties.blocks, 0).value);

        return item.style === "number" && item.start !== 1 ? item.start : undefined;
    };

    return (
        <Show
            when={properties.list === "number"}
            fallback={
                <ul {...style.attrs(properties.list === "todo" && styles.todos)}>{items()}</ul>
            }
        >
            <ol start={start()}>{items()}</ol>
        </Show>
    );
}

/** Render a block by its type's component, else as a paragraph. */
function BlockView(properties: {
    /** The block. */
    readonly block: TextBlock;
}): JSX.Element {
    const { components } = useContext(TextContext);
    const view = untrack(() => components().blocks?.[properties.block.type]) ?? ParagraphView;

    return createComponent(view, {
        get block() {
            return properties.block;
        },
    });
}

/** Render a block's text and its nested blocks. */
export function ParagraphView(properties: TextBlockProperties): JSX.Element {
    return (
        <>
            <TextSpans block={properties.block} />
            <Show when={properties.block.blocks.length > 0}>
                <div {...style.attrs(textStyles.nested)}>
                    <TextBlocks blocks={properties.block.blocks} />
                </div>
            </Show>
        </>
    );
}

/**
 * Render the element of a block's text.
 *
 * A read-only text skips an empty element in a block with nested blocks, such as a quote.
 */
export function TextSpans(properties: {
    /** The block. */
    readonly block: TextBlock;
    /** The element, a paragraph by default. */
    readonly element?: TextElement;
    /** The element's styles. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // show it while editing, with text, or without nested blocks
    const { editing } = useContext(TextContext);
    const isShown = () =>
        editing.isEditing ||
        properties.block.spans.length > 0 ||
        properties.block.blocks.length === 0;
    const Element = dynamic(() => properties.element ?? "p");

    return (
        <Show when={isShown()}>
            <Show
                when={editing.isEditing || properties.element !== "span"}
                fallback={<Spans block={properties.block} />}
            >
                <Element
                    {...editing.attributes(properties.block)}
                    data-heading={
                        HEADINGS.some((each) => each === properties.element)
                            ? properties.block.key
                            : undefined
                    }
                    {...style.attrs(
                        properties.xstyle,
                        editing.placeholder(properties.block) !== undefined && styles.frame,
                        editing.isSelected(properties.block) &&
                            properties.block.type !== "tableCell" &&
                            textStyles.selected,
                    )}
                >
                    <Spans block={properties.block} />
                </Element>
            </Show>
        </Show>
    );
}

/** Render a block's spans, or a placeholder for an empty one while editing. */
export function Spans(properties: {
    /** The block. */
    readonly block: TextBlock;
}): JSX.Element {
    const { editing } = useContext(TextContext);

    return (
        <>
            <Show when={editing.placeholder(properties.block)}>
                {(placeholder) => (
                    <span
                        data-decoration=""
                        data-placeholder=""
                        contenteditable="false"
                        {...style.attrs(styles.placeholder)}
                    >
                        {placeholder()}
                    </span>
                )}
            </Show>
            <Show when={properties.block.spans.length > 0} fallback={editing.isEditing && <br />}>
                <For each={properties.block.spans} keyed={false}>
                    {(span) => (
                        <For each={[shapeOf(span())]}>{() => <SpanView span={span()} />}</For>
                    )}
                </For>
            </Show>
        </>
    );
}

/** Render a block with no text as one unit. */
export function TextVoid(properties: {
    /** The block. */
    readonly block: TextBlock;
    /** The content. */
    readonly children: JSX.Element;
}): JSX.Element {
    const { editing } = useContext(TextContext);

    return (
        <Show when={editing.isEditing} fallback={properties.children}>
            <div
                {...editing.attributes(properties.block)}
                contenteditable="false"
                {...style.attrs(editing.isSelected(properties.block) && textStyles.selected)}
            >
                {properties.children}
            </div>
        </Show>
    );
}
