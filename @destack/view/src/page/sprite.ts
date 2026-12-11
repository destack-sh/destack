import type { IconSpriteTarget } from "@destack/icon";

/** A browser document's sprite: symbols appended to its sprite element. */
export class IconSpriteDocument implements IconSpriteTarget {
    /** The attributes of a page's sprite element: present for masks, yet drawn nowhere. */
    static readonly ATTRIBUTES = {
        xmlns: "http://www.w3.org/2000/svg",
        "aria-hidden": "true",
        style: "position:absolute;width:0;height:0;overflow:hidden",
        "data-sprite": "",
    } as const;

    /** The document the symbols go into. */
    readonly #document: Document;

    /** Append symbols to a document. */
    constructor(document: Document) {
        this.#document = document;
    }

    /** Report whether the document holds a symbol. */
    has(id: string): boolean {
        return this.#document.getElementById(id) !== null;
    }

    /** Append a symbol to the document's sprite element. */
    append(symbol: string): void {
        this.#upsert().insertAdjacentHTML("beforeend", symbol);
    }

    /** Find the document's sprite element, else create it at the end of the body. */
    #upsert(): Element {
        // find the sprite element the page's document rendered
        const found = this.#document.body.querySelector(":scope > svg[data-sprite]");
        if (found !== null) {
            return found;
        }

        // create one for a page rendered without it
        const created = this.#document.createElementNS(IconSpriteDocument.ATTRIBUTES.xmlns, "svg");
        for (const [name, value] of Object.entries(IconSpriteDocument.ATTRIBUTES)) {
            created.setAttribute(name, value);
        }
        this.#document.body.append(created);

        return created;
    }
}

/** A server render's sprite: symbols held until the stream writes them before the body's end. */
export class IconSpriteStream implements IconSpriteTarget {
    /** The symbols appended since the last take. */
    readonly #symbols: string[] = [];

    /** Report whether the stream holds a symbol, which it never does before writing it. */
    has(): boolean {
        return false;
    }

    /** Hold a symbol for the stream. */
    append(symbol: string): void {
        this.#symbols.push(symbol);
    }

    /** Take the symbols held since the last take, as one sprite element, empty for none. */
    take(): string {
        // take nothing when no symbol waits
        const symbols = this.#symbols.splice(0);
        if (symbols.length === 0) {
            return "";
        }

        // wrap the symbols in a sprite element
        const attributes = Object.entries(IconSpriteDocument.ATTRIBUTES).map(([name, value]) =>
            value === "" ? name : `${name}="${value}"`,
        );

        return `<svg ${attributes.join(" ")}>${symbols.join("")}</svg>`;
    }
}
