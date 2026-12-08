import type { ObjectType } from "@destack/object";
import { InstallationOrigin } from "@destack/account/address";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { type Clock, Environment, type Scheduler } from "@destack/environment";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { SpanBuffer } from "@destack/telemetry/otlp";
import { Operation, Reference, Scenario, SetStep } from "@destack/scenario";
import { SimulationStep } from "@destack/environment/simulation/step";
import { type JsonObject, present, schema } from "@destack/schema";
import { ActionInput, type ActionInputDescription, CallStep } from "@destack/object";
import { Component } from "../declare/component.ts";
import { Catalog } from "@destack/locale";
import type { PackageId } from "@destack/package";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "../declare/context.ts";
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { type ActionStep, Globals, Observation, Step } from "../scenario/index.ts";
import { palette } from "../page/action.ts";
import { KeyboardDriver } from "./keyboard.ts";
import { type Action } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { SCREEN, Screen } from "./screen.ts";
import { PointerDriver } from "./pointer.ts";
import { type Frame, renderScenario } from "./frame.ts";
import type { PageDeclarations } from "../page/view.ts";
import { Matrix } from "./matrix.ts";
import { type CheckResult, PreviewRequest, MatrixAxes, PreviewEvent } from "../page/message.ts";

/** The parameter of a page's address naming the lowest level its console logs, such as `debug`. */
export const LOG_PARAMETER = "log";

/** The global a page exposes its stage as. */
export const STAGE = "destackStage";

/** The parameter of a page's address with the clock it runs on, the world's when absent. */
export const CLOCK_PARAMETER = "clock";

/** The clock a page runs on: the world's, which its host moves, or the browser's own. */
export const PageClock = schema.enum(["world", "real"]);
/** The clock a page runs on. */
export type PageClock = schema.Infer<typeof PageClock>;

/** The global a page on the real clock exposes its ended spans as. */
export const SPANS = "destackSpans";

/** How a page runs actions: by key, by control, through the palette, or as a call. */
export type ActionMode = NonNullable<Globals["action"]>;

/** A scenario's declaration as a page renders it, with the properties a set step changes. */
interface Rendered {
    /** The properties it declares. */
    readonly declared: readonly string[];
    /** Replace some of the properties. */
    readonly set: (properties: JsonObject) => void;
}

/** Wait for a result, moving a world's time meanwhile. */
type Wait = <Value>(result: Promise<Value>) => Promise<Value>;

/** A scenario's declaration rendered on a page, which steps act on and observations read. */
export class Stage {
    /** The page's document, where the steps find their targets and the checks read. */
    readonly screen: Screen;
    /** The rendered declaration. */
    readonly #rendered: Rendered;
    /** The unmounting of the declaration. */
    readonly #mounted: DisposableStack;
    /** The pointer the steps point with. */
    readonly #pointer: PointerDriver;
    /** The keyboard the steps type with. */
    readonly #keyboard: KeyboardDriver;
    /** The frame the declaration renders in, with its page's actions. */
    readonly #frame: Frame;
    /** How action steps run. */
    readonly #mode: ActionMode;
    /** Sleep on the page's clock, moving a world's time meanwhile. */
    readonly #sleep: (milliseconds: number) => Promise<void>;

    /** Create a stage of a rendered declaration. */
    private constructor(
        container: HTMLElement,
        rendered: Rendered,
        mounted: DisposableStack,
        frame: Frame,
        mode: ActionMode,
        pointer: PointerDriver,
        tasks: ReadonlySet<Promise<unknown>>,
        scheduler: Scheduler,
        clock: Clock,
        wait: Wait,
    ) {
        // store the declaration, its unmounting and frame, the pointer and the keyboard
        this.#rendered = rendered;
        this.#mounted = mounted;
        this.#frame = frame;
        this.#mode = mode;
        this.#pointer = pointer;
        this.#keyboard = new KeyboardDriver(container.ownerDocument);
        this.#sleep = async (milliseconds) => wait(clock.sleep(milliseconds));

        // settle the screen once the world has no task in flight, including those the finished ones started
        const idle = async () => {
            // run the pending reactive work and the tasks it starts, until a turn of the event loop starts none
            do {
                flush();
                await wait(Promise.allSettled(tasks));
                await scheduler.yield();
                flush();
            } while (tasks.size > 0);
        };
        this.screen = new Screen(container, idle, { sleep: this.#sleep });
    }

    /** Render a scenario's declaration into a container, translated by the catalogs. */
    static render<Of, Step, Observation, Scope>(
        container: HTMLElement,
        scenario: Scenario<Of, Step, Observation, Scope, JSX.Element>,
        properties: JsonObject,
        environment: BrowserEnvironment,
        wait: Wait,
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
        const frame = mounted.use(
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
            frame,
            globals?.action ?? "control",
            new PointerDriver(globals?.pointer ?? "mouse"),
            tasks,
            environment.scheduler,
            environment.clock,
            wait,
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

        // export the spans a page on the real clock ended, which times them itself, to its host
        const clock = PageClock.parse(url.searchParams.get(CLOCK_PARAMETER) ?? "world");
        const buffer = new SpanBuffer();
        if (clock === "real") {
            Reflect.set(globalThis, SPANS, { take: () => buffer.take().body });
        }
        const telemetry = exporter.telemetry(
            system.clock,
            system.telemetry.context,
            clock === "real" ? [buffer] : [],
        );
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
                event.source === window.parent ? PreviewRequest.read(event, origin) : undefined;
            if (request === undefined) {
                return;
            }
            // show another scenario, one at a time in the order asked, taking the last down once the next is drawn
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
                showing.then(() => current?.receive(request)).catch(reportError);
            }
        });

        // show the one its address gives, else the page's first
        const [entry] = Object.keys(library);
        const first = {
            name: url.searchParams.get("name") ?? present(entry, "a scenario of the page"),
            globals: schema.json().parse(JSON.parse(url.searchParams.get("globals") ?? "{}")),
            properties: schema
                .jsonObject()
                .parse(JSON.parse(url.searchParams.get("properties") ?? "{}")),
            matrix: MatrixAxes.nullable().parse(
                JSON.parse(url.searchParams.get("matrix") ?? "null"),
            ),
            // play the start on the page for a person's preview, unless a test's host plays it
            start: url.searchParams.get("start") === "host" ? ("host" as const) : ("page" as const),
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
    ): Promise<CheckResult[]> {
        // act the step
        const { step, checks } = present(steps[index], `step ${String(index)} of the scenario`);
        await this.act(step);

        // observe each check, comparing what it saw with what it expects
        const results = checks.flatMap((check) => {
            // skip a check that reads telemetry, which a page does not record
            const parsed = ObservedCheck.safeParse(check);
            if (!parsed.success) {
                return [];
            }

            // compare what the page shows with what the check expects
            const { is: _, ...observation } = parsed.data;
            const seen = this.screen.observe(Observation.parse(observation));

            return [{ seen, isPassed: JSON.stringify(seen) === JSON.stringify(parsed.data.is) }];
        });

        return results;
    }

    /** Take one step on the page as a person would. */
    async act(step: SetStep | Step | CallStep | SimulationStep): Promise<void> {
        // focus, point, click, scroll or press as a person
        if ("focus" in step) {
            (await this.screen.reach(step.focus)).focus();
        } else if ("click" in step) {
            this.#pointer.move(await this.screen.reach(step.click), step.position);
            this.#pointer.press(step.button);
            this.#pointer.release();
        } else if ("pointerMove" in step) {
            this.#pointer.move(await this.screen.reach(step.pointerMove), step.position);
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
                (await this.screen.reach(step.target)).focus();
                flush();
            }
            this.#keyboard.press(step.press);
        } else if ("fill" in step) {
            this.#keyboard.fill(await this.screen.reach(step.fill), step.value);
        }
        // refuse composing, which needs a browser's input method
        else if ("compose" in step) {
            throw new TypeError(
                "a page cannot compose text: composing needs a browser's input method",
            );
        }
        // run an action as a call, or take the input that runs it
        else if ("run" in step && this.#mode === "call") {
            await this.run(step);
        } else if ("run" in step) {
            for (const each of await this.steps(step)) {
                await this.act(each);
            }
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
            await this.#sleep(step.wait);
        } else {
            throw new TypeError(`a page takes no '${Object.keys(step).join(", ")}' step`);
        }
        flush();
    }

    /** Run a run step's action as a call, at its target. */
    async run(step: ActionStep): Promise<void> {
        const { action, element } = await this.#find(step);
        this.#frame.actions.start(action, element);
    }

    /** List the input steps that run an action: its key, its control or the palette. */
    async steps(step: ActionStep): Promise<Step[]> {
        // read the action
        const { action } = await this.#find(step);
        const at = step.target === undefined ? {} : { target: step.target };

        // press each stroke of its key at the target
        if (this.#mode === "key") {
            return this.#presses(action).map((press, index) =>
                index === 0 ? { ...press, ...at } : press,
            );
        }
        // click its control, within the target
        else if (this.#mode === "control") {
            const control = { css: `[data-action="${CSS.escape(action.name)}"]` };

            return [
                {
                    click:
                        step.target === undefined ? control : { ...control, within: step.target },
                },
            ];
        }
        // open the palette at the target, type the action's title, and run the first found
        else if (this.#mode === "palette") {
            const [opening, ...rest] = this.#presses(palette);
            const title = this.#frame.localization.render(action.title);

            return [
                ...(opening === undefined ? [] : [{ ...opening, ...at }]),
                ...rest,
                { fill: { css: "[data-slot=command-input]" }, value: title },
                { press: "Enter" },
            ];
        }
        // refuse a call, which takes no input
        else {
            throw new TypeError(`a call of action '${step.run}' takes no input steps`);
        }
    }

    /** Find the one action of a run step's name at its target. */
    async #find(
        step: ActionStep,
    ): Promise<{ readonly action: Action; readonly element: Element | null }> {
        // read the element it runs at
        const element =
            step.target === undefined
                ? this.screen.container.ownerDocument.activeElement
                : await this.screen.reach(step.target);

        // take the one action of the name the page runs there
        const found = this.#frame.actions.actions(element).filter(({ name }) => name === step.run);
        const [action, ...others] = found;
        if (action === undefined || others.length > 0) {
            throw new TypeError(
                `the page runs '${String(found.length)}' actions '${step.run}' there`,
            );
        }

        return { action, element };
    }

    /** List the key presses of an action's first keybinding, one per stroke. */
    #presses(action: Action): Extract<Step, { readonly press: string }>[] {
        // take the first keybinding the page binds the action to
        const { actions } = this.#frame;
        const shortcut = actions.shortcut(action);
        if (shortcut === undefined) {
            throw new TypeError(`the page binds no key to action '${action.name}'`);
        }

        return Shortcut.strokes(shortcut).map((stroke) => ({
            press: KeyboardDriver.text(actions.keyboard().press(stroke)),
        }));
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

/** What a page shows: a scenario by name, its globals, properties and matrix axes. */
type Address = Omit<Extract<PreviewRequest, { readonly destack: "show" }>, "destack">;

/** What a page shows now: how it takes its host's requests, and how to take it down. */
interface Presentation {
    /** Take a request of the host. */
    readonly receive: (request: PreviewRequest) => void;
    /** Take it down, leaving the element empty. */
    readonly dispose: () => void;
}

/** Show a point alone or laid out as a matrix, or a trajectory, telling the host what it may do. */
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
        return await showScenario(value, page, address.start);
    }
}

/** The page a scenario shows on, the types it stores, and what its package declares. */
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
            choose: (chosen) => PreviewEvent.send({ destack: "cell", values: chosen }, origin),
            open: (opened) => PreviewEvent.send({ destack: "open", values: opened }, origin),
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
    player: Address["start"],
): Promise<Presentation> {
    // stage it with its start's properties
    const start = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
    const stage = stageOf(scenario, start, page);

    // take the start's steps other than properties and opening calls, each once the page settles,
    //  unless the host takes them with real input
    const started = player === "page" ? Scenario.start(scenario) : [];
    for (const step of started) {
        if (!("set" in Object(step)) && !("call" in Object(step))) {
            await stage.screen.settle();
            await stage.act(StageStep.parse(step));
        }
    }
    const entries = scenario.when.map((each) => Reference.resolve(each, scenario.parameters));
    const steps = entries.map((each) => ({
        step: StageStep.parse(Operation.step(each)),
        checks: Operation.of(each).then ?? [],
    }));

    // tell the host its steps
    PreviewEvent.send(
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
                stage
                    .play(steps, index)
                    .then((results) => {
                        PreviewEvent.send({ destack: "step", index, results }, page.origin);
                    })
                    .catch(reportError);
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
    // render the declaration on the page's own time, and expose the stage
    const stage = Stage.render(
        page.element,
        scenario,
        properties,
        page.environment,
        async (result) => await result,
        {
            catalogs: page.catalogs,
            globals: page.globals,
            objects: page.objects,
            declared: page.declared,
        },
    );
    Reflect.set(globalThis, STAGE, stage);
    Reflect.set(globalThis, SCREEN, stage.screen);

    return stage;
}

/** Read a point's values: its component's defaults, its own properties, then those given. */
function valuesOf(scenario: Scenario, given: JsonObject): JsonObject {
    const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};

    return schema.jsonObject().parse({ ...defaults, ...Scenario.properties(scenario), ...given });
}

/** Tell the host a point is shown: its description, its inputs and their values. */
function tellPoint(scenario: Scenario, values: JsonObject, origin: string): void {
    PreviewEvent.send(
        {
            destack: "point",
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
