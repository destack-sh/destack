import * as style from "@destack/style";
import { type Accessor, createMemo, createSignal, type JSX, type Setter } from "@destack/view";
import { createElementSize } from "@destack/view/primitives/resize-observer";

/** The style of a length's element: out of sight and out of the flow, as long as the length. */
const styles = style.create({
    element: (length: string) => ({
        position: "absolute",
        insetBlockStart: 0,
        insetInlineStart: 0,
        inlineSize: length,
        blockSize: 0,
        visibility: "hidden",
        pointerEvents: "none",
    }),
});

/** A CSS length read in pixels as the theme changes, from an element as long as it. */
export class Length {
    /** The length in pixels, none until the element is measured. */
    readonly pixels: Accessor<number | undefined>;
    /** The length, such as a size token. */
    readonly #length: Accessor<string>;
    /** Set the element that measures the length. */
    readonly #setElement: Setter<HTMLElement | undefined>;

    /** Measure a length, such as a size token. */
    constructor(length: Accessor<string>) {
        // follow the element's width as the length or the theme changes
        const [element, setElement] = createSignal<HTMLElement | undefined>(undefined, {
            ownedWrite: true,
        });
        const size = createElementSize(element);

        // read nothing before the element is in the document, which measures zero,
        //  one value for every reader until the next measure
        this.pixels = createMemo(() => {
            const width = size.width;

            return width !== null && element()?.isConnected === true ? width : undefined;
        });
        this.#length = length;
        this.#setElement = setElement;
    }

    /** Render the element that measures the length, inside the element whose theme sets it. */
    render(): JSX.Element {
        return (
            <div
                data-slot="length"
                aria-hidden="true"
                ref={(element) => this.#setElement(element)}
                {...style.attrs(styles.element(this.#length()))}
            />
        );
    }
}
