import { type TextBlock } from "@destack/object";
import { type Accessor, onCleanup } from "@destack/view";
import { type ViewerPicture, ViewerState } from "../viewer/index.ts";

/** The pictures of a text, in reading order, and the viewer showing them. */
export class TextPictures {
    /** The viewer over the pictures. */
    readonly viewer: ViewerState<ViewerPicture>;
    /** The pictures shown, by their block's key. */
    readonly #shown: Map<string, ViewerPicture>;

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
    add(picture: ViewerPicture): (element: HTMLElement) => void {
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
    open(picture: ViewerPicture, event?: Event & { readonly currentTarget: HTMLElement }): void {
        this.viewer.open(picture, event);
    }

    /** Walk blocks and the blocks in them, in reading order. */
    static *#walk(blocks: readonly TextBlock[]): Generator<TextBlock> {
        for (const block of blocks) {
            yield block;
            yield* TextPictures.#walk(block.blocks);
        }
    }
}
