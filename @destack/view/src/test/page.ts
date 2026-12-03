import type { Clock } from "@destack/environment";
import type {
    SimulatedTelemetry,
    Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import type { Scenario, SetStep } from "@destack/package/declare";
import { OriginPath } from "@destack/package";
import { JsonValue, schema } from "@destack/schema";
import { Driver, inject } from "@destack/test";
import { testHost } from "@destack/test/host";
import { SHOW_VARIABLE } from "@destack/test/plan";
import type { JSX } from "@solidjs/web";
import { type Browser, chromium, type Page, type Response } from "playwright";
import { REACH_INTERVAL, SCREEN } from "../example/screen.ts";
import { LOG_PARAMETER, STAGE } from "../example/stage.ts";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import {
    type Globals,
    type Locator,
    type Observation,
    type Step,
    viewInteraction,
} from "../scenario/index.ts";
import {
    type BrowserPointer,
    openPointer,
    type PointerButton,
    type ViewportPoint,
} from "./pointer.ts";

/** The viewport of a scenario's page. */
const VIEWPORT = { width: 1280, height: 800 };

/** The milliseconds a page may take to load. */
const LOAD_TIME = 60_000;

/** The milliseconds a wheel that scrolls nothing is waited for, in real time. */
const WHEEL_TIME = 500;

/** The values a run's setup provides to its tests. */
declare module "vitest" {
    /** The values a run provides to its tests. */
    export interface ProvidedContext {
        /** The Chromium and the examples server of a run. */
        chromium: {
            /** The endpoint of the run's Chromium. */
            readonly endpoint: string;
            /** The origin of the package's examples server. */
            readonly origin: string;
        };
    }
}

/** A driver that plays UI scenarios in Chromium. */
export class BrowserViewDriver implements Driver<Step, Observation> {
    /** The interaction the driver speaks. */
    static readonly interaction = viewInteraction;
    /** The settings of the worlds: none change a view's numbers. */
    static readonly configuration = {};
    /** Reach a scenario's start by replaying its `from`'s steps on the page, its world. */
    static readonly from = "replay";
    /** The observations saved when a step fails, by file name. */
    static readonly failure = {
        "markup.html": { markup: {} },
        "screenshot.png": { screenshot: {} },
    };

    /** The clock of the world. */
    readonly clock: Clock;
    /** The world the page plays in. */
    readonly #simulation: Simulation;
    /** The page the examples render in. */
    readonly #page: Page;
    /** The driver's connection to the run's Chromium. */
    readonly #browser: Browser;
    /** The mouse, finger or pen the scenario points with. */
    readonly #pointer: BrowserPointer;
    /** The errors the page threw or logged since it opened. */
    readonly #errors: string[];
    /** Where the pointer is. */
    #point: ViewportPoint = { x: 0, y: 0 };
    /** Whether a step other than a call or a set was taken, after which calls are refused. */
    #hasActed = false;

    /** Create a driver of a page playing a scenario. */
    private constructor(
        page: Page,
        browser: Browser,
        pointer: BrowserPointer,
        simulation: Simulation,
        errors: string[],
    ) {
        // set the page, its world, and the errors it throws or logs
        this.clock = simulation.clock;
        this.#simulation = simulation;
        this.#page = page;
        this.#browser = browser;
        this.#pointer = pointer;
        this.#errors = errors;
    }

    /** Open a page that plays the running scenario, its clock the world's. */
    static async start(
        scenario: Scenario<unknown, Step | SimulationStep, Observation, Globals, JSX.Element>,
        simulation: Simulation,
    ): Promise<BrowserViewDriver> {
        // open a page in the run's Chromium
        const { clock, process } = testHost();
        const opened = clock.now();
        const { endpoint, origin } = inject("chromium");
        const browser = await chromium.connect(endpoint);
        const kind = scenario.globals?.pointer ?? "mouse";
        const context = await browser.newContext({
            viewport: VIEWPORT,
            hasTouch: kind === "touch",
        });
        const page = await context.newPage();

        // collect the errors the page throws or logs from its start, printing its log at the run's level
        const errors: string[] = [];
        const level = process.variables[LOG_LEVEL_VARIABLE];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
        page.on("console", (message) => {
            // name where a logged error comes from, such as the address of a resource that failed
            if (message.type() === "error") {
                const { url } = message.location();
                errors.push(
                    url === undefined || url === ""
                        ? message.text()
                        : `${message.text()} at ${url}`,
                );
            } else if (level !== undefined) {
                process.stderr.writeSync(`${scenario.name}: ${message.text()}\n`);
            }
        });

        // point with the scenario's pointer, and profile the page's start when the run profiles
        const pointer = await openPointer(kind, context, page);
        const profiler = Driver.isProfiling() ? await context.newCDPSession(page) : undefined;
        await profiler?.send("Profiler.enable");
        await profiler?.send("Profiler.start");
        const network: JsonValue[] = [];
        await profiler?.send("Network.enable");
        profiler?.on("Network.requestWillBeSent", (event) =>
            network.push({ id: event.requestId, url: event.request.url, sent: event.timestamp }),
        );
        profiler?.on("Network.loadingFinished", (event) =>
            network.push({
                id: event.requestId,
                finished: event.timestamp,
                bytes: event.encodedDataLength,
            }),
        );

        // render the scenario it plays, which may be the start of the running test's
        const query = new URLSearchParams({
            name: scenario.name,
            ...(level === undefined ? {} : { [LOG_PARAMETER]: level }),
        });
        const now = simulation.clock.now();
        await page.clock.install({ time: now });

        // fail at the page's first error or failed script while it loads, naming it
        const { promise: failed, reject: refuse } = Promise.withResolvers<never>();
        const onError = (error: Error) => {
            refuse(
                new TypeError(`scenario page threw while loading: ${error.message}`, {
                    cause: error,
                }),
            );
        };
        const onResponse = (response: Response) => {
            if (response.request().resourceType() === "script" && response.status() >= 400) {
                const status = String(response.status());
                refuse(new TypeError(`scenario script '${response.url()}' answered ${status}`));
            }
        };
        page.on("pageerror", onError);
        page.on("response", onResponse);

        // wait for the stage, failing at once on an error while it loads
        const load = async () => {
            await page.goto(`${origin}${OriginPath.example}?${query.toString()}`);
            await page.waitForFunction((exposed) => exposed in globalThis, SCREEN);
        };
        try {
            await Promise.race([load(), failed]);
        } finally {
            page.off("pageerror", onError);
            page.off("response", onResponse);
        }

        // report how long the page took to open and to load its stage
        const loaded = clock.now();
        Driver.report(scenario, "page", opened);

        // stop the page's time until the scenario pauses
        await page.clock.pauseAt(now + LOAD_TIME);

        // refuse a page that loads again during the scenario
        const driver = new BrowserViewDriver(page, browser, pointer, simulation, errors);
        await driver.#settle();
        driver.#requireClean();
        Driver.report(scenario, "settle", loaded);

        // save the page's start profile
        if (profiler !== undefined) {
            const { profile } = await profiler.send("Profiler.stop");
            await Driver.save(scenario, "start.network.json", network);
            const path = await Driver.save(
                scenario,
                "start.cpuprofile",
                schema.json().parse(profile),
            );
            Driver.report(scenario, `profile ${path}`, loaded);
        }
        page.on("load", () => driver.#errors.push("it loaded again while the scenario played"));

        return driver;
    }

    /** Close the page and its connection to the run's Chromium, keeping a shown page open. */
    async [Symbol.asyncDispose](): Promise<void> {
        if (testHost().process.variables[SHOW_VARIABLE] !== "1") {
            await this.#browser.close();
        }
    }

    /** Take one step with real input. */
    async act(step: SetStep | Step | SimulationStep): Promise<void> {
        // take a call the view made as it opened as done
        if ("call" in step && !this.#hasActed) {
            return;
        }

        // send the step's input to the page
        const { keyboard } = this.#page;
        this.#hasActed ||= !("set" in step) && !("call" in step);
        if ("focus" in step) {
            await this.#call(SCREEN, "focus", step.focus, false);
        } else if ("click" in step) {
            await this.#pointerMove(step.click, step.position);
            await this.#pointerDown(step.button);
            await this.#pointerUp();
        } else if ("pointerMove" in step) {
            await this.#pointerMove(step.pointerMove, step.position);
        } else if ("pointerDown" in step) {
            await this.#pointerDown(step.pointerDown.button);
        } else if ("pointerUp" in step) {
            await this.#pointerUp();
        } else if ("wheel" in step) {
            await this.#wheel(step.wheel.deltaX ?? 0, step.wheel.deltaY ?? 0);
        }
        // press a key, focusing its target first, or type a field's value
        else if ("press" in step) {
            if (step.target !== undefined) {
                await this.#call(SCREEN, "focus", step.target, false);
            }
            await keyboard.press(
                step.press.endsWith(" ") ? `${step.press.slice(0, -1)}Space` : step.press,
            );
        } else if ("fill" in step) {
            await this.#call(SCREEN, "focus", step.fill, true);
            await (step.value === "" ? keyboard.press("Delete") : keyboard.insertText(step.value));
        }
        // refuse a call after other steps, as the view makes its calls as it opens
        else if ("call" in step) {
            throw new TypeError(
                `a page makes '${String(step.call)}' only as its view opens, before other steps`,
            );
        }
        // change the properties, or let the page's time pass
        else if ("set" in step) {
            await this.#call(STAGE, "set", step.set);
        } else if ("wait" in step) {
            await this.#page.clock.runFor(step.wait);
        } else {
            throw new TypeError(`a page takes no '${Object.keys(step).join(", ")}' step`);
        }

        // let the page settle and fail on its errors
        await this.#settle();
        this.#requireClean();
    }

    /** Refuse a page that threw or logged an error. */
    #requireClean(): void {
        if (this.#errors.length > 0) {
            throw new TypeError(`the page threw '${this.#errors.join("', '")}'`);
        }
    }

    /** Read one observation from the page. */
    async observe(observation: Observation): Promise<JsonValue> {
        // take a screenshot of the viewport, else read the page's stage
        if ("screenshot" in observation) {
            const png = await this.#page.screenshot({ animations: "disabled", caret: "initial" });

            return `data:image/png;base64,${png.toBase64()}`;
        }

        return await this.#call(SCREEN, "observe", observation);
    }

    /** Read the fingerprint of the world. */
    fingerprint(): number {
        return this.#simulation.fingerprint;
    }

    /** The telemetry of the world. */
    get telemetry(): SimulatedTelemetry {
        return this.#simulation.telemetry;
    }

    /** Turn the wheel where the pointer is and wait for the scroll it starts to end. */
    async #wheel(deltaX: number, deltaY: number): Promise<void> {
        // watch for the end of a scroll, which the browser applies after the wheel returns
        const scrolled = this.#page.evaluate(
            async () =>
                new Promise<void>((resolve) => {
                    const options = { capture: true, once: true };
                    document.addEventListener("scrollend", () => resolve(), options);
                }),
        );
        await this.#page.mouse.wheel(deltaX, deltaY);

        // go on once it ended, or once a wheel that scrolls nothing had its time
        await Promise.race([scrolled, this.#page.waitForTimeout(WHEEL_TIME)]);
    }

    /** Wait for the world's tasks on the page, then its transitions and animations, to end. */
    async #settle(): Promise<void> {
        await this.#call(SCREEN, "idle");
        await this.#page.evaluate(async () => {
            // wait for every animation that ends
            const ending = document
                .getAnimations()
                .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime));
            await Promise.allSettled(ending.map(async (each) => each.finished));
        });
    }

    /** Move the pointer onto an element in steps. */
    async #pointerMove(
        target: Locator,
        position: { readonly x: number; readonly y: number } | undefined,
    ): Promise<void> {
        // read the point on the element and move there
        const from = this.#point;
        this.#point = Point.parse(await this.#call(SCREEN, "point", target, position));
        await this.#pointer.move(from, this.#point);
    }

    /** Press a button of the pointer where it is. */
    async #pointerDown(button: PointerButton = "primary"): Promise<void> {
        await this.#pointer.down(this.#point, button);
    }

    /** Release the button the pointer pressed, where it is. */
    async #pointerUp(): Promise<void> {
        await this.#pointer.up(this.#point);
    }

    /** Call a verb of what the page exposes: its screen, or its stage. */
    async #call(
        exposed: typeof SCREEN | typeof STAGE,
        verb: string,
        ...values: unknown[]
    ): Promise<JsonValue> {
        // call the verb on what the page exposes
        const answer = this.#page.evaluate(
            async ([name, called, given]) => {
                // find the verb on the exposed noun
                const noun: unknown = Reflect.get(globalThis, name);
                const found: unknown =
                    typeof noun === "object" && noun !== null
                        ? Reflect.get(noun, called)
                        : undefined;
                if (typeof found !== "function") {
                    throw new TypeError(`the page exposes no '${name}' with a verb '${called}'`);
                }
                const answered: unknown = await Reflect.apply(found, noun, given);

                return answered ?? null;
            },
            [exposed, verb, values] as const,
        );

        // pass the paused page's time while the verb waits for its target, as it passes for a waiting person
        const { clock } = testHost();
        const settled = answer.then(
            () => true,
            () => true,
        );
        while (!(await Promise.race([settled, clock.sleep(REACH_INTERVAL).then(() => false)]))) {
            await this.#page.clock.runFor(REACH_INTERVAL);
        }
        const result: unknown = await answer;

        return schema.json().parse(result);
    }
}

/** A point in the page's viewport. */
const Point = schema.object({
    /** The horizontal position. */
    x: schema.number(),
    /** The vertical position. */
    y: schema.number(),
});
