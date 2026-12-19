import { type TextBlock } from "@destack/object";
import { present } from "@destack/schema";
import { type Accessor, type JSX, onCleanup, Show } from "@destack/view";
import * as style from "@destack/style";
import {
    Viewer,
    ViewerActions,
    ViewerClose,
    ViewerCount,
    ViewerDownload,
    ViewerHeader,
    ViewerNext,
    ViewerPrevious,
    ViewerStage,
    ViewerState,
    ViewerTitle,
    ViewerZoom,
} from "../viewer/index.ts";

/** A picture in a text, which the text's viewer shows. */
export interface TextPicture {
    /** The key of its block. */
    readonly key: string;
    /** The address of the image. */
    readonly source: string;
    /** The text standing for the image. */
    readonly alternative: string;
    /** The image showing it in the text. */
    readonly element: () => HTMLImageElement | undefined;
}

/** The pictures of a text, in reading order, and the viewer showing them. */
export class TextPictures {
    /** The viewer over the pictures. */
    readonly viewer: ViewerState<TextPicture>;
    /** The pictures shown, by their block's key. */
    readonly #shown: Map<string, TextPicture>;

    /** Show the pictures among a text's blocks. */
    constructor(blocks: Accessor<readonly TextBlock[]>) {
        // show the blocks that are pictures, in the text's order
        this.#shown = new Map();
        this.viewer = new ViewerState({
            items: () =>
                [...TextPictures.#walk(blocks())].flatMap((block) => {
                    const picture = this.#shown.get(block.key);

                    return picture === undefined ? [] : [picture];
                }),
            key: (picture) => picture.key,
        });
    }

    /** Add a picture until its owner unmounts, returning the ref of its image. */
    add(picture: TextPicture): (element: HTMLElement) => void {
        // list it, then unlist it on cleanup
        this.#shown.set(picture.key, picture);
        onCleanup(() => {
            if (this.#shown.get(picture.key) === picture) {
                this.#shown.delete(picture.key);
            }
        });

        return this.viewer.thumbnail(picture);
    }

    /** Open the viewer at a picture. */
    open(picture: TextPicture, event?: Event & { readonly currentTarget: HTMLElement }): void {
        this.viewer.open(picture, event);
    }

    /** Read a picture's width over its height, from its image as loaded, else as laid out. */
    static ratio(picture: TextPicture): number {
        // read the image the text shows it by
        const image = present(picture.element(), `the image of '${picture.key}'`);

        // take the loaded size, else the size on the page
        return image.naturalHeight > 0
            ? image.naturalWidth / image.naturalHeight
            : image.offsetWidth / image.offsetHeight;
    }

    /** Walk blocks and the blocks in them, in reading order. */
    static *#walk(blocks: readonly TextBlock[]): Generator<TextBlock> {
        for (const block of blocks) {
            yield block;
            yield* TextPictures.#walk(block.blocks);
        }
    }
}

/** Render the viewer over a text's pictures. */
export function TextPictureViewer(properties: { readonly pictures: TextPictures }): JSX.Element {
    const viewer = properties.pictures.viewer;

    // mount the viewer only while it shows, as most texts never open it
    return (
        <Show when={viewer.dialog.state.isPresent()}>
            <Viewer state={viewer}>
                {(picture) => (
                    <>
                        {/* Title, count and actions */}
                        <ViewerHeader>
                            <ViewerTitle>{picture().alternative}</ViewerTitle>
                            <ViewerCount />
                            <ViewerActions>
                                <ViewerDownload
                                    href={picture().source}
                                    name={picture().alternative}
                                />
                                <ViewerClose />
                            </ViewerActions>
                        </ViewerHeader>

                        {/* Image */}
                        <ViewerStage state={viewer}>
                            {(shown) => (
                                <ViewerZoom ratio={TextPictures.ratio(shown())}>
                                    <img
                                        src={shown().source}
                                        alt={shown().alternative}
                                        {...style.attrs(styles.image)}
                                    />
                                </ViewerZoom>
                            )}
                        </ViewerStage>

                        {/* Steps */}
                        <ViewerPrevious />
                        <ViewerNext />
                    </>
                )}
            </Viewer>
        </Show>
    );
}

/** The styles of a text's viewer. */
const styles = style.create({
    // an image filling its zoom
    image: {
        display: "block",
        inlineSize: "100%",
        blockSize: "100%",
        objectFit: "contain",
    },
});
