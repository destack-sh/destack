import { IconDrawing, type IconSheetName } from "./icon.ts";
import type { IconLibrary } from "../library/library.ts";
import type { IconName, IconReference } from "../name/name.ts";

/** The root of a document's symbols: present for masks, yet drawn nowhere. */
const SPRITE_ROOT =
    '<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">';

/** The named icons one page draws, as symbols its document holds once each. */
export class IconSprite {
    /** The icons the page draws, whose symbols the sprite holds. */
    readonly library: IconLibrary;
    /** The document the sprite adds symbols to in a browser, absent on a server. */
    readonly #document: Document | undefined;
    /** The named icons drawn, by their symbol's id in the document. */
    readonly #used = new Map<string, Exclude<IconName, IconReference>>();
    /** The ids of the symbols written so far. */
    readonly #written = new Set<string>();

    /** Start a page's sprite, adding symbols to its document in a browser. */
    constructor(library: IconLibrary, document?: Document) {
        this.library = library;
        this.#document = document;
    }

    /** Draw a named icon, answering the id of its symbol in the document. */
    use(icon: Exclude<IconName, IconReference>): string {
        // note the icon once, adding its symbol to a browser's document
        const id = IconSprite.#id(icon);
        if (!this.#used.has(id)) {
            this.#used.set(id, icon);
            if (this.#document !== undefined) {
                this.#add(this.#document, id, icon).catch(reportError);
            }
        }

        return id;
    }

    /** Write the symbols drawn since the last write as markup, empty for none. */
    write(): string {
        // take the symbols not written yet
        const symbols: string[] = [];
        for (const [id, icon] of this.#used) {
            if (!this.#written.has(id)) {
                this.#written.add(id);
                symbols.push(this.#symbol(icon));
            }
        }

        return symbols.length === 0 ? "" : `${SPRITE_ROOT}${symbols.join("")}</svg>`;
    }

    /** Add an icon's symbol to a document once its sheet loads, unless the document has it. */
    async #add(
        document: Document,
        id: string,
        icon: Exclude<IconName, IconReference>,
    ): Promise<void> {
        // skip a symbol the server wrote, else load its sheet
        if (document.getElementById(id) !== null) {
            return;
        }
        await this.library.load(IconDrawing.locate(icon).sheet);

        // append it at the end of the body, unless another sprite added it meanwhile
        if (document.getElementById(id) === null) {
            const sprite = document.createElement("template");
            sprite.innerHTML = `${SPRITE_ROOT}${this.#symbol(icon)}</svg>`;
            document.body.append(sprite.content);
        }
    }

    /** Read a named icon's symbol, its ids prefixed by its sheet. */
    #symbol(icon: Exclude<IconName, IconReference>): string {
        const { sheet } = IconDrawing.locate(icon);

        return this.library
            .symbol(icon)
            .replaceAll(/(id="|url\(#)/gu, `$1${IconSprite.#prefix(sheet)}`);
    }

    /** Read the id of an icon's symbol in the document: `icon-bell`, `icon-fill-bell`. */
    static #id(icon: Exclude<IconName, IconReference>): string {
        const { sheet, id } = IconDrawing.locate(icon);

        return `${IconSprite.#prefix(sheet)}${id}`;
    }

    /** Read the prefix a sheet's ids take in the document. */
    static #prefix(sheet: IconSheetName): string {
        return sheet === "core" ? "icon-" : `icon-${sheet}-`;
    }
}
