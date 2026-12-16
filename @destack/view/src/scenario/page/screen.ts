import type { Clock } from "@destack/environment";
import type { JsonValue } from "@destack/schema";
import { computeAccessibleName, getRole, isDisabled, isInaccessible } from "dom-accessibility-api";
import { OBSERVE } from "solid-js";
import { attribution, type ChangeRecord } from "solid-js/attribution";
import type { Locator } from "../locator.ts";
import { OBSERVED_STATES, type Observation } from "../observation.ts";

/** The global a page exposes the parts a browser's driver calls on. */
export const TEST_GLOBAL = "destackTest";

/** An object of a page that a browser's driver calls through the test global. */
export type TestTarget = "screen" | "synthetic" | "telemetry" | "page";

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
const WAIT_TIMEOUT = 5000;

/** The characters of a loading frame's text a refused settle shows, enough to tell its screen. */
const TEXT_LENGTH = 80;

/** The components around a node a diagnostic shows, the nearest ones, enough to find its part. */
const PLACE_DEPTH = 4;

/** The characters of a node's code a diagnostic shows, enough to find it in the source. */
const SOURCE_LENGTH = 400;

/** The latest runs a screen tells apart, many times the runs of one flush. */
const RUNS = 2000;

/** The latest re-runs or abandoned flights of a node a screen times, past any rate diagnostic. */
const NODE_RUNS = 1000;

/** The elements a person types in or presses, besides hidden ones. */
const CONTROLS =
    'input:not([type="hidden"]), select, textarea, button, [role="combobox"], [role="button"]';

/** The elements whose own text a person reads, code and editors left out. */
const TEXTS = "span, p, div, label, td, th, li, a";

/** Text that starts as a JSON object or array does: a brace or bracket, then a quoted key. */
const JSON_START = /^\s*[[{]\s*"/u;

/** The layers drawn above the page, which escape the boxes around them. */
const LAYERS = "[popover], dialog";

/** The elements whose text is meant as source, such as code and editable text. */
const SOURCE = 'pre, code, [contenteditable="true"], textarea, [data-slot="code-block"]';

/** The element a loading boundary shows while its content loads. */
const LOADING = '[data-slot="loading"]';

/** The code of Solid's diagnostic about many hot scopes, which names no node. */
const FANOUT = "HOT_SCOPE_FANOUT";

/** How often a waiting step looks for its target again, one frame at 60 Hz. */
export const FRAME_INTERVAL = 16;

/** A diagnostic Solid reported about a page's graph. */
interface ScreenDiagnostic {
    /** The diagnostic's code, such as UNSTABLE_LIST_IDENTITY. */
    readonly code: string;
    /** What Solid says about it, up to its advice: the nodes and signals involved. */
    readonly message: string;
    /** The code of the memo or effect it is about, absent for another subject. */
    readonly source: string | undefined;
    /** The signals whose writes caused the node's latest run, each with its effect. */
    readonly writes: readonly string[];
    /** Where the node sits: the nearest components around it, and its source line where known. */
    readonly place: string;
}

/** The count and window of a rate diagnostic, as Solid reports them. */
type RateData = Readonly<Record<string, unknown>> | undefined;

/** A page's document as steps find their targets on it and observations read it. */
export class Screen {
    /** The element the locators search in. */
    readonly container: HTMLElement;
    /** Wait until the page's work settles. */
    readonly #idle: () => Promise<void>;
    /** The page's clock, which bounds how long a step waits for its target. */
    readonly #clock: Pick<Clock, "sleep">;
    /** The diagnostics Solid reported about the page's graph, each with the code of its node. */
    readonly #diagnostics: ScreenDiagnostic[] = [];
    /** The fanouts Solid reported with their counts, each waiting for the run that raised it. */
    readonly #fanouts: { readonly diagnostic: ScreenDiagnostic; readonly share: RateData }[] = [];
    /** The compute functions of the latest runs, by their sequence number. */
    readonly #runs = new Map<number, { readonly toString: () => string } | undefined>();
    /** The writes that caused each node's latest re-run, by node. */
    readonly #causes = new WeakMap<object, readonly ChangeRecord[]>();
    /** The real times of each node's latest re-runs, by node. */
    readonly #reruns = new WeakMap<object, number[]>();
    /** The real times of each node's latest abandoned flights, by node. */
    readonly #abandons = new WeakMap<object, number[]>();
    /** The ends of the screen's attribution hold and its subscriptions. */
    readonly #ends: (() => void)[];

    /** Create a screen of an element, its page settling by a wait. */
    constructor(container: HTMLElement, idle: () => Promise<void>, clock: Pick<Clock, "sleep">) {
        // store the container, its wait and its clock
        this.container = container;
        this.#idle = idle;
        this.#clock = clock;

        // record the page's re-runs, warning of the graph's shape, its timing varying by machine
        const hold = attribution.enable({
            log: false,
            hotTime: false,
            waterfalls: false,
            holds: false,
            longHolds: false,
            wastedRecompute: false,
        });

        // record each node's re-runs
        const reruns = OBSERVE?.records.subscribe("rerun", (event, node) => {
            // store its causes and its real time
            this.#causes.set(node, event.causes);
            recordTime(this.#reruns, node);

            // store its compute function lazily by run, forgetting the oldest
            const compute: unknown = Reflect.get(node, "_fn");
            this.#runs.set(event.run, typeof compute === "function" ? compute : undefined);
            if (this.#runs.size > RUNS) {
                this.#runs.delete(this.#runs.keys().next().value ?? event.run);
            }

            // place the fanouts its run raised at its code and writes
            if (this.#fanouts.length > 0) {
                // keep those whose scope ran its share of runs within the window on the real clock
                const source = typeof compute === "function" ? compute.toString() : undefined;
                const fanouts = this.#fanouts
                    .splice(0)
                    .filter((fanout) => this.#isInWindow(fanout.share, node));
                this.#diagnostics.push(
                    ...fanouts.map(({ diagnostic }) => ({
                        ...diagnostic,
                        source,
                        writes: this.#writes(node),
                    })),
                );
            }
        });

        // store the real time of each abandoned flight
        const flights = OBSERVE?.records.subscribe("flight", (event, node) => {
            if (event.outcome === "abandoned") {
                recordTime(this.#abandons, node);
            }
        });

        // store each diagnostic with the code of its node, which tells anonymous nodes apart
        const diagnostics = OBSERVE?.diagnostics.subscribe((event, subject) => {
            // store only warnings and errors, as the console shows them too
            if (event.severity === "info" || !this.#isInWindow(event.data, subject)) {
                return;
            }

            // read what Solid says, where, and the code of its node
            const compute: unknown =
                subject === undefined ? undefined : Reflect.get(subject, "_fn");
            const diagnostic: ScreenDiagnostic = {
                code: event.code,
                message: event.message.split(" — ")[0] ?? event.message,
                source: typeof compute === "function" ? compute.toString() : undefined,
                writes: [],
                place: [
                    ...(event.ownerPath ?? [])
                        .filter((name) => name.startsWith("<"))
                        .slice(-PLACE_DEPTH),
                    ...(event.loc === undefined ? [] : [event.loc]),
                ].join(" › "),
            };

            // hold a fanout for the run that raised it, which Solid tells next
            if (event.code === FANOUT) {
                this.#fanouts.push({ diagnostic, share: share(event.data) });
            }
            // store any other once its node's run ends, as Solid tells the causes of a run after its diagnostics
            else {
                queueMicrotask(() =>
                    this.#diagnostics.push({ ...diagnostic, writes: this.#writes(subject) }),
                );
            }
        });

        // end the hold and the subscriptions with the screen
        this.#ends = [hold, reruns, flights, diagnostics].filter((end) => end !== undefined);
    }

    /** End the screen's attribution hold and its subscriptions. */
    [Symbol.dispose](): void {
        this.#ends.splice(0).forEach((end) => end());
    }

    /** List the writes that caused a node's latest run, each with its writer. */
    #writes(subject: object | undefined): string[] {
        return (subject === undefined ? [] : (this.#causes.get(subject) ?? []))
            .flatMap((change) => [change, ...rootsOf(change).filter((root) => root !== change)])
            .map(({ name, origin }) => {
                // stringify the originating effect lazily only when reporting a diagnostic
                const compute = origin?.run === undefined ? undefined : this.#runs.get(origin.run);
                const effect = compute === undefined ? undefined : compute.toString();

                // name the effect that wrote it, else the kind of writer
                if (effect !== undefined) {
                    return `${name} by ${effect.slice(0, SOURCE_LENGTH)}`;
                } else if (origin !== undefined) {
                    const writer = [origin.kind, origin.name, origin.target];

                    return `${name} by ${writer.filter((each) => each !== undefined).join(" ")}`;
                }

                return name;
            });
    }

    /** Report whether a diagnostic has no rate, or its events fall in its window of real time. */
    #isInWindow(data: RateData, subject: object | undefined): boolean {
        // take the count and window of a rate diagnostic about a node
        const runs = data?.["runs"];
        const abandoned = data?.["abandoned"];
        const window = data?.["windowMs"];
        const count =
            typeof runs === "number" ? runs : typeof abandoned === "number" ? abandoned : undefined;
        if (count === undefined || typeof window !== "number" || subject === undefined) {
            return true;
        }

        // time its last runs or abandoned flights on the real clock
        const recorded = typeof runs === "number" ? this.#reruns : this.#abandons;
        const times = (recorded.get(subject) ?? []).slice(-count);
        const first = times[0];
        const last = times.at(-1);

        return (
            times.length === count &&
            first !== undefined &&
            last !== undefined &&
            last - first <= window
        );
    }

    /** Scroll the element a locator matches into view, and read the viewport point on it. */
    async point(
        locator: Locator,
        position?: { readonly x: number; readonly y: number },
    ): Promise<{ readonly x: number; readonly y: number }> {
        // scroll the element into view as a person does before pointing at it
        const element = await this.find(locator);
        element.scrollIntoView({ block: "nearest", inline: "nearest" });
        const box = element.getBoundingClientRect();

        return {
            x: box.left + (position?.x ?? box.width / 2),
            y: box.top + (position?.y ?? box.height / 2),
        };
    }

    /** Move the focus to the element a locator matches, as the keyboard does. */
    async focus(locator: Locator, isSelecting: boolean): Promise<void> {
        // focus the element as the keyboard does, and select a field's text
        const element = await this.find(locator);
        element.focus({ focusVisible: true });
        const isText =
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
        if (isSelecting && isText) {
            element.select();
        }
    }

    /** Read one observation. */
    observe(observation: Observation): JsonValue {
        // read the focus, a name, a text, a field's value, or where elements start, end and sit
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
        } else if ("starts" in observation) {
            return this.locateAll(observation.starts).map((element) => this.#start(element));
        } else if ("ends" in observation) {
            return this.locateAll(observation.ends).map((element) => this.#end(element));
        } else if ("middles" in observation) {
            return this.locateAll(observation.middles).map((element) => this.#middle(element));
        }
        // read an attribute or a state, whether an element shows, or how many match
        else if ("attribute" in observation) {
            const value = this.locate(observation.of).getAttribute(observation.attribute);

            return value === null ? null : value.replaceAll(BIDI_CONTROLS, "");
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

    /** List the page's faults: controls out of sight, raw JSON, and Solid's diagnostics. */
    faults(): string[] {
        // read each shown control and each shown text of the page
        const body = this.container.ownerDocument.body;
        const controls = [...body.querySelectorAll<HTMLElement>(CONTROLS)].filter(isVisible);
        const texts = [...body.querySelectorAll<HTMLElement>(TEXTS)].filter(isVisible);

        // refuse a control past a clipping box without a scroll, and text written as JSON
        const unreachable = controls.flatMap((control) => {
            const clip = clipOf(control);

            return clip === undefined
                ? []
                : [`'${readName(control) || control.tagName}' sits out of reach in ${clip}`];
        });
        const raw = [...texts, ...controls].flatMap((element) => {
            const shown = isField(element) ? readValue(element) : ownText(element);

            return JSON_START.test(shown)
                ? [`'${shown.slice(0, TEXT_LENGTH)}' shows raw JSON`]
                : [];
        });

        // tell each diagnostic of Solid's by the code of its node, as its names may not say which
        const found = [
            ...this.#diagnostics,
            ...this.#fanouts.map(({ diagnostic }) => diagnostic),
        ].map(
            ({ code, message, source, writes, place }) =>
                `${code} (${message}) in ${source?.slice(0, SOURCE_LENGTH) ?? "an unnamed node"}, written by ${writes.join(", ")}, at ${place}`,
        );

        return [...unreachable, ...raw, ...found];
    }

    /** Wait until the page's work and loading content settle, refusing loads past the timeout. */
    async settle(): Promise<void> {
        // drain reactive work and tracked tasks before waiting on any loading boundary
        await this.#idle();

        // wait for any loading boundary via DOM mutations, advancing paused time only while still loading
        for (
            let waited = 0;
            this.container.querySelector(LOADING) !== null && waited < WAIT_TIMEOUT;
            waited += FRAME_INTERVAL
        ) {
            await this.#waitForLoadingChange();
            await this.#idle();
        }

        // refuse to go on while a boundary still loads, listing what each shows meanwhile
        const loading = [...this.container.querySelectorAll(LOADING)].map((element) =>
            Screen.#loading(element),
        );
        if (loading.length > 0) {
            throw new TypeError(
                `the page still loads after ${WAIT_TIMEOUT} ms: ${JSON.stringify(loading)}`,
            );
        }
    }

    /** Wait for a DOM change inside the container or one frame tick on paused time. */
    #waitForLoadingChange(): Promise<void> {
        // wake immediately when a loading boundary mutates instead of waiting out the full frame
        return new Promise<void>((resolve) => {
            // resolve once when either the container mutates or a frame elapses
            let isDone = false;
            const finish = () => {
                if (!isDone) {
                    isDone = true;
                    observer?.disconnect();
                    resolve();
                }
            };

            // observe container mutations and race with one paused frame tick
            const observer =
                typeof MutationObserver === "function" ? new MutationObserver(finish) : undefined;
            observer?.observe(this.container, {
                childList: true,
                subtree: true,
                attributes: true,
            });
            void this.#clock.sleep(FRAME_INTERVAL).then(finish, finish);
        });
    }

    /** Find the one element a locator matches, waiting as a person would until it shows. */
    async find(locator: Locator): Promise<HTMLElement> {
        // look again while nothing matches, counting only time on a settled page
        await this.settle();
        for (
            let waited = 0;
            this.#count(locator) === 0 && waited < WAIT_TIMEOUT;
            waited += FRAME_INTERVAL
        ) {
            await this.#clock.sleep(FRAME_INTERVAL);
            await this.settle();
        }

        // take the one match, failing on several, since a person cannot tell which one the step means
        return this.locate(locator);
    }

    /** Describe what a loading element shows, or a frame's page and what it shows and loads. */
    static #loading(element: Element): JsonValue {
        // describe a frame by its title and its page's address, state, text and loading elements
        if (element instanceof HTMLIFrameElement) {
            const framed = element.contentDocument;
            const loading = [...(framed?.querySelectorAll(LOADING) ?? [])];

            return {
                frame: element.title,
                url: framed?.URL ?? null,
                state: framed?.readyState ?? null,
                text: framed?.body?.textContent.slice(0, TEXT_LENGTH) ?? null,
                loading: loading.map((each) => Screen.#loading(each)),
            };
        }
        // describe any other element by its text
        else {
            return element.textContent;
        }
    }

    /** Read where an element's content starts along the line, from the screen's start. */
    #start(element: HTMLElement): number {
        // measure the box from the left in left-to-right text, else from the right
        const box = element.getBoundingClientRect();
        const screen = this.container.getBoundingClientRect();
        const computed = getComputedStyle(element);
        const isRightToLeft = computed.direction === "rtl";
        const edge = isRightToLeft ? screen.right - box.right : box.left - screen.left;

        // step past its border and padding to its content
        const border = Number.parseFloat(computed.borderInlineStartWidth);
        const padding = Number.parseFloat(computed.paddingInlineStart);

        return Math.round(edge + border + padding);
    }

    /** Read where an element's content ends along the line, from the screen's start. */
    #end(element: HTMLElement): number {
        // measure the box from the left in left-to-right text, else from the right
        const box = element.getBoundingClientRect();
        const screen = this.container.getBoundingClientRect();
        const computed = getComputedStyle(element);
        const isRightToLeft = computed.direction === "rtl";
        const edge = isRightToLeft ? screen.right - box.left : box.right - screen.left;

        // step back past its border and padding to its content
        const border = Number.parseFloat(computed.borderInlineEndWidth);
        const padding = Number.parseFloat(computed.paddingInlineEnd);

        return Math.round(edge - border - padding);
    }

    /** Read where an element's middle sits across the line, from the screen's top. */
    #middle(element: HTMLElement): number {
        const box = element.getBoundingClientRect();
        const screen = this.container.getBoundingClientRect();

        return Math.round(box.top + box.height / 2 - screen.top);
    }

    /** Count the elements a locator matches, else its scopes when they are not exactly one. */
    #count(locator: Locator): number {
        const scopes = locator.within === undefined ? 1 : this.#count(locator.within);

        return scopes === 1 ? this.locateAll(locator).length : scopes;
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
        // search inside the located scope, and refuse a frame, since only a browser driver enters frames
        const scope = locator.within === undefined ? this.container : this.locate(locator.within);
        if (scope instanceof HTMLIFrameElement) {
            throw new TypeError(
                `${JSON.stringify(locator)} is invalid: only a browser driver searches the page in a frame`,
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
                    element instanceof HTMLIFrameElement &&
                    element.title === locator.frame &&
                    isRendered(element),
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

/** Read the accessible name of the focused element, inside any frame the page reaches. */
function focusedName(): string | null {
    // step into each focused frame whose document the page reaches
    let element = document.activeElement;
    while (element instanceof HTMLIFrameElement && element.contentDocument?.activeElement) {
        element = element.contentDocument.activeElement;
    }

    return element === null || element === element.ownerDocument.body ? null : readName(element);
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

/** Read the text an element shows itself, without its children's, or none in source text. */
function ownText(element: HTMLElement): string {
    const own = [...element.childNodes].filter((node) => node.nodeType === node.TEXT_NODE);
    const text = own.map((node) => node.textContent ?? "").join("");

    return element.closest(SOURCE) === null ? text.replaceAll(BIDI_CONTROLS, "") : "";
}

/** Whether an element takes a typed or chosen value. */
function isField(element: HTMLElement): element is HTMLInputElement | HTMLSelectElement {
    return element instanceof HTMLInputElement || element instanceof HTMLSelectElement;
}

/** Find the box that clips a control out of sight without a scroll to it, none where it shows. */
function clipOf(control: HTMLElement): string | undefined {
    // skip a control without a box, such as one only assistive technology reads
    const box = control.getBoundingClientRect();
    if (box.width <= 1 || box.height <= 1) {
        return undefined;
    }

    // find the nearest box the control lies wholly outside of, which does not scroll
    const view = control.ownerDocument.defaultView;
    for (let parent = control.parentElement; parent !== null; parent = parent.parentElement) {
        // stop at a layer drawn above the page, which no box clips
        const style = view?.getComputedStyle(parent);
        if (parent.matches(LAYERS) || style?.position === "fixed") {
            return undefined;
        }

        // refuse a box that clips the control out of sight
        const overflow = style?.overflowY ?? "visible";
        const isClipping = overflow === "hidden" || overflow === "clip";
        const frame = parent.getBoundingClientRect();
        const isOutside = box.top >= frame.bottom || box.bottom <= frame.top;
        if (isClipping && isOutside) {
            return parent.getAttribute("data-slot") ?? parent.tagName.toLowerCase();
        }
    }

    // find a control below the window of a document that does not scroll
    const root = control.ownerDocument.documentElement;
    const isFixed = view?.getComputedStyle(root).overflowY === "hidden";
    const isBelow = box.top >= (view?.innerHeight ?? Number.POSITIVE_INFINITY);

    return isFixed && isBelow ? "the window" : undefined;
}

/** Read the value of a field as a person reads it. */
function readValue(element: HTMLElement): string {
    // read the text of a select's chosen options
    if (element instanceof HTMLSelectElement) {
        return [...element.selectedOptions].map((option) => option.text).join(", ");
    }
    // read the text of an input or a text area
    else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        return element.value;
    }
    // refuse any other element
    else {
        throw new TypeError("only a field has a value");
    }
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

/** Append the real time now to a node's latest times in place, forgetting the oldest. */
function recordTime(timesByNode: WeakMap<object, number[]>, node: object): void {
    // append in place and cap to the latest window
    let times = timesByNode.get(node);
    if (times === undefined) {
        times = [];
        timesByNode.set(node, times);
    }
    times.push(now());
    if (times.length > NODE_RUNS) {
        times.shift();
    }
}

/** Read the real time in milliseconds, which the browser stamps events with past a faked clock. */
function now(): number {
    return new Event("time").timeStamp;
}

/** Walk a change down to the writes that caused it. */
function rootsOf(change: ChangeRecord): ChangeRecord[] {
    return change.causes === undefined ? [change] : change.causes.flatMap(rootsOf);
}

/** Read a fanout's runs as one scope's share of them, in the same window. */
function share(data: RateData): RateData {
    // divide the runs among the scopes that went hot
    const runs = data?.["runs"];
    const scopes = data?.["scopes"];

    return typeof runs === "number" && typeof scopes === "number"
        ? { runs: Math.ceil(runs / scopes), windowMs: data?.["windowMs"] }
        : data;
}
