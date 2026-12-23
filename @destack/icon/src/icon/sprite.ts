import { IconDrawing, type IconSheetName } from "./icon.ts";
import type { IconLibrary } from "../library/library.ts";
import type { IconName, IconReference } from "../name/name.ts";

/** Where a page's symbols go: its document in a browser, its stream on a server. */
export interface IconSpriteTarget {
    /** Report whether the page holds a symbol. */
    readonly has: (id: string) => boolean;
    /** Append a `<symbol>` element's markup to the page's sprite. */
    readonly append: (symbol: string) => void;
}

/** The named icons one page draws, as symbols the page holds once each. */
export class IconSprite {
    /** The icons the page draws, whose symbols the sprite appends. */
    readonly library: IconLibrary;
    /** Where the symbols go. */
    readonly #target: IconSpriteTarget;
    /** The ids of the symbols drawn so far. */
    readonly #used = new Set<string>();

    /** Start a page's sprite, appending symbols to a target. */
    constructor(library: IconLibrary, target: IconSpriteTarget) {
        this.library = library;
        this.#target = target;
    }

    /** Draw a named icon, answering its symbol's id, and append the symbol once its sheet loads. */
    use(icon: Exclude<IconName, IconReference>): string {
        // note the icon once
        const id = IconSprite.#id(icon);
        if (this.#used.has(id)) {
            return id;
        }
        this.#used.add(id);

        // append it now, else once it loads, and load it again at its next use after a failure
        if (this.library.isLoaded(icon)) {
            this.#append(id, icon);
        } else {
            this.library
                .load(icon)
                .then(() => this.#append(id, icon))
                .catch((error: unknown) => {
                    this.#used.delete(id);
                    reportError(error);
                });
        }

        return id;
    }

    /** Append an icon's symbol, unless the page holds it. */
    #append(id: string, icon: Exclude<IconName, IconReference>): void {
        if (!this.#target.has(id)) {
            this.#target.append(this.#symbol(icon));
        }
    }

    /** Read a named icon's symbol, its ids prefixed by its sheet. */
    #symbol(icon: Exclude<IconName, IconReference>): string {
        const { sheet } = IconDrawing.locate(icon);

        return this.library
            .symbol(icon)
            .replaceAll(/(id="|url\(#)/gu, `$1${IconSprite.#prefix(sheet)}`);
    }

    /** Read the id of an icon's symbol in the page: `icon-bell`, `icon-fill-bell`. */
    static #id(icon: Exclude<IconName, IconReference>): string {
        const { sheet, id } = IconDrawing.locate(icon);

        return `${IconSprite.#prefix(sheet)}${id}`;
    }

    /** Read the prefix a sheet's ids take in the page. */
    static #prefix(sheet: IconSheetName): string {
        return sheet === "core" ? "icon-" : `icon-${sheet}-`;
    }
}
