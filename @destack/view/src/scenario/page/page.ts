import type { ObjectType } from "@destack/object";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { Clock, Environment, type Scheduler } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    LineExporter,
    LOG_LEVEL_VARIABLE,
    ManualReader,
    SeverityNumber,
} from "@destack/environment/line";
import { LogBuffer, OtlpExport, SpanBuffer } from "@destack/telemetry/otlp";
import { TelemetryScope } from "@destack/telemetry";
import { Scenario, SetStep } from "@destack/scenario";
import { SimulationStep } from "@destack/environment/simulation/step";
import { Digest, type JsonObject, JsonValue, present, schema, Uuid } from "@destack/schema";
import { CallStep } from "@destack/object";
import { Component } from "../../declare/component.ts";
import { View } from "../../declare/view.ts";
import { Catalog } from "@destack/locale";
import { OriginPath, type PackageId } from "@destack/package";
import { BuildImage, BuildFileCache, BuildManifest, BuildReader } from "@destack/package/manifest";
import { CONTEXT_ELEMENT, ViewContext } from "../../declare/context.ts";
import type { JSX } from "@solidjs/web";
import { createSignal, flush, OBSERVE } from "solid-js";
import { type ActionStep, Globals, Step } from "../index.ts";
import { DeviceScreen } from "../device.ts";
import { ScopeProfiler } from "./profiler.ts";
import { viewInteraction } from "../interaction.ts";
import { palette } from "../../declare/action.ts";
import { KeyboardDriver } from "./keyboard.ts";
import { type Action } from "@destack/object";
import { Shortcut } from "@destack/locale";
import { Screen, TestGlobal } from "./screen.ts";
import { PointerDriver } from "./pointer.ts";
import { type Frame, frameTheme, frameVariables, renderScenario } from "./frame.ts";
import type { PageDeclarations } from "../../page/view.ts";
import { BARE_SCENARIO, ScenarioAddress } from "./address.ts";
import { Matrix } from "./matrix.ts";
import { MemoryPort, type MemoryPortHost } from "./port.ts";
import { MemorySpace } from "./memory.ts";
import type { MachineRequest, MachineResponse } from "./machine.ts";
import { ViewHost } from "../../page/context.ts";
import { LOG_PARAMETER } from "../../declare/context.ts";

/** The parameter of a page's address with how its time passes, paused when absent. */
export const TIME_PARAMETER = "time";

/** The most reads a page logs a change with, several times those one page starts on opening. */
const READ_LIMIT = 200;

/** The parameter that loads the scenario page without mounting an initial scenario. */
export const IDLE_PARAMETER = "idle";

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
    /** The globals of the page, merged with the globals of the scenario. */
    readonly globals: Globals;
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
    /** The world's tasks in flight, by the stack where each started. */
    readonly #tasks: ReadonlyMap<Promise<unknown>, string>;

    /** Create a synthetic screen of a rendered declaration. */
    private constructor(
        container: HTMLElement,
        globals: Globals,
        rendered: Rendered,
        mounted: DisposableStack,
        frame: Frame,
        mode: ActionMode,
        pointer: PointerDriver,
        tasks: ReadonlyMap<Promise<unknown>, string>,
        scheduler: Scheduler,
        clock: Clock,
        wait: Wait,
    ) {
        // store the globals, the declaration, its unmounting and frame, the pointer and the keyboard
        this.globals = globals;
        this.#rendered = rendered;
        this.#mounted = mounted;
        this.#frame = frame;
        this.#mode = mode;
        this.#pointer = pointer;
        this.#keyboard = pointer.keyboard;
        this.#sleep = async (milliseconds) => wait(clock.sleep(milliseconds));

        // settle the screen once the world has no task in flight, including those the finished ones started
        const idle = async () => {
            // run the pending reactive work and the tasks it starts, until a turn of the event loop starts none
            do {
                flush();
                await wait(Promise.allSettled(tasks.keys()));
                await scheduler.yield();
                flush();
            } while (tasks.size > 0);
        };
        this.screen = new Screen(container, idle, { sleep: this.#sleep }, frame.isCut);
        this.#tasks = tasks;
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
            readonly fixtures?: ReadonlyMap<PackageId, readonly ObjectType[]>;
            readonly dependencies?: () => Promise<readonly BuildReader[]>;
            readonly declared: PageDeclarations;
            readonly space?: MemoryPort;
        },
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

        // read a view's location once at its start, so it reads only the properties given
        const isView = scenario.of instanceof View;
        const read = isView ? Object.keys(properties) : declared;
        const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};
        const [values, setValues] = createSignal<Record<string, unknown>>({
            ...defaults,
            ...properties,
        });
        const reactive = Object.defineProperties(
            {},
            Object.fromEntries(
                read.map((key) => [key, { enumerable: true, get: () => values()[key] }]),
            ),
        );

        // count the world's tasks in flight, each with the stack that started it, for a driver to wait out
        const tasks = new Map<Promise<unknown>, string>();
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
                    tasks.set(running, present(new Error("task").stack, "the stack of a task"));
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
        const globals: Globals = { ...page.globals, ...own };

        // style the page's root in the theme, as a view's document does
        const root = container.ownerDocument.documentElement;
        const variables = frameVariables(globals, frameTheme(globals, page.declared.theme));
        for (const [name, value] of Object.entries(variables)) {
            root.style.setProperty(name, value);
        }

        // render the scenario
        const frame = mounted.use(
            renderScenario(
                element,
                {
                    scenario,
                    properties: reactive,
                    ...(page.catalogs === undefined ? {} : { catalogs: page.catalogs }),
                    ...(page.objects === undefined ? {} : { objects: page.objects }),
                    ...(page.fixtures === undefined ? {} : { fixtures: page.fixtures }),
                    ...(page.dependencies === undefined ? {} : { dependencies: page.dependencies }),
                    globals,
                    declared: page.declared,
                    ...(page.space === undefined ? {} : { space: page.space }),
                },
                counted,
            ),
        );
        const rendered = {
            declared,
            set: (changed: JsonObject) => {
                // refuse to move an open view, which reads its location once
                const moved = Object.keys(changed).filter(
                    (key) => !JsonValue.equals(changed[key], values()[key]),
                );
                if (isView && moved.length > 0) {
                    const keys = moved.join("', '");
                    throw new TypeError(
                        `view '${scenario.name}' cannot set '${keys}' once open: start the scenario from a point that sets it`,
                    );
                }
                setValues((current) => ({ ...current, ...changed }));
            },
        };

        return new SyntheticScreen(
            container,
            globals,
            rendered,
            mounted,
            frame,
            globals.action ?? "control",
            new PointerDriver(
                DeviceScreen.of(globals).pointer,
                new KeyboardDriver(container.ownerDocument),
            ),
            tasks,
            environment.scheduler,
            environment.clock,
            wait,
        );
    }

    /** List where each of the world's unsettled tasks started. */
    pending(): readonly string[] {
        return [...this.#tasks.values()];
    }

    /** Read the memory space of the view. */
    memory(): MemorySpace {
        return this.#frame.memory();
    }

    /** Answer a browser driver's request at the device's machine. */
    async fetch(request: MachineRequest): Promise<MachineResponse> {
        return await this.#frame.memory().machine.exchange(request);
    }

    /** Take one step on the page as a person would. */
    async act(step: SetStep | Step | CallStep | SimulationStep): Promise<void> {
        // focus, point, click, scroll or press as a person
        if ("focus" in step) {
            (await this.screen.find(step.focus)).focus();
        } else if ("click" in step) {
            this.#pointer.move(await this.screen.find(step.click), step.position);
            for (let count = 1; count <= (step.clickCount ?? 1); count += 1) {
                this.#pointer.press(step.button);
                this.#pointer.release(count);
            }
        } else if ("pointerMove" in step) {
            this.#pointer.move(await this.screen.find(step.pointerMove), step.position);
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
                (await this.screen.find(step.target)).focus();
                flush();
            }
            this.#keyboard.press(step.press);
        } else if ("keyDown" in step) {
            this.#keyboard.down(step.keyDown);
        } else if ("keyUp" in step) {
            this.#keyboard.up(step.keyUp);
        } else if ("fill" in step) {
            this.#keyboard.fill(await this.screen.find(step.fill), step.value);
        }
        // paste files into the target, focused first as a browser does
        else if ("paste" in step) {
            await this.screen.paste(step.paste, step.files);
        }
        // drag files over the target, then drop them
        else if ("dragOver" in step) {
            await this.screen.dragOver(step.dragOver, step.files);
        } else if ("drop" in step) {
            await this.screen.drop(step.drop, step.files);
        }
        // refuse composing without a browser's input method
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
        // make a call at a home
        else if ("call" in step) {
            await this.#frame.memory().call(step);
        }
        // take the device offline, or turn a space's machine off
        else if ("isolate" in step) {
            await this.#frame.memory().isolate(step.isolate);
        }
        // bring it back
        else if ("rejoin" in step) {
            await this.#frame.memory().rejoin(step.rejoin);
        }
        // cut the device from a space's home, or join them again
        else if ("partition" in step) {
            await this.#frame.memory().partition(step.partition);
        } else if ("heal" in step) {
            await this.#frame.memory().heal(step.heal);
        }
        // go back with the browser
        else if ("goBack" in step) {
            this.#frame.memory().goBack();
        }
        // end the device person's sign-in
        else if ("signOut" in step) {
            this.#frame.memory().signOut(step.signOut);
        }
        // let time pass, refusing other faults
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
            const title = this.#frame.localization().render(action.title);

            return [
                ...(opening === undefined ? [] : [{ ...opening, ...at }]),
                ...rest,
                { fill: { css: "[data-slot=command-input]" }, value: title },
                { press: "Enter" },
            ];
        }
        // refuse a call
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
                : await this.screen.find(step.target);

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

    /** Unmount the declaration, and end its screen. */
    dispose(): void {
        this.#mounted.dispose();
        this.screen[Symbol.dispose]();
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

/** A page showing a package's scenarios, one at a time, as its driver asks. */
export class ScenarioPage {
    /** The element it shows in. */
    readonly element: HTMLElement;
    /** The page's scenarios. */
    readonly library: Library;
    /** The views of the page's package. */
    readonly views: ViewLibrary;
    /** The catalogs cached by path, fetched on demand for the active locale. */
    readonly #catalogs = new Map<string, Promise<Catalog>>();
    /** The package owning the page's catalogs. */
    readonly #owner: PackageId;
    /** The page's context, listing its catalogs and build image. */
    readonly #context: ViewContext;
    /** The object types of the packages its views open, which its memory spaces store. */
    readonly objects: readonly ObjectType[];
    /** The object types of the fixture apps that the scenarios install, by package. */
    readonly fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** The builds of the page's image, which its memory spaces' homes read dependencies from. */
    readonly dependencies: () => Promise<readonly BuildReader[]>;
    /** The declarations of the page's package that its views run with. */
    readonly declared: PageDeclarations;
    /** The page's environment. */
    readonly environment: BrowserEnvironment;
    /** The port to the framing page, or null on a page that homes the space. */
    readonly space: MemoryPort | null;
    /** What it shows now, absent before the first scenario draws. */
    #current: Disposable | undefined;
    /** What the current scenario serves to the framed pages. */
    #hosted: MemoryPortHost | undefined;
    /** The showing in progress, which the next one waits for. */
    #showing: Promise<unknown>;

    /** Create a page of its scenarios. */
    private constructor(
        fields: Pick<
            ScenarioPage,
            | "element"
            | "library"
            | "views"
            | "objects"
            | "fixtures"
            | "dependencies"
            | "declared"
            | "environment"
            | "space"
        > & {
            readonly owner: PackageId;
            readonly context: ViewContext;
        },
    ) {
        // set where it shows and what it shows, showing nothing yet
        this.element = fields.element;
        this.library = fields.library;
        this.views = fields.views;
        this.#owner = fields.owner;
        this.#context = fields.context;
        this.objects = fields.objects;
        this.fixtures = fields.fixtures;
        this.dependencies = fields.dependencies;
        this.declared = fields.declared;
        this.environment = fields.environment;
        this.space = fields.space;
        this.#current = undefined;
        this.#hosted = undefined;
        this.#showing = Promise.resolve();
    }

    /** Host a page's scenarios: show the one its address gives, then each its driver asks for. */
    static async host(
        element: HTMLElement,
        library: Library,
        views: ViewLibrary,
        objects: readonly ObjectType[],
        fixtures: ReadonlyMap<PackageId, readonly ObjectType[]>,
        declared: PageDeclarations,
        owner: PackageId,
        system: BrowserEnvironment,
    ): Promise<void> {
        // log the homes' records to the page's console at the address's level
        const url = new URL(system.navigation.currentEntry.url);
        const level = url.searchParams.get(LOG_PARAMETER) ?? undefined;
        const exporter = new LineExporter(
            (line, severity, signal) =>
                LineExporter.console(line, signal === "traces" ? SeverityNumber.INFO : severity),
            LineExporter.options({ [LOG_LEVEL_VARIABLE]: level }),
        );

        // send the page's metrics, spans and records to its host, on paused time too
        const spans = new SpanBuffer();
        const logs = new LogBuffer();
        const reader = new ManualReader();
        TestGlobal.expose("telemetry", {
            take: async () => ({
                traces: OtlpExport.traces(spans.take().spans()).body,
                logs: OtlpExport.logs(logs.take().records()).body,
                metrics: OtlpExport.metrics((await reader.collect()).resourceMetrics).body,
            }),
        });
        const telemetry = exporter.telemetry(system.clock, system.telemetry.context, {
            spans: [spans],
            metrics: [reader],
            logs: [logs],
        });
        const environment = Environment.instrument(system, telemetry);

        // log the page's uncaught errors and unhandled rejections, silencing an abort
        const { captureException, log } = TelemetryScope.of(import.meta.destack.package, telemetry);
        const window = globalThis.window;
        const record = (event: Event, failure: unknown) => {
            if (Failure.isAbort(failure)) {
                event.preventDefault();
            } else {
                captureException(failure);
            }
        };
        window.addEventListener("error", (event) => record(event, event.error ?? event.message));
        window.addEventListener("unhandledrejection", (event) => record(event, event.reason));

        // log each move of the focus with the code that moved it, as focus events run inside the call
        window.addEventListener(
            "focusin",
            (event) => {
                const target = event.target instanceof Element ? event.target : null;
                log.info("destack.test.focus", {
                    "destack.focus.slot":
                        target?.closest("[data-slot]")?.getAttribute("data-slot") ?? "page",
                    "destack.focus.tag": target?.tagName.toLowerCase() ?? "",
                    "url.full": system.navigation.currentEntry.url,
                    "code.stacktrace": new Error("focus moved").stack ?? "",
                });
            },
            { capture: true },
        );

        // keep the latest reads that landed, with the time each did
        const landed: { readonly at: number; readonly read: string }[] = [];
        OBSERVE?.records.subscribe("flight", ({ at, durationMs, outcome, ownerPath, nodeName }) => {
            if (outcome === "landed") {
                const read = [...ScopeProfiler.place(ownerPath), nodeName].join(" › ");
                landed.push({ at: at + durationMs, read });
                landed.splice(0, landed.length - READ_LIMIT);
            }
        });

        // log each change the page showed late, with the reads that landed since, the last first
        OBSERVE?.records.subscribe("hold", ({ at, holdMs, heldWrites, blockers }) => {
            const reads = landed.filter((flight) => flight.at >= at && flight.at <= at + holdMs);
            log.info("destack.test.hold", {
                "destack.hold.duration": Math.round(holdMs),
                "destack.hold.changes": heldWrites.map(({ name }) => name),
                "destack.hold.blockers": blockers,
                "destack.hold.reads": reads
                    .toReversed()
                    .map((flight) => `${flight.read} after ${Math.round(flight.at - at)} ms`),
            });
        });

        // read the page's context, fetching catalogs lazily for the locale each scenario uses
        const context = readContext();

        // open its image's builds once a memory space's home first reads them
        let image: Promise<readonly BuildReader[]> | undefined;
        const dependencies = async () => await (image ??= openImage(context, environment));

        // keep a look-only page, such as a matrix's cell, out of the focus and the pointer
        const isInert = url.searchParams.has("inert");
        element.inert = isInert;

        // release the focus a modal dialog takes
        if (isInert) {
            element.ownerDocument.addEventListener("focusin", release, { capture: true });
        }

        // join the space of the framing page on a framed page
        const framing = ViewHost.read(url);
        const space =
            framing?.kind === "frame"
                ? await MemoryPort.join(globalThis.window, framing.origin)
                : null;
        const page = new ScenarioPage({
            element,
            library,
            views,
            owner,
            context,
            objects,
            fixtures,
            dependencies,
            declared,
            environment,
            space,
        });

        // serve the space to framed pages on a page that homes the space
        if (space === null) {
            MemoryPort.host(globalThis.window, () => present(page.#hosted, "the current scenario"));
        }

        // expose the page to the driver
        TestGlobal.expose("page", page);

        // open the address's scenario unless the top-level page loaded idle for listing plans
        if (space !== null || !url.searchParams.has(IDLE_PARAMETER)) {
            await page.#open(url, space).catch((error: unknown) => {
                space?.fail(error);
                throw error;
            });
        }
    }

    /** Open the scenario its address shows. */
    async #open(url: URL, space: MemoryPort | null): Promise<void> {
        // read the address's scenario
        const name = ScenarioAddress.scenario(
            url,
            Object.keys(this.library),
            Object.keys(this.views),
        );
        const address = ScenarioAddress.read(url, name);

        // play the start on the page for a person, unless a test's driver or the framing page plays it
        await this.show(
            space === null ? address : { ...address, globals: space.globals, start: "driver" },
        );
    }

    /** Show a scenario in place of the last, one at a time, taking the last down once it draws. */
    async show(address: ScenarioAddress): Promise<void> {
        // draw after the showing in progress, then take the last one down
        const showing = this.#showing.then(async () => {
            // address the page as the next, then draw it and replace the last
            this.#address(address);
            const next = await this.#draw(address);
            this.#current?.[Symbol.dispose]();
            this.#current = next;
        });

        // let the next showing follow this one's failure
        this.#showing = showing.catch(() => undefined);

        await showing;
    }

    /** Take down the shown scenario, once a showing in progress ends. */
    async clear(): Promise<void> {
        await this.#showing;
        this.#current?.[Symbol.dispose]();
        this.#current = undefined;
    }

    /** Load and describe all scenarios in this page's library for the driver. */
    async scenarios() {
        // load each scenario module in parallel and return its serializable plan
        const names = Object.keys(this.library);
        const loaded = await Promise.all(names.map((name) => this.#load(name)));

        return loaded.flatMap((value) => {
            if (!isShowable(value)) {
                return [];
            }

            return [
                {
                    name: value.name,
                    globals: value.globals ?? {},
                    start: Scenario.start(value),
                    when: value.when ?? [],
                    then: value.then ?? [],
                    parameters: value.parameters ?? {},
                },
            ];
        });
    }

    /** Load a scenario by name. */
    async #load(name: string): Promise<unknown> {
        // load a scenario of the page
        const entry = this.library[name];
        if (entry !== undefined) {
            return await entry.load();
        }

        // else draw the view bare
        const [view, member] = name.split(".");
        const loader = view === undefined ? undefined : this.views[view];
        if (member !== BARE_SCENARIO || loader === undefined) {
            throw new TypeError(`the page has no scenario '${name}'`);
        }

        return Scenario.bare(await loader.load(), name, viewInteraction);
    }

    /** Replace the page's address with a scenario's, keeping its other parameters. */
    #address(address: ScenarioAddress): void {
        // write it into the page's URL, replacing the page's entry
        const { navigation } = this.environment;
        const url = ScenarioAddress.url(address, new URL(navigation.currentEntry.url));
        navigation.navigate(url.href, { history: "replace" });
    }

    /** Draw a point alone or as a matrix, or a trajectory, in an element of its own. */
    async #draw(address: ScenarioAddress): Promise<Disposable> {
        // load the scenario by its name, refusing anything else
        const { name } = address;
        const value = await this.#load(name);
        if (!isShowable(value)) {
            throw new TypeError(`'${name}' is invalid: not a scenario`);
        }

        // show it in its own element, removed with it
        const element = this.element.ownerDocument.createElement("div");
        this.element.append(element);
        const globals = Globals.parse(address.globals);

        // start its time at its world's start
        const own = value.globals === undefined ? {} : Globals.parse(value.globals);
        const start = own.start ?? globals.start;
        const environment = this.#isolate(
            address.start === "page" && start !== undefined ? Date.parse(start) : undefined,
        );

        // load only the catalogs needed for this scenario's locale, or all for a locale matrix
        const isPoint = Scenario.isPoint(value);
        const hasLocaleMatrix =
            isPoint && address.matrix !== null && Object.hasOwn(address.matrix, "locale");
        const catalogs = await this.#catalogsFor(globals.locale ?? own.locale, hasLocaleMatrix);

        // lay a point out along its axes, else show it alone, else play a trajectory
        if (isPoint && address.matrix !== null) {
            return this.#matrix(value, address, element, globals, catalogs, environment);
        } else if (isPoint) {
            return this.#point(value, address.properties, element, globals, catalogs, environment);
        } else {
            return await this.#trajectory(
                value,
                address.start,
                element,
                globals,
                catalogs,
                environment,
            );
        }
    }

    /** Fetch and cache only the catalogs matching the active locale, or all when requested. */
    async #catalogsFor(locale: string | undefined, isAll: boolean): Promise<Catalog[]> {
        // select matching catalog paths
        const language = (locale ?? MemorySpace.locale).split("-")[0]?.toLowerCase() ?? "";
        const paths = this.#context.catalogs
            .filter((each) => isAll || each.locale.split("-")[0]?.toLowerCase() === language)
            .flatMap((each) => each.paths);
        if (paths.length === 0) {
            return [];
        }

        // fetch each selected catalog once per page
        const root = `${new URL(this.environment.navigation.currentEntry.url).origin}${this.#context.base}`;

        return await Promise.all(
            paths.map((path) => {
                let loading = this.#catalogs.get(path);
                if (loading === undefined) {
                    loading = fetchCatalog(root, path, this.#owner, this.environment).catch(
                        (error: unknown) => {
                            this.#catalogs.delete(path);
                            throw error;
                        },
                    );
                    this.#catalogs.set(path, loading);
                }

                return loading;
            }),
        );
    }

    /** Lay a point out along its axes, laying the cells out again as its values or axes change. */
    #matrix(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        address: ScenarioAddress,
        element: HTMLElement,
        globals: Globals,
        catalogs: readonly Catalog[],
        environment: BrowserEnvironment,
    ): Disposable {
        // draw every cell of the axes with the point's values, a pressed cell shown alone
        const { objects, declared } = this;
        const values = valuesOf(scenario, address.properties);
        const matrix = new Matrix(
            element,
            address.name,
            { scenario, globals, catalogs, objects, declared },
            values,
            present(address.matrix, "the matrix's axes"),
            environment,
            (opened) => {
                this.show({ ...address, properties: opened, matrix: null }).catch(reportError);
            },
        );

        return {
            [Symbol.dispose]: () => {
                matrix.dispose();
                element.remove();
            },
        };
    }

    /** Show a point alone, the given properties over its own. */
    #point(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        given: JsonObject,
        element: HTMLElement,
        globals: Globals,
        catalogs: readonly Catalog[],
        environment: BrowserEnvironment,
    ): Disposable {
        // render the point with its properties and those given
        const properties = { ...Scenario.properties(scenario), ...given };
        const synthetic = this.#synthetic(
            scenario,
            properties,
            element,
            globals,
            catalogs,
            environment,
        );

        return {
            [Symbol.dispose]: () => {
                synthetic.dispose();
                element.remove();
            },
        };
    }

    /** Show a trajectory at its start, its driver taking its steps. */
    async #trajectory(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        player: ScenarioAddress["start"],
        element: HTMLElement,
        globals: Globals,
        catalogs: readonly Catalog[],
        environment: BrowserEnvironment,
    ): Promise<Disposable> {
        // render it with its start's properties
        const start = scenario.from === undefined ? {} : Scenario.properties(scenario.from);
        const synthetic = this.#synthetic(scenario, start, element, globals, catalogs, environment);

        // take the start's steps after its opening calls, unless the driver takes them
        const started = player === "page" ? Scenario.start(scenario) : [];
        const opened = started.findIndex(
            (step) => !("set" in Object(step)) && !("call" in Object(step)),
        );
        const later = opened === -1 ? [] : started.slice(opened);
        for (const step of later.filter((each) => !("set" in Object(each)))) {
            await synthetic.screen.settle();
            await synthetic.act(SyntheticStep.parse(step));
        }

        return {
            [Symbol.dispose]: () => {
                synthetic.dispose();
                element.remove();
            },
        };
    }

    /** Read the page's environment with its own randomness, its clock at a start if given. */
    #isolate(start: number | undefined): BrowserEnvironment {
        const { random, clock } = this.environment;

        return {
            ...this.environment,
            random: { ...random, sequence: Uuid.sequence() },
            clock: start === undefined ? clock : Clock.at(clock, start),
        };
    }

    /** Render a scenario's declaration in an element, exposing its screen to a test's driver. */
    #synthetic(
        scenario: Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
        properties: JsonObject,
        element: HTMLElement,
        globals: Globals,
        catalogs: readonly Catalog[],
        environment: BrowserEnvironment,
    ): SyntheticScreen {
        // render the declaration on the page's own time, and expose its screen
        const synthetic = SyntheticScreen.render(
            element,
            scenario,
            properties,
            environment,
            async (result) => await result,
            {
                catalogs,
                globals,
                objects: this.objects,
                fixtures: this.fixtures,
                dependencies: this.dependencies,
                declared: this.declared,
                ...(this.space === null ? {} : { space: this.space }),
            },
        );
        TestGlobal.expose("synthetic", synthetic);

        // serve the globals and the space of the scenario to the framed pages
        this.#hosted = {
            globals: schema.jsonObject().parse(synthetic.globals),
            get channel() {
                return synthetic.memory().channel;
            },
            socket: (url, protocols) => synthetic.memory().machine.socket(url, protocols),
            find: async (type, text) => await synthetic.memory().find(type, text),
            fail: (message) => {
                globalThis.reportError(new Error(`a framed page failed: ${message}`));
            },
        };
        TestGlobal.expose("screen", synthetic.screen);

        return synthetic;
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

/** A page's package views by name, each with how to load it. */
type ViewLibrary = Readonly<
    Record<
        string,
        {
            /** Load the view. */
            readonly load: () => Promise<View>;
        }
    >
>;

/** Read a point's values: its component's defaults, its own properties, then those given. */
function valuesOf(scenario: Scenario, given: JsonObject): JsonObject {
    const defaults = Component.is(scenario.of) ? scenario.of.defaults : {};

    return schema.jsonObject().parse({ ...defaults, ...Scenario.properties(scenario), ...given });
}

/** Read the page's context, which lists its catalogs and its image. */
function readContext(): ViewContext {
    // read the context the server wrote into the page
    const element = document.getElementById(CONTEXT_ELEMENT);
    if (element === null) {
        throw new TypeError(`the page has no '${CONTEXT_ELEMENT}' context`);
    }

    return ViewContext.parse(JSON.parse(element.textContent));
}

/** Fetch one catalog at its build path, refusing one that does not load. */
async function fetchCatalog(
    root: string,
    path: string,
    owner: PackageId,
    environment: BrowserEnvironment,
): Promise<Catalog> {
    const response = await environment.network.fetch(new Request(`${root}/${path}`));
    if (!response.ok) {
        throw new TypeError(
            `could not read the catalog at '${path}': status '${String(response.status)}'`,
        );
    }

    return Catalog.of(path, await response.json(), owner);
}

/** Open the package builds of a page's image by its context's digest. */
async function openImage(
    context: ViewContext,
    environment: BrowserEnvironment,
): Promise<BuildReader[]> {
    // read the image
    const base = new URL(`${OriginPath.build}/`, environment.navigation.currentEntry.url);
    const fetch = async (input: URL, initialize: RequestInit) =>
        await environment.network.fetch(new Request(input, initialize));
    const response = await fetch(new URL(context.build, base), {});
    if (!response.ok) {
        throw new TypeError(`could not read the page's image: status '${String(response.status)}'`);
    }
    const image = BuildImage.parse(await response.json());

    // open each build with shared lists, and take the package builds
    const fileCache = new BuildFileCache();
    const builds = await Promise.all(
        Object.keys(image.builds).map(
            async (digest) =>
                await BuildReader.origin(
                    base,
                    Digest.parse(digest),
                    fetch,
                    environment.crypto,
                    fileCache,
                ),
        ),
    );

    return builds.filter((build) => BuildManifest.isPackage(build.manifest));
}

/** A step a page takes: a property change, a person's input, or a wait. */
const SyntheticStep = schema.union([SetStep, Step, CallStep, SimulationStep]);

/** Let go of the focus that landed on an element of a look-only page. */
function release(event: FocusEvent): void {
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
}
