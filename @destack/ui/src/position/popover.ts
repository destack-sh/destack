import { TopLayer } from "../layer/index.ts";
import { Position } from "./position.ts";

/** A popover beside an anchor in the top layer, placed by CSS where it can, else by script. */
export class PositionPopover {
    /** The popover element. */
    readonly content: HTMLElement;
    /** The identifier that names its anchor. */
    readonly #id: string;
    /** Stop placing it beside its anchor. */
    #unplace: () => void;

    /** Place a popover element, naming its anchors by an identifier unique to the page. */
    constructor(content: HTMLElement, id: string) {
        this.content = content;
        this.#id = id;
        this.#unplace = () => undefined;
    }

    /** Show it beside an anchor while it is still wanted, once the top layer lets it. */
    show(anchor: HTMLElement, isWanted: () => boolean): void {
        // leave the anchor before, then show it once the top layer lets it
        this.#unplace();
        TopLayer.of(this.content).showPopover(
            this.content,
            () => {
                // anchor it before it shows, then place it once sized
                const detach = Position.attach(this.content, anchor, this.#id);
                this.content.showPopover({ source: anchor });
                const unplace = Position.place(this.content, anchor);
                this.#unplace = () => {
                    detach();
                    unplace();
                    this.#unplace = () => undefined;
                };
            },
            isWanted,
        );
    }

    /** Hide it, and stop placing it once it is gone. */
    hide(): void {
        const layer = TopLayer.of(this.content);
        layer.hidePopover(this.content);
        layer.leave(this.content, () => this.#unplace());
    }
}
