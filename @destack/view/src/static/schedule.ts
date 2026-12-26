import { Display } from "@destack/environment/browser/display";
import { INTERACTIVE_MARK } from "./mark.ts";

export { Display };

/** When an island hydrates: with the idle page or near the screen, unless pressed before. */
export type IslandHydration = "idle" | "visible";

/** The keys that press a focused control, which the browser follows with a click. */
const PRESS_KEYS: ReadonlySet<string> = new Set(["Enter", " "]);

/** The controls the browser presses by key. */
const PRESSED_BY_KEY = "a[href], button, input, select, summary, textarea";

/** The distance from the screen an island loads at: one screen, which a flick scrolls. */
const NEAR_SCREEN = "100%";

/** A page's loaded code, which hydrates its island roots. */
export interface IslandHydrator {
    /** Load and hydrate some roots. */
    readonly hydrate: (roots: readonly HTMLElement[]) => Promise<void>;
}

/**
 * The islands of a page, each hydrated at its moment.
 *
 * The page's entry loads this module at once and the others at their moment, so it stays small.
 */
export class IslandSchedule {
    /** Load the page's code. */
    readonly #load: () => Promise<IslandHydrator>;
    /** The page's display, whose idle period hydration waits for. */
    readonly #display: Pick<Display, "idle">;
    /** The page's code, absent before an island needs it. */
    #hydrator: Promise<IslandHydrator> | undefined;
    /** The roots that hydrate with the idle page, which every press and key needs. */
    readonly #idle: readonly HTMLElement[];
    /** The hydration of each root that started. */
    readonly #started = new Map<HTMLElement, Promise<void>>();
    /** The hydrated roots. */
    readonly #hydrated = new Set<Element>();
    /** The last press or submit waiting for its island. */
    #waiting: Event | undefined;

    /** Create the schedule of the document's islands. */
    constructor(load: () => Promise<IslandHydrator>, display: Pick<Display, "idle">) {
        this.#load = load;
        this.#display = display;
        this.#idle = IslandSchedule.#roots("[data-island]:not([data-island-hydration=visible])");
    }

    /** Hydrate each island at its moment until aborted. */
    start(signal: AbortSignal): void {
        // load the code as a person starts to press or focus an island
        const capture = { capture: true, signal };
        for (const type of ["pointerdown", "focusin"] as const) {
            const approach = ({ target }: Event) => {
                const root = this.#waitingRoot(target);
                if (root !== undefined) {
                    this.#hydrate([...this.#idle, root]).catch(reportError);
                }
            };
            window.addEventListener(type, approach, { ...capture, passive: true });
        }

        // repeat a press, a key, an edit or a submit once its island is there
        window.addEventListener("click", (event) => this.#press(event), capture);
        window.addEventListener("keydown", (event) => this.#key(event), capture);
        window.addEventListener("input", (event) => this.#edit(event), capture);
        window.addEventListener("change", (event) => this.#edit(event), capture);
        window.addEventListener("submit", (event) => this.#submit(event), capture);

        // hydrate the others near the screen, or once the page is idle
        this.#observe(signal);
        this.#idled(signal)
            .then(() => Promise.all([this.#open(), this.#hydrate(this.#idle)]))
            .then(() => performance.mark(INTERACTIVE_MARK))
            .catch((error: unknown) => {
                if (!signal.aborted) {
                    reportError(error);
                }
            });
    }

    /** Repeat a click on an island that waits, leaving links and served overlays to the browser. */
    #press(event: MouseEvent): void {
        // leave hydrated islands and links alone
        const { target } = event;
        const root = this.#waitingRoot(target);
        if (root === undefined || !(target instanceof Element) || target.closest("a[href]")) {
            return;
        }

        // leave served overlays to the browser
        event.stopImmediatePropagation();
        if (opensServed(target)) {
            this.#waiting = undefined;
            this.#hydrate([...this.#idle, root]).catch(reportError);

            return;
        }

        // take the click from the page until its island handles it
        event.preventDefault();
        const repeated = () => target.dispatchEvent(new PointerEvent("click", event));
        this.#repeat(event, [...this.#idle, root], repeated).catch(reportError);
    }

    /** Repeat a key pressed before the page's keys work, unless a click follows it. */
    #key(event: KeyboardEvent): void {
        // leave keys the browser follows with a click, and every key once the page handles them
        const { target } = event;
        const isPress =
            PRESS_KEYS.has(event.key) &&
            target instanceof Element &&
            target.closest(PRESSED_BY_KEY) !== null;
        if (isPress || target === null || this.#idle.every((root) => this.#hydrated.has(root))) {
            return;
        }

        // press it again on the hydrated page
        this.#hydrate(this.#idle)
            .then(() => target.dispatchEvent(new KeyboardEvent("keydown", event)))
            .catch(reportError);
    }

    /** Repeat an edit of a field whose island waits. */
    #edit(event: Event): void {
        // leave hydrated islands alone
        const { target, type, bubbles } = event;
        const root = this.#waitingRoot(target);
        if (root === undefined || target === null) {
            return;
        }

        // tell the island once it is there, which reads the field's value
        event.stopImmediatePropagation();
        this.#hydrate([root])
            .then(() => target.dispatchEvent(new Event(type, { bubbles })))
            .catch(reportError);
    }

    /** Submit a form again once its island is there, in place of the browser's own submit. */
    #submit(event: SubmitEvent): void {
        // leave hydrated islands alone
        const { target, submitter } = event;
        const root = this.#waitingRoot(target);
        if (root === undefined || !(target instanceof HTMLFormElement)) {
            return;
        }

        // keep the page, and submit once the island handles it
        event.preventDefault();
        event.stopImmediatePropagation();
        const repeated = () => target.requestSubmit(submitter);
        this.#repeat(event, [root], repeated).catch(reportError);
    }

    /** Hydrate some roots, then repeat a press or a submit unless a later one came. */
    async #repeat(
        event: Event,
        roots: readonly HTMLElement[],
        repeated: () => void,
    ): Promise<void> {
        // wait for the islands, forgetting an earlier press
        this.#waiting = event;
        await this.#hydrate(roots);
        if (this.#waiting === event) {
            this.#waiting = undefined;
            repeated();
        }
    }

    /** Hydrate the roots that have not started, and wait for all. */
    async #hydrate(roots: readonly HTMLElement[]): Promise<void> {
        // start the ones that have not
        const fresh = [...new Set(roots)].filter((root) => !this.#started.has(root));
        if (fresh.length > 0) {
            const hydration = this.#run(fresh);
            for (const root of fresh) {
                this.#started.set(root, hydration);
            }
        }

        // wait for these and the ones that started before
        await Promise.all(roots.flatMap((root) => this.#started.get(root) ?? []));
    }

    /** Load the page's code once, again after a failure. */
    #open(): Promise<IslandHydrator> {
        this.#hydrator ??= this.#load().catch((error: unknown) => {
            this.#hydrator = undefined;
            throw error;
        });

        return this.#hydrator;
    }

    /** Load the page's code and hydrate some roots, which a later press repeats after a failure. */
    async #run(roots: readonly HTMLElement[]): Promise<void> {
        // hydrate them, forgetting them on a failure
        try {
            const hydrator = await this.#open();
            await hydrator.hydrate(roots);
        } catch (error) {
            for (const root of roots) {
                this.#started.delete(root);
            }
            throw error;
        }

        // let their events through
        for (const root of roots) {
            this.#hydrated.add(root);
        }
    }

    /** Hydrate each visible island once one of its elements is near the screen. */
    #observe(signal: AbortSignal): void {
        // observe the elements of each root, which has no box of its own
        const observer = new IntersectionObserver(
            (entries) => {
                for (const { isIntersecting, target } of entries) {
                    const root = this.#waitingRoot(target);
                    if (isIntersecting && root !== undefined) {
                        this.#hydrate([root]).catch(reportError);
                    }
                }
            },
            { rootMargin: NEAR_SCREEN },
        );
        signal.addEventListener("abort", () => observer.disconnect(), { once: true });

        for (const root of IslandSchedule.#roots("[data-island-hydration=visible]")) {
            for (const element of root.children) {
                observer.observe(element);
            }
        }
    }

    /** Wait until the page loaded and is idle. */
    async #idled(signal: AbortSignal): Promise<void> {
        // wait for the load event, then for an idle period
        if (document.readyState !== "complete") {
            await new Promise((resolve) => {
                window.addEventListener("load", resolve, { once: true, signal });
            });
        }
        await this.#display.idle(undefined, signal);
    }

    /** Find the root of an event's target that is not hydrated yet. */
    #waitingRoot(target: EventTarget | null): HTMLElement | undefined {
        // find the nearest root, absent outside islands
        const root =
            target instanceof Element ? target.closest<HTMLElement>("[data-island]") : null;

        return root === null || this.#hydrated.has(root) ? undefined : root;
    }

    /** List the document's island roots a selector matches. */
    static #roots(selector: string): HTMLElement[] {
        return [...document.querySelectorAll<HTMLElement>(selector)];
    }
}

/** Report whether the browser opens served content as an element is pressed. */
function opensServed(target: Element): boolean {
    // read the popover it toggles, else the target of its command
    const button = target.closest("button");
    const isCommand = (button?.command ?? "") !== "";
    const overlay =
        button?.popoverTargetElement ?? (isCommand ? button?.commandForElement : undefined);

    return (overlay?.childElementCount ?? 0) > 0;
}
