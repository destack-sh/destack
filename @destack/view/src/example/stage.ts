import type { ObjectType } from "@destack/object";
import { InstallationOrigin } from "@destack/account/address";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { type Clock, Environment, type Scheduler } from "@destack/environment";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { Operation, Reference, Scenario, SetStep } from "@destack/package/declare";
import { SimulationStep } from "@destack/environment/simulation/step";
import { type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { ActionInput, type ActionInputDescription, CallStep } from "@destack/object";
import { Component } from "../declare/component.ts";
import { Catalog } from "@destack/locale";
import type { PackageId } from "@destack/package";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "../declare/context.ts";
import type { JSX } from "@solidjs/web";
import { computeAccessibleName, getRole, isDisabled, isInaccessible } from "dom-accessibility-api";
import { createSignal, flush } from "solid-js";
import { Globals, type Locator, OBSERVED_STATES, Observation, Step } from "../scenario/index.ts";
import { Keyboard } from "./keyboard.ts";
import { Pointer } from "./pointer.ts";
import { renderScenario } from "./frame.ts";
import type { PageDeclarations } from "../page/view.ts";
import { Matrix } from "./matrix.ts";
import { type CheckResult, ExampleRequest, MatrixAxes, ExampleEvent } from "../page/message.ts";

/** The parameter of a page's address naming the lowest level its console logs, such as `debug`. */
export const LOG_PARAMETER = "log";

/** The global a page exposes its stage as. */
export const STAGE = "destackStage";

/** The invisible marks ordering text of both directions, as UAX #9 lists them. */
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** A popover the test DOM marks as shown. */
const SHOWN_POPOVER = "[data-popover-open]";

/** How long a step waits on a settled page for its target, Playwright's default expect timeout. */
const REACH_TIMEOUT = 5000;

/** How often a waiting step looks for its target again, one frame at 60 Hz. */
export const REACH_INTERVAL = 16;

/** A scenario's declaration as a page renders it, with the properties a set step changes. */
interface Rendered {
    /** The properties it declares. */
    readonly declared: readonly string[];
    /** Replace some of the properties. */
    readonly set: (properties: JsonObject) => void;
}

/** A scenario's declaration rendered on a page, which steps act on and observations read. */
export class Stage {
    /** The element around the rendered declaration. */
    readonly container: HTMLElement;
    /** The rendered declaration. */
    readonly #rendered: Rendered;
    /** The unmounting of the declaration. */
    readonly #mounted: DisposableStack;
    /** The pointer the steps point with. */
    readonly #pointer: Pointer;
    /** The keyboard the steps type with. */
    readonly #keyboard: Keyboard;
    /** The world's tasks in flight on the page, such as a view opening its scopes. */
    readonly #tasks: ReadonlySet<Promise<unknown>>;
    /** The page's scheduler, which yields to its event loop. */
    readonly #scheduler: Scheduler;
    /** The page's clock, which bounds how long a step waits for its target. */
    readonly #clock: Clock;

    /** Create a stage of a rendered declaration. */
    private constructor(
        container: HTMLElement,
        rendered: Rendered,
        mounted: DisposableStack,
        pointer: Pointer,
        tasks: ReadonlySet<Promise<unknown>>,
        scheduler: Scheduler,
        clock: Clock,
    ) {
        // store the container, the declaration, its unmounting, the pointer, the keyboard and the tasks
        this.container = container;
        this.#rendered = rendered;
        this.#mounted = mounted;
        this.#pointer = pointer;
        this.#keyboard = new Keyboard(container.ownerDocument);
        this.#tasks = tasks;
        this.#scheduler = scheduler;
        this.#clock = clock;
    }

    /** Wait until the world has no task in flight, including those the finished ones started. */
    async idle(): Promise<void> {
        // run the pending reactive work and the tasks it starts, until a turn of the event loop starts none
        do {
            flush();
            await Promise.allSettled(this.#tasks);
            await this.#scheduler.yield();
            flush();
        } while (this.#tasks.size > 0);
    }

    /** Render a scenario's declaration into a container, translated by the catalogs. */
    static render<Of, Step, Observation, Scope>(
        container: HTMLElement,
        scenario: Scenario<Of, Step, Observation, Scope, JSX.Element>,
        properties: JsonObject,
        environment: BrowserEnvironment,
        page: {
            readonly catalogs?: readonly Catalog[];
            readonly globals?: Globals;
            readonly objects?: readonly ObjectType[];
            readonly declared?: PageDeclarations;
        } = {},
    ): Stage {
        // render over the properties a set step or a host changes: those given, its set steps' and its component's
        const definitions = Component.is(scenario.of) ? scenario.of.properties : {};
        const declared = [
            ...new Set([
                ...Object.keys(properties),
                ...Object.keys(Scenario.properties(scenario)),
                ...Object.keys(definitions),
            ]),
        ];
        const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};
        const [values, setValues] = createSignal<Record<string, unknown>>({
            ...defaults,
            ...properties,
        });
        const reactive = Object.defineProperties(
            {},
            Object.fromEntries(
                declared.map((key) => [key, { enumerable: true, get: () => values()[key] }]),
            ),
        );

        // count the world's tasks in flight, which a driver waits out before each step
        const tasks = new Set<Promise<unknown>>();
        const counted: BrowserEnvironment = {
            ...environment,
            scheduler: {
                yield: async () => environment.scheduler.yield(),
                run: async (start, options) => environment.scheduler.run(start, options),
                waitUntil: async (settled) => environment.scheduler.waitUntil(settled),
                task: async (start) => {
                    const running = environment.scheduler.task(start);
                    tasks.add(running);
                    try {
                        return await running;
                    } finally {
                        tasks.delete(running);
                    }
                },
            },
        };

        // mount it in its own element with the scenario's globals over the page's
        const mounted = new DisposableStack();
        const element = container.ownerDocument.createElement("div");
        container.append(element);
        const own = scenario.globals === undefined ? undefined : Globals.parse(scenario.globals);
        const globals =
            page.globals === undefined && own === undefined
                ? undefined
                : { ...page.globals, ...own };
        mounted.defer(
            renderScenario(
                element,
                {
                    scenario,
                    properties: reactive,
                    ...(page.catalogs === undefined ? {} : { catalogs: page.catalogs }),
                    ...(page.objects === undefined ? {} : { objects: page.objects }),
                    ...(globals === undefined ? {} : { globals }),
                    ...(page.declared === undefined ? {} : { declared: page.declared }),
                },
                counted,
            ),
        );
        const rendered = {
            declared,
            set: (changed: JsonObject) => setValues((current) => ({ ...current, ...changed })),
        };

        return new Stage(
            container,
            rendered,
            mounted,
            new Pointer(globals?.pointer ?? "mouse"),
            tasks,
            environment.scheduler,
            environment.clock,
        );
    }

    /** Host a page's scenarios: show the one its address gives, then each one its host asks for. */
    static async host(
        element: HTMLElement,
        library: Library,
        objects: readonly ObjectType[],
        declared: PageDeclarations,
        owner: PackageId,
        system: BrowserEnvironment,
    ): Promise<void> {
        // log the homes' records to the page's console from the level its address asks, failures as errors
        const url = new URL(system.navigation.currentEntry.url);
        const level = url.searchParams.get(LOG_PARAMETER) ?? undefined;
        const exporter = new LineExporter(
            (line, severity) => LineExporter.console(line, severity),
            LineExporter.options({ [LOG_LEVEL_VARIABLE]: level }),
        );
        const telemetry = exporter.telemetry(system.clock, system.telemetry.context);
        const environment = Environment.instrument(system, telemetry);

        // fetch every catalog the page's builds serve, as its context lists them
        const catalogs = await fetchCatalogs(owner, environment);

        // show what the address gives, talking to its host: another installation of the space, else the page's own origin
        // NOTE #Security: only an installation of the page's own space may host it and read its scenarios
        const asked = URL.parse(url.searchParams.get(HOST_PARAMETER) ?? "");
        const origin =
            asked !== null && InstallationOrigin.isSameSpace(url, asked)
                ? asked.origin
                : url.origin;

        // keep a look-only page, such as a matrix's cell, out of the focus and the pointer
        const isInert = url.searchParams.has("inert");
        element.inert = isInert;

        // let go of the focus a modal dialog takes, which the platform exempts from inertness
        if (isInert) {
            element.ownerDocument.addEventListener("focusin", release, { capture: true });
        }
        // take the host's requests before showing anything, so none is lost while the first draws
        let current: Presentation | undefined;
        let showing = Promise.resolve();
        window.addEventListener("message", (event: MessageEvent<unknown>) => {
            // take only the parent's requests of this origin
            const request =
                event.source === window.parent ? ExampleRequest.read(event, origin) : undefined;
            if (request === undefined) {
                return;
            }
            // show another example or scenario, one at a time in the order asked, taking the last down once the next is drawn
            if (request.destack === "show") {
                showing = showing.then(async () => {
                    const next = await show(
                        { element, library, catalogs, objects, declared, environment, origin },
                        request,
                    );
                    current?.dispose();
                    current = next;
                });
            }
            // pass it on, after what is being shown
            else {
                void showing.then(() => current?.receive(request));
            }
        });

        // show the one its address gives, else the page's first
        const [entry] = Object.keys(library);
        const first = {
            name: url.searchParams.get("name") ?? present(entry, "an example of the page"),
            globals: schema.json().parse(JSON.parse(url.searchParams.get("globals") ?? "{}")),
            properties: schema
                .jsonObject()
                .parse(JSON.parse(url.searchParams.get("properties") ?? "{}")),
            matrix: MatrixAxes.nullable().parse(
                JSON.parse(url.searchParams.get("matrix") ?? "null"),
            ),
        };
        showing = showing.then(async () => {
            current = await show(
                { element, library, catalogs, objects, declared, environment, origin },
                first,
            );
        });
        await showing;
    }

    /** Act one step of a scenario, returning the result of each of its checks. */
    async play(
        steps: readonly {
            readonly step: SetStep | Step | CallStep | SimulationStep;
            readonly checks: readonly unknown[];
        }[],
        index: number,
        pause: (milliseconds: number) => Promise<void>,
    ): Promise<CheckResult[]> {
        // act the step, waiting out a pause by the page's clock
        const { step, checks } = present(steps[index], `step ${String(index)} of the scenario`);
        await this.act(step, pause);

        // observe each check, comparing what it saw with what it expects
        const results = checks.flatMap((check) => {
            // skip a check that reads telemetry, which a page does not record
            const parsed = ObservedCheck.safeParse(check);
            if (!parsed.success) {
                return [];
            }

            // compare what the page shows with what the check expects
            const { is: _, ...observation } = parsed.data;
            const seen = this.observe(Observation.parse(observation));

            return [{ seen, isPassed: JSON.stringify(seen) === JSON.stringify(parsed.data.is) }];
        });

        return results;
    }

    /** Take one step on the page as a person would, waiting by a clock. */
    async act(
        step: SetStep | Step | CallStep | SimulationStep,
        wait: (milliseconds: number) => Promise<void>,
    ): Promise<void> {
        // focus, point, click, scroll or press as a person
        if ("focus" in step) {
            (await this.reach(step.focus)).focus();
        } else if ("click" in step) {
            this.#pointer.move(await this.reach(step.click), step.position);
            this.#pointer.press(step.button);
            this.#pointer.release();
        } else if ("pointerMove" in step) {
            this.#pointer.move(await this.reach(step.pointerMove), step.position);
        } else if ("pointerDown" in step) {
            this.#pointer.press(step.pointerDown.button);
        } else if ("pointerUp" in step) {
            this.#pointer.release();
        } else if ("wheel" in step) {
            this.#pointer.wheel(step.wheel.deltaX ?? 0, step.wheel.deltaY ?? 0);
        }
        // type into the focus, or the target focused first as a browser does before the key
        else if ("press" in step) {
            if (step.target !== undefined) {
                (await this.reach(step.target)).focus();
                flush();
            }
            this.#keyboard.press(step.press);
        } else if ("fill" in step) {
            this.#keyboard.fill(await this.reach(step.fill), step.value);
        }
        // change the declaration's properties
        else if ("set" in step) {
            this.set(step.set);
        }
        // refuse a call, which a view makes when it opens, before its other steps
        else if ("call" in step) {
            throw new TypeError(
                `a page makes '${step.call}' only as its view opens, before other steps`,
            );
        }
        // let time pass, refusing the simulation's faults, which a page has none of
        else if ("wait" in step) {
            await wait(step.wait);
        } else {
            throw new TypeError(`a page takes no '${Object.keys(step).join(", ")}' step`);
        }
        flush();
    }

    /** Unmount the declaration. */
    dispose(): void {
        this.#mounted.dispose();
    }

    /** Change the declaration's properties, refusing ones it does not declare. */
    set(properties: JsonObject): void {
        const undeclared = Object.keys(properties).filter(
            (key) => !this.#rendered.declared.includes(key),
        );
        if (undeclared.length > 0) {
            throw new TypeError(`the declaration does not declare '${undeclared.join(", ")}'`);
        }
        this.#rendered.set(properties);
    }

    /** Read the viewport point on the element a locator matches. */
    async point(
        locator: Locator,
        position?: { readonly x: number; readonly y: number },
    ): Promise<{ readonly x: number; readonly y: number }> {
        const box = (await this.reach(locator)).getBoundingClientRect();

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
        // read the whole screen's markup, refusing a screenshot, which only the browser takes
        else if ("markup" in observation) {
            return this.container.ownerDocument.body.outerHTML;
        } else {
            throw new TypeError("a page's stage takes no screenshot: a browser driver takes it");
        }
    }

    /** Find the one element a locator matches, waiting as a person would until it shows. */
    async reach(locator: Locator): Promise<HTMLElement> {
        // look again once the page settles, counting only the time waited on a settled page,
        //  as settling takes as long as the page loads, by whichever clock drives it
        await this.idle();
        for (
            let waited = 0;
            this.#count(locator) !== 1 && waited < REACH_TIMEOUT;
            waited += REACH_INTERVAL
        ) {
            await this.#clock.sleep(REACH_INTERVAL);
            await this.idle();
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
        // search inside the located scope
        const scope = locator.within === undefined ? this.container : this.locate(locator.within);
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
            matched = elements.filter((element) => isInnermostText(element, locator.text));
        } else if ("testId" in locator) {
            matched = elements.filter((element) => element.dataset["testid"] === locator.testId);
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
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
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

/** Report whether a module's export is a scenario a page shows. */
function isShowable(
    value: unknown,
): value is Scenario<unknown, unknown, unknown, unknown, JSX.Element> {
    return (
        typeof value === "object" && value !== null && "kind" in value && value.kind === "scenario"
    );
}

/** A page's scenarios by name, each with how to load it. */
type Library = Readonly<
    Record<
        string,
        {
            /** Load its module's export. */
            readonly load: () => Promise<unknown>;
        }
    >
>;

/** What a page shows: an example or scenario by name, its globals, properties and matrix axes. */
type Address = Omit<Extract<ExampleRequest, { readonly destack: "show" }>, "destack">;

/** What a page shows now: how it takes its host's requests, and how to take it down. */
interface Presentation {
    /** Take a request of the host. */
    readonly receive: (request: ExampleRequest) => void;
    /** Take it down, leaving the element empty. */
    readonly dispose: () => void;
}

/** Show an example alone, laid out as a matrix, or a scenario, telling the host what it may do. */
async function show(host: Omit<Page, "globals">, address: Address): Promise<Presentation> {
    // load the scenario by its name, refusing anything else
    const { name } = address;
    const entry = present(host.library[name], `the scenario '${name}' of the page`);
    const value = await entry.load();
    if (!isShowable(value)) {
        throw new TypeError(`'${name}' is invalid: not a scenario`);
    }

    // show it in its own element, removed with it
    const element = host.element.ownerDocument.createElement("div");
    host.element.append(element);
    const globals = Globals.parse(address.globals);
    const page = { ...host, element, globals };

    // lay a point out along its axes, else show it alone, else play a trajectory
    const isPoint = Scenario.isPoint(value);
    if (isPoint && address.matrix !== null) {
        return showMatrix(value, name, address.properties, address.matrix, page);
    } else if (isPoint) {
        return showPoint(value, address.properties, page);
    } else {
        return await showScenario(value, page);
    }
}

/** The page an example or scenario shows on, the types it stores, and what its package declares. */
interface Page {
    /** The element it shows in, which it removes once taken down. */
    readonly element: HTMLElement;
    /** The page's scenarios. */
    readonly library: Library;
    /** The catalogs translating them. */
    readonly catalogs: readonly Catalog[];
    /** The object types of the packages its views open, which its samples store. */
    readonly objects: readonly ObjectType[];
    /** The declarations of the page's package that its views run with. */
    readonly declared: PageDeclarations;
    /** The page's environment. */
    readonly environment: BrowserEnvironment;
    /** The globals it renders with. */
    readonly globals: Globals;
    /** The origin of the page and its host. */
    readonly origin: string;
}

/** Lay a point out along its axes, laying the cells out again as its values or axes change. */
function showMatrix(
    scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
    name: string,
    given: JsonObject,
    axes: MatrixAxes,
    page: Page,
): Presentation {
    // draw every cell of the axes with the point's values, telling the host the cell picked
    const { element, catalogs, objects, declared, environment, globals, origin } = page;
    const values = valuesOf(scenario, given);
    const matrix = new Matrix(
        element,
        name,
        { scenario, globals, catalogs, objects, declared },
        values,
        axes,
        environment,
        {
            choose: (chosen) => ExampleEvent.send({ destack: "cell", values: chosen }, origin),
            open: (opened) => ExampleEvent.send({ destack: "open", values: opened }, origin),
        },
    );
    tellPoint(scenario, values, origin);

    return {
        receive: (request) => {
            // take changed values or other axes
            if (request.destack === "set") {
                matrix.set(request.properties);
            } else if (request.destack === "axes") {
                matrix.arrange(request.axes);
            }
        },
        dispose: () => {
            matrix.dispose();
            element.remove();
        },
    };
}

/** Show a point alone, the given properties over its own, telling the host what may change. */
function showPoint(
    scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
    given: JsonObject,
    page: Page,
): Presentation {
    // stage the point with its properties and those given
    const stage = stageOf(scenario, { ...Scenario.properties(scenario), ...given }, page);
    tellPoint(scenario, valuesOf(scenario, given), page.origin);

    return {
        receive: (request) => {
            if (request.destack === "set") {
                stage.set(request.properties);
            }
        },
        dispose: () => {
            stage.dispose();
            page.element.remove();
        },
    };
}

/** Show a trajectory at its start, tell the host its steps, and act each one it asks for. */
async function showScenario(
    scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
    page: Page,
): Promise<Presentation> {
    // stage it with its start's properties, waiting by the page's clock
    const start = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
    const stage = stageOf(scenario, start, page);
    const wait = async (milliseconds: number) =>
        new Promise<void>((resolve) => {
            page.environment.clock.setTimeout(resolve, milliseconds);
        });

    // take the start's steps other than properties and opening calls, each once the page settles
    for (const step of Scenario.start(scenario)) {
        if (!("set" in Object(step)) && !("call" in Object(step))) {
            await stage.idle();
            await stage.act(StageStep.parse(step), wait);
        }
    }
    const entries = scenario.when.map((each) => Reference.resolve(each, scenario.parameters));
    const steps = entries.map((each) => ({
        step: StageStep.parse(Operation.step(each)),
        checks: Operation.of(each).then ?? [],
    }));

    // tell the host its steps
    ExampleEvent.send(
        {
            destack: "scenario",
            name: scenario.name,
            description: scenario.description,
            steps: steps.map(({ step }) => step),
        },
        page.origin,
    );

    return {
        receive: (request) => {
            // act the step asked for, then tell the host what its checks saw
            if (request.destack === "act") {
                const { index } = request;
                void stage.play(steps, index, wait).then((results) => {
                    ExampleEvent.send({ destack: "step", index, results }, page.origin);
                });
            }
        },
        dispose: () => {
            stage.dispose();
            page.element.remove();
        },
    };
}

/** Stage a scenario's declaration on a page, exposing the stage to a test's driver. */
function stageOf(
    scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
    properties: JsonObject,
    page: Page,
): Stage {
    // render the declaration, and expose the stage
    const stage = Stage.render(page.element, scenario, properties, page.environment, {
        catalogs: page.catalogs,
        globals: page.globals,
        objects: page.objects,
        declared: page.declared,
    });
    Reflect.set(globalThis, STAGE, stage);

    return stage;
}

/** Read a point's values: its component's defaults, its own properties, then those given. */
function valuesOf(scenario: Scenario, given: JsonObject): JsonObject {
    const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};

    return schema.jsonObject().parse({ ...defaults, ...Scenario.properties(scenario), ...given });
}

/** Tell the host a point is shown: its description, its inputs and their values. */
function tellPoint(scenario: Scenario, values: JsonObject, origin: string): void {
    ExampleEvent.send(
        {
            destack: "example",
            name: scenario.name,
            description: scenario.description,
            inputs: inputsOf(scenario),
            values,
        },
        origin,
    );
}

/** Fetch every catalog the page's builds serve, as the page's context lists them below its base. */
async function fetchCatalogs(
    owner: PackageId,
    environment: BrowserEnvironment,
): Promise<Catalog[]> {
    // read the page's context, which lists the catalogs
    const element = document.getElementById(CONTEXT_ELEMENT);
    if (element === null) {
        throw new TypeError(`the page has no '${CONTEXT_ELEMENT}' context`);
    }
    const context = ViewContext.parse(JSON.parse(element.textContent));
    const root = `${new URL(environment.navigation.currentEntry.url).origin}${context.base}`;

    return Promise.all(
        context.catalogs.map(async (path) => {
            // fetch each at its build path, refusing one that does not load
            const response = await environment.network.fetch(new Request(`${root}/${path}`));
            if (!response.ok) {
                throw new TypeError(
                    `could not read the catalog at '${path}': status '${String(response.status)}'`,
                );
            }

            return Catalog.of(path, await response.json(), owner);
        }),
    );
}

/** Describe the inputs a host changes a point's component by, objects aside. */
function inputsOf(scenario: Scenario): ActionInputDescription[] {
    // describe each property of the component the point shows, none for anything else
    const definitions = Component.is(scenario.of) ? scenario.of.properties : {};

    return Object.entries(definitions).flatMap(([name, definition]) => {
        const input = definition === undefined ? undefined : ActionInput.of(name, definition);

        return input === undefined || input.value.kind === "object" ? [] : [input.describe()];
    });
}

/** A check of a step that observes the page, and the value it expects. */
const ObservedCheck = schema.looseObject({
    /** The value it expects. */
    is: schema.json(),
});

/** A step a page takes: a property change, a person's input, or a wait. */
const StageStep = schema.union([SetStep, Step, CallStep, SimulationStep]);

/** Let go of the focus that landed on an element of a look-only page. */
function release(event: FocusEvent): void {
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
}
