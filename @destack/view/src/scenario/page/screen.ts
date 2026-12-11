import type { Clock } from "@destack/environment";
import type { JsonValue } from "@destack/schema";
import { computeAccessibleName, getRole, isDisabled, isInaccessible } from "dom-accessibility-api";
import type { Locator } from "../locator.ts";
import { OBSERVED_STATES, type Observation } from "../observation.ts";

/** The global a page exposes the parts a browser's driver calls on. */
export const TEST_GLOBAL = "destackTest";

/** An object of a page that a browser's driver calls through the test global. */
export type TestTarget = "screen" | "synthetic" | "spans" | "page";

/** The page's test global, which a browser's driver calls into. */
export const TestGlobal = {
    /** Set an object a driver calls on the test global. */
    expose(target: TestTarget, value: object): void {
        const targets: unknown = Reflect.get(globalThis, TEST_GLOBAL);
        const exposed = typeof targets === "object" && targets !== null ? targets : {};
        Reflect.set(globalThis, TEST_GLOBAL, { ...exposed, [target]: value });
    },
};

/** The invisible marks ordering text of both directions, as UAX #9 lists them. */
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** A popover the test DOM marks as shown. */
const SHOWN_POPOVER = "[data-popover-open]";

/** How long a step waits on a settled page for its target, Playwright's default expect timeout. */
const REACH_TIMEOUT = 5000;

/** The element a loading boundary shows while its content loads. */
const LOADING = '[data-slot="loading"]';

/** How often a waiting step looks for its target again, one frame at 60 Hz. */
export const REACH_INTERVAL = 16;

/** A page's document as steps find their targets on it and observations read it. */
export class Screen {
    /** The element the locators search in. */
    readonly container: HTMLElement;
    /** Wait until the page's work settles. */
    readonly #idle: () => Promise<void>;
    /** The page's clock, which bounds how long a step waits for its target. */
    readonly #clock: Pick<Clock, "sleep">;

    /** Create a screen of an element, its page settling by a wait. */
    constructor(container: HTMLElement, idle: () => Promise<void>, clock: Pick<Clock, "sleep">) {
        this.container = container;
        this.#idle = idle;
        this.#clock = clock;
    }

    /** Scroll the element a locator matches into view, and read the viewport point on it. */
    async point(
        locator: Locator,
        position?: { readonly x: number; readonly y: number },
    ): Promise<{ readonly x: number; readonly y: number }> {
        // scroll the element into view as a person does before pointing at it
        const element = await this.reach(locator);
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        const box = element.getBoundingClientRect();

        return {
            x: box.left + (position?.x ?? box.width / 2),
            y: box.top + (position?.y ?? box.height / 2),
        };
    }

    /** Move the focus to the element a locator matches. */
    async focus(locator: Locator, isSelecting: boolean): Promise<void> {
        // focus the element and select a field's text
        const element = await this.reach(locator);
        element.focus();
        const isField =
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
        if (isSelecting && isField) {
            element.select();
        }
    }

    /** Read one observation. */
    observe(observation: Observation): JsonValue {
        // read the focus, a name, a text or a field's value
        if ("focused" in observation) {
            return focusedName();
        } else if ("name" in observation) {
            return readName(this.locate(observation.name));
        } else if ("names" in observation) {
            return this.locateAll(observation.names).map((element) => readName(element));
        } else if ("text" in observation) {
            return readText(this.locate(observation.text));
        } else if ("texts" in observation) {
            return this.locateAll(observation.texts).map(readText);
        } else if ("value" in observation) {
            return readValue(this.locate(observation.value));
        }
        // read an attribute, a computed style or a state, whether an element shows, or how many match
        else if ("attribute" in observation) {
            const value = this.locate(observation.of).getAttribute(observation.attribute);

            return value === null ? null : value.replaceAll(BIDI_CONTROLS, "");
        } else if ("style" in observation) {
            return getComputedStyle(this.locate(observation.of)).getPropertyValue(
                observation.style,
            );
        } else if ("state" in observation) {
            return isInState(this.locate(observation.of), observation.state);
        } else if ("visible" in observation) {
            return this.locateAll(observation.visible).some(isVisible);
        } else if ("count" in observation) {
            return this.locateAll(observation.count).length;
        }
        // read the whole screen's markup
        else if ("markup" in observation) {
            return this.container.ownerDocument.body.outerHTML;
        }
        // refuse the served document and a screenshot
        else {
            throw new TypeError(
                "a page's synthetic screen reads no served document or screenshot: a browser driver reads them",
            );
        }
    }

    /** Wait until the page's work and loading content settle, refusing loads past the timeout. */
    async settle(): Promise<void> {
        // pass a frame, so work a page defers past its paint runs on a paused clock too
        await this.#clock.sleep(REACH_INTERVAL);

        // wait out the page's work, then each loading boundary's content
        await this.#idle();
        for (
            let waited = 0;
            this.container.querySelector(LOADING) !== null && waited < REACH_TIMEOUT;
            waited += REACH_INTERVAL
        ) {
            await this.#clock.sleep(REACH_INTERVAL);
            await this.#idle();
        }

        // refuse to go on while a boundary still loads, listing what each shows meanwhile
        const loading = [...this.container.querySelectorAll(LOADING)].map(
            (element) => element.textContent,
        );
        if (loading.length > 0) {
            throw new TypeError(
                `the page still loads after ${REACH_TIMEOUT} ms: ${JSON.stringify(loading)}`,
            );
        }
    }

    /** Find the one element a locator matches, waiting as a person would until it shows. */
    async reach(locator: Locator): Promise<HTMLElement> {
        // look again once the page settles, counting only the time waited on a settled page,
        //  as settling takes as long as the page loads, by whichever clock drives it
        await this.settle();
        for (
            let waited = 0;
            this.#count(locator) !== 1 && waited < REACH_TIMEOUT;
            waited += REACH_INTERVAL
        ) {
            await this.#clock.sleep(REACH_INTERVAL);
            await this.settle();
        }

        return this.locate(locator);
    }

    /** Count the elements a locator matches, none when its scope does not match one. */
    #count(locator: Locator): number {
        const scopes = locator.within === undefined ? 1 : this.#count(locator.within);

        return scopes === 1 ? this.locateAll(locator).length : 0;
    }

    /** Find the one element a locator matches. */
    locate(locator: Locator): HTMLElement {
        const [element, ...others] = this.locateAll(locator);
        if (element === undefined || others.length > 0) {
            throw new TypeError(
                `${JSON.stringify(locator)} matches '${others.length + (element === undefined ? 0 : 1)}' elements`,
            );
        }

        return element;
    }

    /** Find every element a locator matches. */
    locateAll(locator: Locator): HTMLElement[] {
        // search inside the located scope, refusing a framed page, which only a browser driver reaches
        const scope = locator.within === undefined ? this.container : this.locate(locator.within);
        if (scope instanceof HTMLIFrameElement) {
            throw new TypeError(
                `${JSON.stringify(locator)} is invalid: a page's screen searches no framed page, a browser driver does`,
            );
        }
        const elements = [...scope.querySelectorAll<HTMLElement>("*")];

        // match by role, label, text, test id or CSS
        let matched: HTMLElement[];
        if ("role" in locator) {
            matched = elements.filter((element) => isRole(element, locator) && isExposed(element));
        } else if ("label" in locator) {
            matched = elements.filter(
                (element) =>
                    isLabelled(element) &&
                    readName(element) === locator.label &&
                    isExposed(element),
            );
        } else if ("text" in locator) {
            matched = elements.filter(
                (element) => isInnermostText(element, locator.text) && isRendered(element),
            );
        } else if ("testId" in locator) {
            matched = elements.filter((element) => element.dataset["testid"] === locator.testId);
        } else if ("frame" in locator) {
            matched = elements.filter(
                (element) =>
                    element instanceof HTMLIFrameElement && element.title === locator.frame,
            );
        } else {
            matched = elements.filter((element) => element.matches(locator.css));
        }

        // take the nth match when asked
        if (locator.nth === undefined) {
            return matched;
        }
        const nth = matched[locator.nth];

        return nth === undefined ? [] : [nth];
    }
}

/** Read the accessible name of the focused element. */
function focusedName(): string | null {
    const element = document.activeElement;

    return element === null || element === document.body ? null : readName(element);
}

/** Read an element's accessible name as a person sees it, without bidirectional marks. */
function readName(element: Element): string {
    return computeAccessibleName(element).replaceAll(BIDI_CONTROLS, "");
}

/** Read an element's text as a person sees it, without bidirectional marks or extra spaces. */
function readText(element: Element): string {
    return (element.textContent ?? "")
        .replaceAll(BIDI_CONTROLS, "")
        .replaceAll(/\s+/gu, " ")
        .trim();
}

/** Read the value of a field. */
function readValue(element: HTMLElement): string {
    if (
        !(
            element instanceof HTMLInputElement ||
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLSelectElement
        )
    ) {
        throw new TypeError("only a field has a value");
    }

    return element.value;
}

/** Report whether an element is in the accessibility tree. */
function isExposed(element: HTMLElement): boolean {
    const popover = element.closest("[popover]");

    return !isInaccessible(element) && (popover === null || isShown(popover));
}

/** Report whether a popover is shown. */
function isShown(popover: Element): boolean {
    const isMatched = typeof CSS !== "undefined" && CSS.supports("selector(:popover-open)");

    return popover.matches(SHOWN_POPOVER) || (isMatched && popover.matches(":popover-open"));
}

/** Report whether a person can see an element. */
function isVisible(element: HTMLElement): boolean {
    // count an element without a box as seen
    const box = element.getBoundingClientRect();
    if (!isRendered(element)) {
        return false;
    } else if (box.width === 0 && box.height === 0) {
        return true;
    }

    // count an element in the top layer as seen
    const layer = element.closest("[popover], dialog");
    if (layer !== null && (layer.hasAttribute("popover") ? isShown(layer) : isModal(layer))) {
        return true;
    }

    // refuse an element that lies outside an ancestor clipping its overflow
    for (let each = element.parentElement; each !== null; each = each.parentElement) {
        const clip = each.getBoundingClientRect();
        const isClipping = getComputedStyle(each).overflow !== "visible";
        const isOutside =
            box.right <= clip.left ||
            box.left >= clip.right ||
            box.bottom <= clip.top ||
            box.top >= clip.bottom;
        if (isClipping && isOutside) {
            return false;
        }
    }

    return true;
}

/** Report whether an element matches a role locator. */
function isRole(element: HTMLElement, locator: Extract<Locator, { role: string }>): boolean {
    return (
        getRole(element) === locator.role &&
        (locator.name === undefined || readName(element) === locator.name) &&
        OBSERVED_STATES.every(
            (state) => locator[state] === undefined || isInState(element, state) === locator[state],
        )
    );
}

/** Report whether an element is in an ARIA state. */
function isInState(element: HTMLElement, state: (typeof OBSERVED_STATES)[number]): boolean {
    if (state === "disabled") {
        return isDisabled(element);
    } else if (state === "checked" && element instanceof HTMLInputElement) {
        return element.checked;
    }

    return element.getAttribute(`aria-${state}`) === "true";
}

/** Report whether a control has a label. */
function isLabelled(element: HTMLElement): boolean {
    const labels = "labels" in element && element.labels instanceof NodeList ? element.labels : [];

    return (
        element.hasAttribute("aria-label") ||
        element.hasAttribute("aria-labelledby") ||
        labels.length > 0
    );
}

/** Report whether an element is the innermost with a text. */
function isInnermostText(element: HTMLElement, text: string): boolean {
    return (
        readText(element) === text &&
        [...element.children].every((child) => readText(child) !== text)
    );
}

/** Report whether an element is drawn. */
function isRendered(element: HTMLElement): boolean {
    // refuse an element hidden by its style
    const { visibility } = getComputedStyle(element);
    if (visibility === "hidden" || visibility === "collapse") {
        return false;
    }

    // refuse an element inside a hidden element or a closed popover
    for (let each: HTMLElement | null = element; each !== null; each = each.parentElement) {
        const isClosed = each.hasAttribute("popover") && !isShown(each);
        if (each.hidden !== false || getComputedStyle(each).display === "none" || isClosed) {
            return false;
        }
    }

    return true;
}

/** Report whether a dialog is modal. */
function isModal(dialog: Element): boolean {
    const isMatched = typeof CSS !== "undefined" && CSS.supports("selector(:modal)");

    return isMatched && dialog.matches(":modal");
}
