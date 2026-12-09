import type { ObjectType } from "@destack/object";
import { InstallationOrigin } from "@destack/account/address";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { type Clock, Environment, type Scheduler } from "@destack/environment";
import { LineExporter, LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { SpanBuffer } from "@destack/telemetry/otlp";
import { Operation, Reference, Scenario, SetStep } from "@destack/scenario";
import { SimulationStep } from "@destack/environment/simulation/step";
import { type JsonObject, present, schema, Uuid } from "@destack/schema";
import { ActionInput, type ActionInputDescription, CallStep } from "@destack/object";
import { Component } from "../../declare/component.ts";
import { Catalog } from "@destack/locale";
import type { PackageId } from "@destack/package";
import { CONTEXT_ELEMENT, HOST_PARAMETER, ViewContext } from "../../declare/context.ts";
import type { JSX } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { type ActionStep, Globals, Observation, Step } from "../index.ts";
import { palette } from "../../page/action.ts";
import { KeyboardDriver } from "./keyboard.ts";
import { type Action } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { Screen, TestParts } from "./screen.ts";
import { PointerDriver } from "./pointer.ts";
import { type Frame, renderScenario } from "./frame.ts";
import type { PageDeclarations } from "../../page/view.ts";
import { Matrix } from "./matrix.ts";
import {
    type CheckResult,
    ScenarioRequest,
    MatrixAxes,
    ScenarioEvent,
} from "../../page/message.ts";

/** The parameter of a page's address naming the lowest level its console logs, such as `debug`. */
export const LOG_PARAMETER = "log";

/** The parameter of a page's address with how its time passes, paused when absent. */
export const TIME_PARAMETER = "time";

/** How a page's time passes: paused for a world's clock to drive it, or as it does for a person. */
export const ScreenTime = schema.enum(["paused", "real"]);
/** How a page's time passes. */
export type ScreenTime = schema.Infer<typeof ScreenTime>;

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

/** A scenario rendered on a page, which steps act on with synthetic input and observations read. */
export class SyntheticScreen {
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

    /** Create a synthetic screen of a rendered declaration. */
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
    ): SyntheticScreen {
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
                waitUntil: async (settled, options) =>
                    environment.scheduler.waitUntil(settled, options),
                block: (settled, describe) => environment.scheduler.block(settled, describe),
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

        return new SyntheticScreen(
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

/** A page showing a package's scenarios, one at a time, as its host asks. */
export class ScenarioPage {
    /** The element it shows in. */
    readonly element: HTMLElement;
    /** The page's scenarios. */
    readonly library: Library;
    /** The catalogs translating them. */
    readonly catalogs: readonly Catalog[];
    /** The object types of the packages its views open, which its memory spaces store. */
    readonly objects: readonly ObjectType[];
    /** The declarations of the page's package that its views run with. */
    readonly declared: PageDeclarations;
    /** The page's environment. */
    readonly environment: BrowserEnvironment;
    /** The origin of the page's host. */
    readonly origin: string;

    /** Create a page of its scenarios. */
    private constructor(
        fields: Pick<
            ScenarioPage,
            "element" | "library" | "catalogs" | "objects" | "declared" | "environment" | "origin"
        >,
    ) {
        // set where it shows, what it shows, and who hosts it
        this.element = fields.element;
        this.library = fields.library;
        this.catalogs = fields.catalogs;
        this.objects = fields.objects;
        this.declared = fields.declared;
        this.environment = fields.environment;
        this.origin = fields.origin;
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

        // export the spans a page in real time ended, which times them itself, to its host
        const time = ScreenTime.parse(url.searchParams.get(TIME_PARAMETER) ?? "paused");
        const buffer = new SpanBuffer();
        if (time === "real") {
            TestParts.expose("spans", { take: () => buffer.take().body });
        }
        const telemetry = exporter.telemetry(
            system.clock,
            system.telemetry.context,
            time === "real" ? [buffer] : [],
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
        const page = new ScenarioPage({
            element,
            library,
            catalogs,
            objects,
            declared,
            environment,
            origin,
        });
        let current: Presentation | undefined;
        let showing = Promise.resolve();
        window.addEventListener("message", (event: MessageEvent<unknown>) => {
            // take only the parent's requests of this origin
            const request =
                event.source === window.parent ? ScenarioRequest.read(event, origin) : undefined;
            if (request === undefined) {
                return;
            }
            // show another scenario, one at a time in the order asked, taking the last down once the next is drawn
            if (request.destack === "show") {
                showing = showing
                    .then(async () => {
                        const next = await page.show(request);
                        current?.dispose();
                        current = next;
                    })
                    .catch(reportError);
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
            // play the start on the page for a person, unless a test's host plays it
            start: url.searchParams.get("start") === "host" ? ("host" as const) : ("page" as const),
        };
        showing = showing.then(async () => {
            current = await page.show(first);
        });
        await showing;
    }

    /** Show a point alone or as a matrix, or a trajectory, telling the host what it may do. */
    async show(address: Address): Promise<Presentation> {
        // load the scenario by its name, refusing anything else
        const { name } = address;
        const entry = present(this.library[name], `the scenario '${name}' of the page`);
        const value = await entry.load();
        if (!isShowable(value)) {
            throw new TypeError(`'${name}' is invalid: not a scenario`);
        }

        // show it in its own element, removed with it
        const element = this.element.ownerDocument.createElement("div");
        this.element.append(element);
        const globals = Globals.parse(address.globals);

        // lay a point out along its axes, else show it alone, else play a trajectory
        const isPoint = Scenario.isPoint(value);
        if (isPoint && address.matrix !== null) {
            return this.#matrix(value, address, element, globals);
        } else if (isPoint) {
            return this.#point(value, address.properties, element, globals);
        } else {
            return await this.#trajectory(value, address.start, element, globals);
        }
    }

    /** Lay a point out along its axes, laying the cells out again as its values or axes change. */
    #matrix(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        address: Address,
        element: HTMLElement,
        globals: Globals,
    ): Presentation {
        // draw every cell of the axes with the point's values, telling the host the cell picked
        const { catalogs, objects, declared, origin } = this;
        const environment = this.#isolated();
        const values = valuesOf(scenario, address.properties);
        const matrix = new Matrix(
            element,
            address.name,
            { scenario, globals, catalogs, objects, declared },
            values,
            present(address.matrix, "the matrix's axes"),
            environment,
            {
                choose: (chosen) => ScenarioEvent.send({ destack: "cell", values: chosen }, origin),
                open: (opened) => ScenarioEvent.send({ destack: "open", values: opened }, origin),
            },
        );
        this.#tell(scenario, values);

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
    #point(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        given: JsonObject,
        element: HTMLElement,
        globals: Globals,
    ): Presentation {
        // render the point with its properties and those given
        const properties = { ...Scenario.properties(scenario), ...given };
        const synthetic = this.#synthetic(scenario, properties, element, globals);
        this.#tell(scenario, valuesOf(scenario, given));

        return {
            receive: (request) => {
                if (request.destack === "set") {
                    synthetic.set(request.properties);
                }
            },
            dispose: () => {
                synthetic.dispose();
                element.remove();
            },
        };
    }

    /** Show a trajectory at its start, tell the host its steps, and act each one it asks for. */
    async #trajectory(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        player: Address["start"],
        element: HTMLElement,
        globals: Globals,
    ): Promise<Presentation> {
        // render it with its start's properties
        const start = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
        const synthetic = this.#synthetic(scenario, start, element, globals);

        // take the start's steps other than properties and opening calls, each once the page settles,
        //  unless the host takes them with real input
        const started = player === "page" ? Scenario.start(scenario) : [];
        for (const step of started) {
            if (!("set" in Object(step)) && !("call" in Object(step))) {
                await synthetic.screen.settle();
                await synthetic.act(SyntheticStep.parse(step));
            }
        }
        const entries = scenario.when.map((each) => Reference.resolve(each, scenario.parameters));
        const steps = entries.map((each) => ({
            step: SyntheticStep.parse(Operation.step(each)),
            checks: Operation.of(each).then ?? [],
        }));

        // tell the host its steps
        ScenarioEvent.send(
            {
                destack: "scenario",
                name: scenario.name,
                description: scenario.description,
                steps: steps.map(({ step }) => step),
            },
            this.origin,
        );

        return {
            receive: (request) => {
                // act the step asked for, then tell the host what its checks saw
                if (request.destack === "act") {
                    const { index } = request;
                    synthetic
                        .play(steps, index)
                        .then((results) => {
                            ScenarioEvent.send({ destack: "step", index, results }, this.origin);
                        })
                        .catch(reportError);
                }
            },
            dispose: () => {
                synthetic.dispose();
                element.remove();
            },
        };
    }

    /** Read the page's environment with randomness of the scenario's own, counting UUIDs afresh. */
    #isolated(): BrowserEnvironment {
        const { random } = this.environment;

        return { ...this.environment, random: { ...random, sequence: Uuid.sequence() } };
    }

    /** Render a scenario's declaration in an element, exposing its screen to a test's driver. */
    #synthetic(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        properties: JsonObject,
        element: HTMLElement,
        globals: Globals,
    ): SyntheticScreen {
        // render the declaration on the page's own time, and expose its screen
        const synthetic = SyntheticScreen.render(
            element,
            scenario,
            properties,
            this.#isolated(),
            async (result) => await result,
            {
                catalogs: this.catalogs,
                globals,
                objects: this.objects,
                declared: this.declared,
            },
        );
        TestParts.expose("synthetic", synthetic);
        TestParts.expose("screen", synthetic.screen);

        return synthetic;
    }

    /** Tell the host a point is shown: its description, its inputs and their values. */
    #tell(scenario: Scenario, values: JsonObject): void {
        ScenarioEvent.send(
            {
                destack: "point",
                name: scenario.name,
                description: scenario.description,
                inputs: inputsOf(scenario),
                values,
            },
            this.origin,
        );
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
type Address = Omit<Extract<ScenarioRequest, { readonly destack: "show" }>, "destack">;

/** What a page shows now: how it takes its host's requests, and how to take it down. */
interface Presentation {
    /** Take a request of the host. */
    readonly receive: (request: ScenarioRequest) => void;
    /** Take it down, leaving the element empty. */
    readonly dispose: () => void;
}

/** Read a point's values: its component's defaults, its own properties, then those given. */
function valuesOf(scenario: Scenario, given: JsonObject): JsonObject {
    const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};

    return schema.jsonObject().parse({ ...defaults, ...Scenario.properties(scenario), ...given });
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
const SyntheticStep = schema.union([SetStep, Step, CallStep, SimulationStep]);

/** Let go of the focus that landed on an element of a look-only page. */
function release(event: FocusEvent): void {
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
}
