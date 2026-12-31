import { type TextBlock, type TextBlockNode } from "@destack/object";
import { createMemo, createSignal, For, type JSX, omit, untrack } from "@destack/view";
import type { ElementProperties } from "../render/index.ts";
import { Prose, type ProseSize } from "../prose/index.ts";
import "../prose/prose.css";
import { createReveal, type TextReveal } from "./reveal.ts";
import { TEXT_BLOCKS } from "./block.ts";
import {
    READING,
    type TextComponents,
    TextContext,
    type TextState,
    type TextEditing,
} from "./context.ts";
import { Chunk, createGroups, TextChunk } from "./flow.tsx";
import { TextHeading } from "./outline.ts";
import { useAnchorReveal } from "../scroll-area/anchor.ts";
import { PictureViewer } from "../viewer/index.ts";
import { TextPictures } from "./picture.tsx";

/** The properties of rich text, with the native element's attributes. */
export type TextProperties = Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "children"> &
    ElementProperties & {
        /** The blocks. */
        readonly blocks: readonly TextBlock[];
        /** The size of its body text, base by default. */
        readonly size?: ProseSize;
        /** Whether the text is still streaming. */
        readonly isStreaming?: boolean;
        /** The reveal of new text, by line by default. */
        readonly reveal?: TextReveal;
        /** The components; the kit's fill the rest. */
        readonly components?: TextComponents;
        /** Report whether an image address may load; none by default. */
        readonly allowsImage?: (source: string) => boolean;
        /** Handle a block value change, such as a todo's check. */
        readonly onValueChange?: (block: TextBlock, value: TextBlockNode["value"]) => void;
        /** The editing state, read-only by default. */
        readonly editing?: TextEditing;
        /** Report whether a toggle is open, which makes toggles controlled. */
        readonly isOpen?: (block: TextBlock) => boolean;
        /** Handle a toggle opening or closing. */
        readonly onOpenChange?: (block: TextBlock, isOpen: boolean) => void;
    };

/** Track open toggles by key, all closed at first. */
function createToggles(): Pick<TextState, "isOpen" | "open"> {
    const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });

    return {
        isOpen: (block) => opened().has(block.key),
        open: (block, isOpen) =>
            void setOpened((before) => {
                const next = new Set(before);
                if (isOpen) {
                    next.add(block.key);
                } else {
                    next.delete(block.key);
                }

                return next;
            }),
    };
}

/** Render rich text, each block by its type. */
export function Text(properties: TextProperties): JSX.Element {
    // reveal the text as it streams
    const rest = omit(
        properties,
        "blocks",
        "isStreaming",
        "reveal",
        "components",
        "allowsImage",
        "onValueChange",
        "editing",
        "isOpen",
        "onOpenChange",
    );
    const reveal = createReveal({
        blocks: () => properties.blocks,
        isStreaming: () => properties.isStreaming === true,
        unit: () => properties.reveal ?? "line",
    });

    // track toggles, or follow the controlled state
    const toggles = createToggles();
    const isOpen = (block: TextBlock) => properties.isOpen?.(block) ?? toggles.isOpen(block);
    const open = (block: TextBlock, isShown: boolean) =>
        properties.onOpenChange === undefined
            ? toggles.open(block, isShown)
            : properties.onOpenChange(block, isShown);

    // open the closed toggles around a heading the page scrolls to
    useAnchorReveal((key) => {
        const heading = TextHeading.list(properties.blocks).find(({ block }) => block.key === key);
        for (const block of heading?.path.filter((each) => !isOpen(each)) ?? []) {
            open(block, true);
        }
    });

    // draw the blocks by this state
    const pictures = new TextPictures(() => properties.blocks);
    const state: TextState = {
        components: () => ({
            ...properties.components,
            blocks: { ...TEXT_BLOCKS, ...properties.components?.blocks },
        }),
        allowsImage: (source) => properties.allowsImage?.(source) ?? false,
        isStreaming: () => properties.isStreaming === true,
        reveal,
        onValueChange: () => properties.onValueChange,
        editing: untrack(() => properties.editing) ?? READING,
        blocks: () => properties.blocks,
        isOpen,
        open,
        pictures,
    };

    // group the blocks, then cut the groups into chunks, reusing unchanged ones
    const groups = createGroups(() => reveal.blocks(), state.editing);
    const chunks = createMemo((before: readonly Chunk[] = []) => Chunk.cut(groups(), before));

    return (
        <TextContext value={state}>
            <Prose
                {...rest}
                aria-busy={properties.isStreaming === true ? "true" : undefined}
                data-streaming={properties.isStreaming === true ? "" : undefined}
            >
                {/* Chunks of the blocks, each laid out apart */}
                <For each={chunks()} keyed={(chunk) => chunk.key}>
                    {(chunk) => <TextChunk chunk={chunk()} />}
                </For>
            </Prose>

            {/* Viewer over the pictures */}
            <PictureViewer state={pictures.viewer} />
        </TextContext>
    );
}
