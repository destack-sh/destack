import type { Scheduler } from "@destack/environment";

/** The top layer of each document. */
const DOCUMENTS = new WeakMap<Document, TopLayer>();

/** The top layer of a document, as the platform keeps it: modals in order, one show at a time. */
export class TopLayer {
    /** The open modal elements, the topmost last. */
    readonly #modals: HTMLElement[];
    /** Closes a modal whose page hides, as it would block the page shown instead. */
    readonly #hides: ResizeObserver;
    /** The handlers told when the topmost modal changes. */
    readonly #listeners: Set<(top: HTMLElement | undefined) => void>;
    /** Whether a show runs now, inside which the document runs no other. */
    #isShowing: boolean;
    /** The popovers whose show or hide the platform runs now, each by its beforetoggle. */
    readonly #held: Map<HTMLElement, Event>;
    /** The shows asked for while another ran, each with whether its overlay still wants it. */
    readonly #queued: {
        readonly element: HTMLElement;
        readonly show: () => void;
        readonly isWanted: () => boolean;
    }[];
    /** The popovers whose toggles the top layer follows. */
    readonly #watched: WeakSet<HTMLElement>;
    /** What each hidden overlay does once its exit ends. */
    readonly #exits: WeakMap<HTMLElement, readonly (() => void)[]>;

    /** Create the top layer of one document. */
    constructor() {
        // start without modals, handlers or shows
        this.#modals = [];
        this.#hides = new ResizeObserver((entries) => {
            for (const { target } of entries) {
                if (target instanceof HTMLDialogElement && !target.checkVisibility()) {
                    this.close(target);
                }
            }
        });
        this.#listeners = new Set();
        this.#isShowing = false;
        this.#held = new Map();
        this.#queued = [];
        this.#watched = new WeakSet();
        this.#exits = new WeakMap();
    }

    /** Read the top layer of an element's document. */
    static of(element: Element): TopLayer {
        // reuse the document's top layer
        const document = element.ownerDocument;
        const known = DOCUMENTS.get(document);
        if (known !== undefined) {
            return known;
        }

        // start the document's top layer
        const layer = new TopLayer();
        DOCUMENTS.set(document, layer);

        return layer;
    }

    /** Read the topmost open modal, none while the page is the top. */
    top(): HTMLElement | undefined {
        return this.#modals.at(-1);
    }

    /** Show a dialog modally, on top of the modals open before it. */
    showModal(dialog: HTMLDialogElement): void {
        // show it, inert where the dialog itself asks for the focus, as Chrome focuses its first button
        dialog.inert = dialog.autofocus;
        dialog.showModal();

        // focus the dialog itself
        if (dialog.autofocus) {
            dialog.inert = false;
            dialog.focus({ preventScroll: true });
        }

        // put it on top of the modals
        this.#remove(dialog);
        this.#modals.push(dialog);
        this.#hides.observe(dialog);
        this.#notify();
    }

    /** Close a dialog where it is open, and take it out of the modals wherever it was. */
    close(dialog: HTMLDialogElement): void {
        // take the focus out of its frame first
        //  NOTE #Robustness: Chrome gives it back to a hidden frame after the next dialog opens
        const focused = dialog.ownerDocument.activeElement;
        if (dialog.open && focused instanceof HTMLIFrameElement && dialog.contains(focused)) {
            focused.blur();
        }

        // close it, as the platform may have already
        if (dialog.open) {
            dialog.close();
        }

        // tell the modal's followers where it was one
        if (this.#remove(dialog)) {
            this.#notify();
        }
    }

    /** Show a popover now, or after the show or hide running, while its overlay is still open. */
    showPopover(element: HTMLElement, show: () => void, isOpen: () => boolean): void {
        // wait for the show or hide running, as one that runs inside it throws
        const isWanted = (): boolean => isOpen() && !element.matches(":popover-open");
        if (this.#isBusy()) {
            this.#queued.push({ element, show, isWanted });
            return;
        }

        // show it, then the shows asked for meanwhile
        this.#isShowing = true;
        try {
            show();
        } finally {
            this.#isShowing = false;
        }
        this.#drain();
    }

    /** Hide a popover unless the platform already hid it. */
    hidePopover(element: HTMLElement): void {
        if (element.matches(":popover-open")) {
            element.hidePopover();
        }
    }

    /** Act once a hidden overlay's exit motions end, unless it shows again. */
    leave(element: HTMLElement, act: () => void): void {
        // act with the overlay's earlier exits, which wait for this one now
        const acts = [...(this.#exits.get(element) ?? []), act];
        this.#exits.set(element, acts);

        // wait once for the motions of this exit
        const motions = element.getAnimations().map((motion) => motion.finished);
        Promise.allSettled(motions)
            .then(() => {
                // leave the acts to a later exit
                if (this.#exits.get(element) !== acts) {
                    return;
                }
                this.#exits.delete(element);

                // leave one that shows again alone
                if (!element.matches(":popover-open, dialog[open]")) {
                    acts.forEach((each) => each());
                }
            })
            .catch(reportError);
    }

    /** Follow a popover's toggles, holding other shows while the platform shows or hides it. */
    watch(element: HTMLElement, scheduler: Scheduler): void {
        // follow each popover once, its listeners going with it
        if (this.#watched.has(element)) {
            return;
        }
        this.#watched.add(element);

        // hold from its beforetoggle to its toggle, a refused show or a removal ending it sooner
        element.addEventListener("beforetoggle", (event) => this.#hold(element, event, scheduler));

        // end the hold before the overlay follows its toggle, as capturing listeners run first
        element.addEventListener("toggle", () => this.#settle(element), { capture: true });
    }

    /** Hold the document's shows while the platform shows or hides a popover, at most a task. */
    #hold(element: HTMLElement, event: Event, scheduler: Scheduler): void {
        if (!this.#held.has(element)) {
            this.#held.set(element, event);
            scheduler
                .yield()
                .then(() => this.#settle(element))
                .catch(reportError);
        }
    }

    /** Tell whether a show or hide runs, a show its owner refused running none. */
    #isBusy(): boolean {
        return this.#isShowing || [...this.#held.values()].some((event) => !event.defaultPrevented);
    }

    /** End a popover's show or hide, then run the shows asked for meanwhile. */
    #settle(element: HTMLElement): void {
        if (this.#held.delete(element)) {
            this.#drain();
        }
    }

    /** Run the shows asked for meanwhile that are still wanted, once none runs. */
    #drain(): void {
        if (this.#isBusy()) {
            return;
        }
        for (const next of this.#queued.splice(0)) {
            if (next.isWanted()) {
                this.showPopover(next.element, next.show, () => next.isWanted());
            }
        }
    }

    /** Follow the topmost modal until the returned function stops it. */
    subscribe(listener: (top: HTMLElement | undefined) => void): () => void {
        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    /** Take a modal out of the modals, reporting whether it was among them. */
    #remove(element: HTMLElement): boolean {
        // forget it, and whether its page hides
        const index = this.#modals.indexOf(element);
        if (index !== -1) {
            this.#modals.splice(index, 1);
            this.#hides.unobserve(element);
        }

        return index !== -1;
    }

    /** Tell every handler the topmost modal. */
    #notify(): void {
        const top = this.top();
        for (const listener of this.#listeners) {
            listener(top);
        }
    }
}
