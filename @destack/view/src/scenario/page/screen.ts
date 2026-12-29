import type { Clock } from "@destack/environment";
import { type JsonValue, present, schema } from "@destack/schema";
import { computeAccessibleName, getRole, isDisabled, isInaccessible } from "dom-accessibility-api";
import { OBSERVE } from "solid-js";
import { LOADING_DELAY } from "../../solid/loading.ts";
import { PLACE_DEPTH, ScopeProfiler, SOURCE_LENGTH } from "./profiler.ts";
import type { ClipboardFile } from "../step.ts";
import type { Locator } from "../locator.ts";
import { OBSERVED_STATES, type Observation } from "../observation.ts";

/**
 * The calls a diagnostic outside any owner shows.
 *
 * A flush or write reaches Solid's emitter through a few framework calls, then the caller's own.
 * Forty frames reach through an event dispatched inside an effect, up to the write that ran it.
 */
const CALL_DEPTH = 40;

/** The global a page exposes the parts a browser's driver calls on. */
export const TEST_GLOBAL = "destackTest";

/** The stamp in a trace before and after an element comes. */
export const RESTYLE_STAMP = "destack.restyle";

/** An object of a page that a browser's driver calls through the test global. */
export type TestTarget = "screen" | "synthetic" | "telemetry" | "page";

/** A page's telemetry, as OTLP/JSON: the spans it ended, its records and its metrics. */
export const PageTelemetry = schema.object({
    /** The spans, a traces request. */
    traces: schema.json(),
    /** The records, a logs request. */
    logs: schema.json(),
    /** The metrics, a metrics request. */
    metrics: schema.json(),
});
/** A page's telemetry, as OTLP/JSON. */
export type PageTelemetry = schema.Infer<typeof PageTelemetry>;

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

/** The elements a person types in or presses, besides hidden ones. */
const CONTROLS =
    'input:not([type="hidden"]), select, textarea, button, [role="combobox"], [role="button"]';

/** The elements whose own text a person reads, code and editors left out. */
const TEXTS = "span, p, div, label, td, th, li, a";

/** Text that starts as a JSON object or array does: a brace or bracket, then a quoted key. */
const JSON_START = /^\s*[[{]\s*"/u;

/** The layers drawn above the page, which escape the boxes around them. */
const LAYERS = "[popover], dialog, select:open";

/** The elements whose text is meant as source, such as code and editable text. */
const SOURCE = 'pre, code, [contenteditable="true"], textarea, [data-slot="code-block"]';

/** The element a loading boundary shows while its content loads. */
const LOADING = '[data-slot="loading"]';

/** The code of Solid's diagnostic about many hot scopes, which names no node. */
const FANOUT = "HOT_SCOPE_FANOUT";

/** The window of real time a hot scope diagnostic counts runs in, Solid's hot scope window. */
const HOT_WINDOW = 1000;

/** The scopes a hot scope diagnostic lists, the busiest, enough to see what drives it. */
const HOT_SCOPES = 6;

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
    /** The scopes that ran most when it fired, each with what drives it. */
    readonly scopes: readonly string[];
}

/** Read where a diagnostic sits: its components and line, else the calls that raised a non-rate. */
function placeOf(event: {
    readonly ownerPath?: readonly string[];
    readonly loc?: string;
    readonly data?: RateData;
}): string {
    // read the nearest components and the source line
    const owned = [
        ...ScopeProfiler.place(event.ownerPath),
        ...(event.loc === undefined ? [] : [event.loc]),
    ];

    // else read every call past Solid's emitter, by their function names
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = Number.POSITIVE_INFINITY;
    const calls = (new Error().stack ?? "").split("\n").map((line) => line.trim());
    Error.stackTraceLimit = limit;
    const emitter = calls.findIndex((line) => line.startsWith("at emitDiagnostic "));
    const callers = calls
        .slice(emitter + 1)
        .map((line) => line.replace(/^at /u, "").replace(/ \(.*\)$/u, ""))
        .slice(0, CALL_DEPTH);

    // place a rate at its scopes, which list what drives it
    const isRate = typeof event.data?.["windowMs"] === "number";

    return (owned.length > 0 || isRate ? owned : callers).join(" › ");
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
    /** Report whether the page is cut from a home, whose loads it settles without. */
    readonly #isCut: () => boolean;
    /** The ends of the screen's recordings. */
    readonly #ends: (() => void)[] = [];

    /** Create a screen of an element, its page settling by a wait. */
    constructor(
        container: HTMLElement,
        idle: () => Promise<void>,
        clock: Pick<Clock, "sleep">,
        isCut: () => boolean = () => false,
    ) {
        // store the container, its wait, its clock and its link
        this.container = container;
        this.#idle = idle;
        this.#clock = clock;
        this.#isCut = isCut;

        // record nothing on an installed page, whose build does not observe Solid
        if (OBSERVE === undefined) {
            return;
        }

        // profile the page's scopes
        const profiler = new ScopeProfiler();
        this.#ends.push(() => profiler[Symbol.dispose]());

        // place the fanouts a run raised at its code and writes
        const reruns = OBSERVE.records.subscribe("rerun", (_event, node) => {
            if (this.#fanouts.length > 0) {
                // keep those whose scope ran its share of runs within the window on the real clock
                const compute: unknown = Reflect.get(node, "_fn");
                const source = typeof compute === "function" ? compute.toString() : undefined;
                const fanouts = this.#fanouts
                    .splice(0)
                    .filter((fanout) => Screen.#isInWindow(fanout.share, node, profiler));
                this.#diagnostics.push(
                    ...fanouts.map(({ diagnostic }) => ({
                        ...diagnostic,
                        source,
                        writes: profiler.writes(node),
                        scopes: profiler.hot(0, HOT_WINDOW).slice(0, HOT_SCOPES),
                    })),
                );
            }
        });

        // store each diagnostic with the code of its node, which tells anonymous nodes apart
        const diagnostics = OBSERVE.diagnostics.subscribe((event, subject) => {
            // store only warnings and errors, as the console shows them too
            if (event.severity === "info" || !Screen.#isInWindow(event.data, subject, profiler)) {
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
                scopes: [],
                place: placeOf(event),
            };

            // hold a fanout for the run that raised it, which Solid tells next
            if (event.code === FANOUT) {
                this.#fanouts.push({ diagnostic, share: share(event.data) });
            }
            // store any other once its node's run ends, as Solid tells the causes of a run after its diagnostics
            else {
                queueMicrotask(() =>
                    this.#diagnostics.push({
                        ...diagnostic,
                        writes: profiler.writes(subject),
                    }),
                );
            }
        });

        // end the subscriptions with the screen
        this.#ends.push(reruns, diagnostics);
    }

    /** End the screen's recordings. */
    [Symbol.dispose](): void {
        this.#ends.splice(0).forEach((end) => end());
    }

    /** Report whether a diagnostic has no rate, or its events fall in its window of real time. */
    static #isInWindow(
        data: RateData,
        subject: object | undefined,
        profiler: ScopeProfiler,
    ): boolean {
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
        const recorded =
            typeof runs === "number" ? profiler.times(subject) : profiler.abandons(subject);
        const times = recorded.slice(-count);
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
        position: { readonly x: number; readonly y: number } | undefined,
        isPressed: boolean,
    ): Promise<{ readonly x: number; readonly y: number }> {
        // scroll the element into view as a person does before pointing at it
        const element = await this.find(locator);
        element.scrollIntoView({ block: "nearest", inline: "nearest" });

        // wait for a view transition to end, as the page takes no pointer while one runs
        const document = element.ownerDocument;
        while (document.documentElement.matches(":active-view-transition")) {
            await Screen.#turn();
        }
        const box = element.getBoundingClientRect();
        const point = {
            x: box.left + (position?.x ?? box.width / 2),
            y: box.top + (position?.y ?? box.height / 2),
        };

        // allow a point on a container around the element
        const hit = document.elementFromPoint(point.x, point.y);
        const isBeside =
            point.x < box.left || point.x > box.right || point.y < box.top || point.y > box.bottom;
        const isReached =
            hit === null ||
            hit === element ||
            element.contains(hit) ||
            (isBeside && hit.contains(element));

        // refuse a point under another element
        if (!isPressed && !isReached) {
            const layers = document
                .elementsFromPoint(point.x, point.y)
                .map((each) => Screen.#label(each))
                .join(" over ");
            const phase = document.documentElement.matches(":active-view-transition")
                ? "in a view transition"
                : "at rest";
            throw new TypeError(
                `pointing at ${JSON.stringify(locator)} is invalid: '${Screen.#describe(hit)}' covers it, its point '${String(Math.round(point.x))}', '${String(Math.round(point.y))}' reaching '${layers}' '${phase}'`,
            );
        }

        return point;
    }

    /** Move the focus to the element a locator matches, as the keyboard does. */
    async focus(locator: Locator, isSelecting: boolean): Promise<void> {
        // focus the element as the keyboard does
        const element = await this.find(locator);
        element.focus({ focusVisible: true });
        const isText =
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;

        // select a field's text, or an editor's
        if (isSelecting && isText) {
            element.select();
        } else if (isSelecting && element.isContentEditable) {
            element.ownerDocument.getSelection()?.selectAllChildren(element);
        }
    }

    /** Focus the element a locator matches and paste files into it. */
    async paste(locator: Locator, files: readonly ClipboardFile[]): Promise<void> {
        // focus the element, then build the files on a transfer of its window
        const element = await this.find(locator);
        element.focus({ focusVisible: true });
        const transfer = Screen.#transfer(element, files);

        // paste them where the focus is now
        const target = element.ownerDocument.activeElement ?? element;
        target.dispatchEvent(
            new ClipboardEvent("paste", {
                clipboardData: transfer,
                bubbles: true,
                cancelable: true,
            }),
        );
    }

    /** Drag files from the desktop over the center of the element a locator matches. */
    async dragOver(locator: Locator, files: readonly ClipboardFile[]): Promise<void> {
        await this.#drag(locator, files, ["dragenter", "dragover"]);
    }

    /** Drop files onto the center of the element a locator matches, as a drag from the desktop. */
    async drop(locator: Locator, files: readonly ClipboardFile[]): Promise<void> {
        await this.#drag(locator, files, ["dragenter", "dragover", "drop"]);
    }

    /** Send a drag of files from the desktop to the center of an element, as a run of events. */
    async #drag(
        locator: Locator,
        files: readonly ClipboardFile[],
        types: readonly string[],
    ): Promise<void> {
        // build the files on a transfer of the element's window
        const element = await this.find(locator);
        const transfer = Screen.#transfer(element, files);

        // send each event at the element's center
        const box = element.getBoundingClientRect();
        const point = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
        for (const type of types) {
            element.dispatchEvent(
                new DragEvent(type, {
                    ...point,
                    dataTransfer: transfer,
                    bubbles: true,
                    cancelable: true,
                }),
            );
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
        // read an attribute or a state, whether an element shows, or how many match
        else if ("attribute" in observation) {
            const value = this.locate(observation.of).getAttribute(observation.attribute);

            return value === null ? null : value.replaceAll(BIDI_CONTROLS, "");
        } else if ("style" in observation) {
            const element = this.locate(observation.of);
            const view = present(element.ownerDocument.defaultView, "the element's window");

            return view.getComputedStyle(element).getPropertyValue(observation.style);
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
        // refuse the served document, a screenshot and restyles
        else {
            throw new TypeError(
                "a page's synthetic screen reads no served document, screenshot or restyles: a browser driver reads them",
            );
        }
    }

    /** Put an empty element into the one a locator matches and take it out, stamping the trace. */
    restyle(locator: Locator): void {
        // style the page as it is
        const parent = this.locate(locator);
        const element = parent.ownerDocument.createElement("div");
        parent.getBoundingClientRect();

        // style it with the element, between two stamps
        stampRestyle();
        parent.append(element);
        element.getBoundingClientRect();
        stampRestyle();

        // leave the page as it was
        element.remove();
    }

    /** List the faults a person meets on the page. */
    faults(): string[] {
        // read each shown control and each shown text of the page
        const body = this.container.ownerDocument.body;
        const controls = [...body.querySelectorAll<HTMLElement>(CONTROLS)].filter(isVisible);
        const texts = [...body.querySelectorAll<HTMLElement>(TEXTS)].filter(isVisible);

        // refuse controls out of reach
        const unreachable = controls.flatMap((control) => {
            const clip = clipOf(control);

            return clip === undefined
                ? []
                : [`'${readName(control) || control.tagName}' sits out of reach in ${clip}`];
        });
        // refuse covered controls
        const covers = controls.flatMap((control) => {
            const cover = coverOf(control);

            return cover === undefined
                ? []
                : [`'${readName(control) || control.tagName}' sits under ${cover}`];
        });

        // refuse text past its box
        const clips = texts.flatMap((element) =>
            clipsText(element) ? [`'${ownText(element).slice(0, TEXT_LENGTH)}' is cut off`] : [],
        );

        // refuse text written as JSON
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
            ({ code, message, source, writes, place, scopes }) =>
                `${code} (${message}) in ${source?.slice(0, SOURCE_LENGTH) ?? "an unnamed node"}, via ${writes.join(", ")}, at ${place}${scopes.length === 0 ? "" : `, scopes ${scopes.join("; ")}`}`,
        );

        return [...unreachable, ...covers, ...clips, ...raw, ...found];
    }

    /** Wait until the page's work and loading content settle, refusing loads past the timeout. */
    async settle(): Promise<void> {
        // drain reactive work and tracked tasks before waiting on any loading boundary
        const page = this.container.ownerDocument;
        await this.#idle();

        // wait for any loading boundary via DOM mutations, advancing paused time only while still loading
        const timeout = this.#isCut() ? LOADING_DELAY : WAIT_TIMEOUT;
        for (
            let waited = 0;
            page.querySelector(LOADING) !== null && waited < timeout;
            waited += FRAME_INTERVAL
        ) {
            await this.#waitForLoadingChange();
            await this.#idle();
        }

        // refuse to go on while a boundary still loads, listing what each shows meanwhile
        const loading = [...page.querySelectorAll(LOADING)].map((element) =>
            Screen.#loading(element),
        );
        if (loading.length > 0 && !this.#isCut()) {
            throw new TypeError(
                `the page still loads after ${WAIT_TIMEOUT} ms: ${JSON.stringify(loading)}`,
            );
        }
    }

    /** Wait for a DOM change of the page or one frame tick on paused time. */
    #waitForLoadingChange(): Promise<void> {
        // wake immediately when a loading boundary mutates instead of waiting out the full frame
        return new Promise<void>((resolve) => {
            // resolve with the first of both
            let isDone = false;
            const finish = () => {
                if (!isDone) {
                    isDone = true;
                    observer?.disconnect();
                    resolve();
                }
            };

            // wait for a mutation or a frame
            const observer =
                typeof MutationObserver === "function" ? new MutationObserver(finish) : undefined;
            observer?.observe(this.container.ownerDocument, {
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

    /** Build files on a transfer of an element's window, which takes only its own files. */
    static #transfer(element: HTMLElement, files: readonly ClipboardFile[]): DataTransfer {
        // take the window's own constructors
        const view = present(element.ownerDocument.defaultView, "the window of an element");
        const transfer = new view.DataTransfer();

        // add each file from its bytes
        for (const each of files) {
            const bytes = Uint8Array.fromBase64(each.base64);
            transfer.items.add(new view.File([bytes], each.name, { type: each.type }));
        }

        return transfer;
    }

    /** Wait one turn of the event loop through a message, which a paused clock leaves running. */
    static async #turn(): Promise<void> {
        // post a message to a channel and wait for it to arrive
        const channel = new MessageChannel();
        const turned = new Promise<void>((resolve) => {
            channel.port1.addEventListener("message", () => resolve(), { once: true });
        });
        channel.port1.start();
        channel.port2.postMessage(undefined);
        await turned;
        channel.port1.close();
    }

    /** Describe an element by its tag, slot and label, then its nearest slotted ancestor's. */
    static #describe(element: Element): string {
        // read the element, then the nearest slotted ancestor around it
        const slotted = element.parentElement?.closest("[data-slot]");

        return slotted === null || slotted === undefined
            ? Screen.#label(element)
            : `${Screen.#label(element)} in ${Screen.#label(slotted)}`;
    }

    /** Label an element by its tag, slot and accessible label. */
    static #label(element: Element): string {
        return [
            element.tagName.toLowerCase(),
            element.getAttribute("data-slot") ?? "",
            element.getAttribute("aria-label") ?? "",
        ]
            .filter((part) => part !== "")
            .join(" ");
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
        // describe any other element by the named elements around it, the nearest last, and its text
        else {
            const around: string[] = [];
            let named = element.parentElement?.closest("[data-slot]");
            while (named instanceof Element && around.length < PLACE_DEPTH) {
                around.unshift(present(named.getAttribute("data-slot"), "the slot of an element"));
                named = named.parentElement?.closest("[data-slot]");
            }

            return { place: around.join(" › "), text: element.textContent };
        }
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
    // leave out what a picture draws, such as the initials of an avatar
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = "";
    while (walker.nextNode() !== null) {
        const picture = walker.currentNode.parentElement?.closest("[role=img]") ?? null;
        const isDrawn = picture !== null && picture !== element && element.contains(picture);
        text += isDrawn ? "" : (walker.currentNode.nodeValue ?? "");
    }

    return text.replaceAll(BIDI_CONTROLS, "").replaceAll(/\s+/gu, " ").trim();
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

/** Find the box that covers a control's middle. */
function coverOf(control: HTMLElement): string | undefined {
    // read the control's visible part and state
    const box = visibleRect(control);
    const isEmpty = box.width <= 1 || box.height <= 1;
    const isClear = isSeeThrough(control);
    const isPassive = getComputedStyle(control).pointerEvents === "none";
    const modal = control.ownerDocument.querySelector("dialog:modal");
    const isInert =
        control.closest("[inert]") !== null || (modal !== null && !modal.contains(control));

    // skip one whose middle is scrolled out of view, as a person scrolls to it first
    const whole = control.getBoundingClientRect();
    const [middle, centre] = [whole.left + whole.width / 2, whole.top + whole.height / 2];
    const isScrolledOut =
        middle < box.left || middle > box.right || centre < box.top || centre > box.bottom;

    // skip empty, clear, passive and inert controls
    if (isEmpty || isScrolledOut || isClear || isPassive || isInert) {
        return undefined;
    }

    // hit the middle of its visible part
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = control.ownerDocument.elementFromPoint(x, y);

    // skip hits on the control
    if (hit === null || control.contains(hit) || hit.contains(control)) {
        return undefined;
    }

    // allow layers, sticky boxes and labels
    const isLayer = hit.closest(LAYERS) !== null;
    const isUnderSticky = isSticky(hit);
    const isLabel = hit.closest("label")?.control === control;

    return isLayer || isUnderSticky || isLabel
        ? undefined
        : (hit.getAttribute("data-slot") ?? hit.tagName.toLowerCase());
}

/** Read the part of an element's box a person sees, inside its clipping boxes and the window. */
function visibleRect(element: HTMLElement): DOMRect {
    // cut its box to the window
    const view = element.ownerDocument.defaultView;
    const box = element.getBoundingClientRect();
    let left = Math.max(box.left, 0);
    let top = Math.max(box.top, 0);
    let right = Math.min(box.right, view?.innerWidth ?? box.right);
    let bottom = Math.min(box.bottom, view?.innerHeight ?? box.bottom);

    // cut it to each clipping box
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
            const frame = parent.getBoundingClientRect();
            left = Math.max(left, frame.left);
            top = Math.max(top, frame.top);
            right = Math.min(right, frame.right);
            bottom = Math.min(bottom, frame.bottom);
        }
    }

    return new DOMRect(left, top, Math.max(right - left, 0), Math.max(bottom - top, 0));
}

/** Whether an element or a box around it is fully transparent. */
function isSeeThrough(element: HTMLElement): boolean {
    for (let each: HTMLElement | null = element; each !== null; each = each.parentElement) {
        if (getComputedStyle(each).opacity === "0") {
            return true;
        }
    }

    return false;
}

/** Whether an element or a box around it sticks while its container scrolls. */
function isSticky(element: Element): boolean {
    for (let each: Element | null = element; each !== null; each = each.parentElement) {
        if (getComputedStyle(each).position === "sticky") {
            return true;
        }
    }

    return false;
}

/** Report whether an element clips its text without an ellipsis or a fade. */
function clipsText(element: HTMLElement): boolean {
    // read the clip and the ellipsis or fade that marks it
    const style = getComputedStyle(element);
    const isClipping = style.overflowX === "hidden" || style.overflowX === "clip";
    const isMasked = style.maskImage !== "none" && style.maskImage !== "";
    const isMarked = style.textOverflow === "ellipsis" || isMasked;

    // skip visually hidden text
    const isVisuallyHidden = element.clientWidth <= 1;

    return (
        isClipping &&
        !isMarked &&
        !isVisuallyHidden &&
        element.scrollWidth > element.clientWidth &&
        ownText(element).trim() !== ""
    );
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

/** Read a fanout's runs as one scope's share of them, in the same window. */
function share(data: RateData): RateData {
    // divide the runs among the scopes that went hot
    const runs = data?.["runs"];
    const scopes = data?.["scopes"];

    return typeof runs === "number" && typeof scopes === "number"
        ? { runs: Math.ceil(runs / scopes), windowMs: data?.["windowMs"] }
        : data;
}

/** Stamp the trace through the console, as a paused clock replaces `performance`. */
function stampRestyle(): void {
    // oxlint-disable-next-line no-console -- a stamp logs nothing
    console.timeStamp(RESTYLE_STAMP);
}
