import { TextBlock, TextValue } from "@destack/object";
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
import { shapeOf, TextInline } from "./span.tsx";

/** The reveal animation of new text. */
export const rise = style.keyframes({
    from: { opacity: 0 },
});

/** The indent of nested blocks, as in a list. */
export const NESTED_INDENT = "1.5em";

/** The average groups per chunk: 10,000 blocks make ~160 chunks that an edit restyles alone. */
const CHUNK_GROUPS = 64;

/** The most groups per chunk: four times the average, which a hash cut passes in 2% of chunks. */
const CHUNK_LIMIT = 4 * CHUNK_GROUPS;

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
    // draw an empty line's placeholder outside its text, where a click finds no node
    placeholder: {
        "::before": {
            content: "attr(data-placeholder)",
            float: "inline-start",
            height: 0,
            color: color.mutedForeground,
            pointerEvents: "none",
        },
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
        animationTimingFunction: motion.easingEmphasised,
    },
    // reveal with the first line
    marked: {
        opacity: {
            default: 1,
            ":is(:has([data-slot=text-stretch]):not(:has([data-revealed])))": 0,
        },
        transitionDuration: motion.durationMedium,
        transitionProperty: "opacity",
        transitionTimingFunction: motion.easingEmphasised,
    },
    waiting: {
        opacity: { default: 0, ":is([data-revealed])": 1 },
        animationDuration: motion.durationMedium,
        animationName: { default: "none", ":is([data-revealed])": rise },
        animationTimingFunction: motion.easingEmphasised,
    },
    // a selected block, with the accent over its background
    selected: {
        borderRadius: radius[2],
        backgroundImage: SELECTED,
    },
    // a block with no text, whose selected look fills its margins too
    unit: {
        display: "flow-root",
    },
});

/** A single block, or the items of one list. */
export interface Group {
    /** The key. */
    readonly key: string;
    /** The list element and style, null for a single block. */
    readonly list: "bullet" | "number" | "todo" | null;
    /** The blocks. */
    readonly blocks: readonly TextBlock[];
}

/** Groups the browser lays out apart, so an edit in a long text restyles only their own. */
export interface Chunk {
    /** The key, from the first group. */
    readonly key: string;
    /** The groups. */
    readonly groups: readonly Group[];
}

/** Groups the browser lays out apart, so an edit in a long text restyles only their own. */
export const Chunk = {
    /** Cut groups into chunks where a key's hash says or one is full, reusing unchanged chunks. */
    cut(groups: readonly Group[], before: readonly Chunk[]): Chunk[] {
        // cut where a key's hash says or a chunk is full, never after a heading
        const chunks: { readonly key: string; readonly groups: Group[] }[] = [];
        for (const group of groups) {
            const last = chunks.at(-1);
            const previous = last?.groups.at(-1);
            const isDue =
                hashOf(group.key) % CHUNK_GROUPS === 0 || (last?.groups.length ?? 0) >= CHUNK_LIMIT;
            const isTruncated = isDue && previous?.blocks[0]?.type !== "heading";
            if (last === undefined || isTruncated) {
                chunks.push({ key: group.key, groups: [group] });
            } else {
                last.groups.push(group);
            }
        }

        // keep the chunks of before whose groups are the same
        const kept = new Map(before.map((chunk) => [chunk.key, chunk]));

        return chunks.map((chunk) => {
            const old = kept.get(chunk.key);
            const isSame =
                old !== undefined &&
                old.groups.length === chunk.groups.length &&
                old.groups.every((group, index) => group === chunk.groups[index]);

            return isSame ? old : chunk;
        });
    },
};

/** Render a chunk of a text's blocks in its own element. */
export function TextChunk(properties: {
    /** The chunk. */
    readonly chunk: Chunk;
}): JSX.Element {
    return (
        <div data-chunk="">
            <For each={properties.chunk.groups} keyed={(group) => group.key}>
                {(group) => <TextGroup group={group()} />}
            </For>
        </div>
    );
}

/** Render a sequence of blocks, with the items of each list in one list element. */
export function TextFlow(properties: {
    /** The blocks. */
    readonly blocks: readonly TextBlock[];
}): JSX.Element {
    // group the list items, reusing unchanged groups
    const { editing } = useContext(TextContext);
    const groups = createGroups(() => properties.blocks, editing);

    return (
        <For each={groups()} keyed={(group) => group.key}>
            {(group) => <TextGroup group={group()} />}
        </For>
    );
}

/** Render a group: a single block, or the items of one list in its list element. */
function TextGroup(properties: {
    /** The group. */
    readonly group: Group;
}): JSX.Element {
    return (
        <Show
            when={properties.group.list}
            fallback={<Block block={nth(properties.group.blocks, 0)} />}
        >
            {(list) => <List list={list()} blocks={properties.group.blocks} />}
        </Show>
    );
}

/** Group blocks as a text edits them, reusing unchanged groups. */
export function createGroups(
    blocks: () => readonly TextBlock[],
    editing: TextEditing,
): Accessor<readonly Group[]> {
    return createMemo((previous: readonly Group[] = []) => {
        // reuse each group whose blocks stay the same
        const kept = new Map(previous.map((group) => [group.key, group]));
        const next = groupsOf(blocks(), editing).map((group) => {
            const old = kept.get(group.key);
            const isSame =
                old !== undefined &&
                old.list === group.list &&
                old.blocks.length === group.blocks.length &&
                old.blocks.every((block, index) => block === group.blocks[index]);

            return isSame ? old : group;
        });

        // reuse the list while its groups stay the same
        const isSame =
            previous.length === next.length &&
            previous.every((group, index) => group === next[index]);

        return isSame ? previous : next;
    });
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
            {(block) => <Block block={block()} />}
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
                <ul
                    dir={TextBlock.direction(properties.blocks)}
                    {...style.attrs(properties.list === "todo" && styles.todos)}
                >
                    {items()}
                </ul>
            }
        >
            <ol dir={TextBlock.direction(properties.blocks)} start={start()}>
                {items()}
            </ol>
        </Show>
    );
}

/** Render a block by its type's component, else as a paragraph. */
function Block(properties: {
    /** The block. */
    readonly block: TextBlock;
}): JSX.Element {
    const { components } = useContext(TextContext);
    const view = untrack(() => components().blocks?.[properties.block.type]) ?? TextParagraphBlock;

    return createComponent(view, {
        get block() {
            return properties.block;
        },
    });
}

/** Render a block's line and its nested blocks. */
export function TextParagraphBlock(properties: TextBlockProperties): JSX.Element {
    return (
        <>
            <TextLine block={properties.block} />
            <Show when={properties.block.blocks.length > 0}>
                <div
                    dir={TextBlock.direction([properties.block])}
                    {...style.attrs(textStyles.nested)}
                >
                    <TextFlow blocks={properties.block.blocks} />
                </div>
            </Show>
        </>
    );
}

/**
 * Render a block's line: its spans in its element, or bare without one.
 *
 * A read-only text skips an empty line in a block with nested blocks, such as a quote.
 */
export function TextLine(properties: {
    /** The block. */
    readonly block: TextBlock;
    /** The element, a paragraph by default, null for the bare spans. */
    readonly element?: TextElement | null;
    /** The element's styles. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // show it while editing, with text, or without nested blocks
    const { editing } = useContext(TextContext);
    const isShown = () =>
        editing.isEditing ||
        properties.block.spans.length > 0 ||
        properties.block.blocks.length === 0;

    // leave out the element where none is given, or a span while reading
    const element = () => (properties.element === undefined ? "p" : properties.element);
    const isBare = () => element() === null || (!editing.isEditing && element() === "span");
    const Element = dynamic(() => element() ?? "span");

    return (
        <Show when={isShown()}>
            <Show when={!isBare()} fallback={<LineText block={properties.block} />}>
                <Element
                    {...editing.attributes(properties.block)}
                    dir={TextBlock.direction([properties.block])}
                    data-placeholder={editing.placeholder(properties.block)}
                    data-anchor={
                        HEADINGS.some((each) => each === element())
                            ? properties.block.key
                            : undefined
                    }
                    {...style.attrs(
                        properties.xstyle,
                        editing.placeholder(properties.block) !== undefined && styles.placeholder,
                        editing.isSelected(properties.block) &&
                            properties.block.type !== "tableCell" &&
                            textStyles.selected,
                    )}
                >
                    <LineText block={properties.block} />
                </Element>
            </Show>
        </Show>
    );
}

/** Render a line's text: its spans, and while editing a break for an empty row at its end. */
function LineText(properties: {
    /** The block. */
    readonly block: TextBlock;
}): JSX.Element {
    // the browser draws an empty last row only with a break after it
    const { editing } = useContext(TextContext);
    const isRowOpen = () => {
        const last = properties.block.spans.at(-1);

        return last === undefined || ("text" in last && last.text.endsWith("\n"));
    };

    return (
        <>
            <For each={properties.block.spans} keyed={false}>
                {(span) => <For each={[shapeOf(span())]}>{() => <TextInline span={span()} />}</For>}
            </For>
            <Show when={editing.isEditing && isRowOpen()}>
                <br />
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
                {...style.attrs(
                    textStyles.unit,
                    editing.isSelected(properties.block) && textStyles.selected,
                )}
            >
                {properties.children}
            </div>
        </Show>
    );
}
