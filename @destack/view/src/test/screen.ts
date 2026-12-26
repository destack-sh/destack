import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { OriginPath } from "@destack/package";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import type { TestContext } from "@destack/test";
import { Deadline } from "@destack/environment";
import { Failure } from "@destack/error";
import { testHost } from "@destack/test/host";
import { STEP_LIMIT } from "@destack/test/scenario";
import type { TelemetryScope } from "@destack/telemetry";
import type { Frame, Page, Response } from "playwright";
import {
    FRAME_INTERVAL,
    PageTelemetry,
    RESTYLE_STAMP,
    TEST_GLOBAL,
    type TestTarget,
} from "../scenario/page/screen.ts";
import type { ScreenTime } from "../scenario/page/page.ts";
import { LOCATED_OBSERVATIONS, Locator, Observation, type Step } from "../scenario/index.ts";
import type { PageDebugger } from "./debugger.ts";
import type { BrowserPointer, ViewportPoint } from "./pointer.ts";

/** The page's function receiving the causes of its uncaught errors. */
const CAUSES_BINDING = "__destackCauses";

/** The events of a Chromium trace, by the fields of the Trace Event Format read here. */
const Trace = schema.looseObject({
    traceEvents: schema.array(
        schema.looseObject({
            /** The event's name, such as `UpdateLayoutTree`. */
            name: schema.string(),
            /** The process it happened in. */
            pid: schema.number(),
            /** When it started, in microseconds. */
            ts: schema.number(),
            /** What it tells. */
            args: schema.looseObject({
                /** The elements a style pass styled. */
                elementCount: schema.number().exactOptional(),
                /** What a stamp or a script tells. */
                data: schema
                    .looseObject({ message: schema.string().exactOptional() })
                    .exactOptional(),
            }),
        }),
    ),
});

/** The start of a diagnostic Solid logs, its code in brackets, which Screen.faults reports. */
const SOLID_DIAGNOSTIC = /^\[[A-Z_]+\] /u;

/** The page's script handing the test each uncaught error's causes and each warning's stack. */
const CAUSES_SCRIPT = `
const report = (thrown) => {
    // repeat Failure.isAbort, which a script cannot import
    if (thrown instanceof DOMException && thrown.name === "AbortError") {
        return;
    }
    const stack = thrown instanceof Error ? (thrown.stack ?? "") : "";
    if (thrown instanceof Error && !stack.includes(thrown.message)) {
        void globalThis.${CAUSES_BINDING}("message: " + thrown.message);
    }
    if (thrown instanceof Error && "data" in thrown && thrown.data !== undefined) {
        void globalThis.${CAUSES_BINDING}("data: " + JSON.stringify(thrown.data));
    }
    const causes = [];
    let cause = thrown instanceof Error ? thrown.cause : undefined;
    while (cause !== undefined) {
        causes.push(cause instanceof Error ? (cause.stack ?? cause.message) : JSON.stringify(cause));
        cause = cause instanceof Error ? cause.cause : undefined;
    }
    if (causes.length > 0) {
        void globalThis.${CAUSES_BINDING}("caused by: " + causes.join("\\ncaused by: "));
    }
};
const Observer = globalThis.ResizeObserver;
let resized = [];
const clear = () => {
    resized = [];
    requestAnimationFrame(clear);
};
requestAnimationFrame(clear);
globalThis.ResizeObserver = class extends Observer {
    constructor(callback) {
        const created = (new Error().stack ?? "").split("\\n").slice(2, 5).join(" < ");
        super((entries, observer) => {
            const targets = entries.map((entry) => entry.target.dataset?.slot ?? entry.target.tagName);
            resized.push(targets.join(", ") + " from " + created);
            callback(entries, observer);
        });
    }
};
addEventListener("error", (event) => {
    if (event.error === null && event.message.startsWith("ResizeObserver loop")) {
        void globalThis.${CAUSES_BINDING}("resized in the frame: " + resized.join("\\n  "));
    }
    report(event.error);
});
addEventListener("unhandledrejection", (event) => report(event.reason));
const warn = console.warn;
console.warn = (...values) => {
    if (!${SOLID_DIAGNOSTIC}.test(String(values[0]))) {
        void globalThis.${CAUSES_BINDING}("warned at: " + (new Error().stack ?? ""));
    }
    warn.apply(console, values);
};
const error = console.error;
console.error = (...values) => {
    if (!${SOLID_DIAGNOSTIC}.test(String(values[0]))) {
        void globalThis.${CAUSES_BINDING}("logged at: " + (new Error().stack ?? ""));
    }
    error.apply(console, values);
};
`;

/** Chromium's notice of an autofocus attribute it leaves to the frame's own code. */
const AUTOFOCUS_NOTICE = /^Blocked autofocusing on a <\w+> element in a cross-origin subframe\.$/u;

/** Chromium's notice of what a content policy or a sandbox refuses. */
const POLICY_NOTICE =
    /violates the following Content Security Policy directive|^Blocked form submission to /u;

/** The milliseconds a wheel or key that scrolls nothing is waited for, in real time. */
const SCROLL_TIME = 500;

/** The keys that scroll a page by themselves, which a press waits to end. */
const SCROLL_KEYS: ReadonlySet<string> = new Set(["End", "Home", "PageDown", "PageUp"]);

/** A font face of a page as its document reads it. */
interface FontFaceState {
    /** The family, such as "IBM Plex Sans Variable". */
    readonly family: string;
    /** The weight or weight range, such as "100 700". */
    readonly weight: string;
    /** The style, such as "normal". */
    readonly style: string;
    /** Whether the face loaded, loads, failed, or was never asked for. */
    readonly status: FontFaceLoadStatus;
}

/** A page's screen in Chromium, which a person's input steps act on and observations read. */
export class BrowserScreen {
    /** The page. */
    readonly page: Page;
    /** How the page's time passes. */
    readonly time: ScreenTime;
    /** The mouse, finger or pen the steps point with. */
    readonly #pointer: BrowserPointer;
    /** Whether the pointer holds a button, which sends its moves to the element that took it. */
    #isPressed = false;
    /** The errors the page threw or logged since it opened. */
    readonly #errors: string[];
    /** The server's answer to the page's load. */
    readonly #load: Response;
    /** The world's telemetry, to time steps in. */
    readonly #telemetry: TelemetryScope;
    /** Cached titles of child frames by frame, avoiding repeat element handle lookups. */
    readonly #frameTitles = new WeakMap<Frame, string>();
    /** Child frames that have already exposed their screen, avoiding repeat readiness polls. */
    readonly #readyFrames = new WeakSet<Frame>();
    /** Frames whose font faces have already been verified error-free. */
    readonly #fontsChecked = new WeakSet<Frame>();

    /** Create the screen of a loaded page, its pointer and the errors it collects. */
    constructor(
        page: Page,
        time: ScreenTime,
        pointer: BrowserPointer,
        errors: string[],
        load: Response,
        telemetry: TelemetryScope,
    ) {
        // set the page, how its time passes, the pointer, the errors and the load's answer
        this.page = page;
        this.time = time;
        this.#pointer = pointer;
        this.#errors = errors;
        this.#load = load;
        this.#telemetry = telemetry;
    }

    /** Collect a page's errors and warnings, printing its other log at the run's level. */
    static async collect(page: Page, name: () => string): Promise<string[]> {
        // keep each thrown error
        const { process } = testHost();
        const errors: string[] = [];
        const level = process.variables[LOG_LEVEL_VARIABLE];
        page.on("pageerror", (error) => {
            // record the stack, or the name and message for an error from a frame without a stack
            const stack = error.stack ?? "";
            errors.push(stack === "" ? `${error.name}: ${error.message}` : stack);
        });

        // record the causes, the message and the data of each uncaught error
        await page.exposeFunction(CAUSES_BINDING, (causes: string) => void errors.push(causes));
        await page.addInitScript({ content: CAUSES_SCRIPT });

        // record each logged error and warning with its source, such as a failed resource
        page.on("console", (message) => {
            // record warnings and errors, leaving Solid's diagnostics to Screen.faults
            const { url } = message.location();
            const isRecorded = message.type() === "error" || message.type() === "warning";
            const isLeft =
                SOLID_DIAGNOSTIC.test(message.text()) ||
                AUTOFOCUS_NOTICE.test(message.text()) ||
                // leave what the page refuses a foreign text in a frame of its own
                (url === "about:srcdoc" && POLICY_NOTICE.test(message.text()));
            if (isRecorded && !isLeft) {
                errors.push(
                    url === undefined || url === ""
                        ? message.text()
                        : `${message.text()} at ${url}`,
                );
            }
            // print the rest at a log level
            else if (level !== undefined) {
                process.stderr.writeSync(`${name()} page: ${message.text()}\n`);
            }
        });

        return errors;
    }

    /** Print where a page's scripts are once its test fails, such as a loop a hung step is in. */
    static trace(
        page: Page,
        pageDebugger: PageDebugger,
        name: string,
        testContext: TestContext | undefined,
    ): void {
        // print where the page is once its test fails, unless the test closed it
        testContext?.onTestFailed(async () => {
            if (!page.isClosed()) {
                const stacks = await pageDebugger.stacks();
                testHost().process.stderr.writeSync(`${name}: page ran:\n${stacks}\n`);
            }
        });
    }

    /** Wait until a page or frame exposes its screen to the driver. */
    static async ready(frame: Page | Frame): Promise<void> {
        await frame.waitForFunction((global) => {
            const parts: unknown = Reflect.get(globalThis, global);

            return typeof parts === "object" && parts !== null && "screen" in parts;
        }, TEST_GLOBAL);
    }

    /** Wait for work, failing at once on the page's next error, such as a framed page's failure. */
    async #untilError(work: Promise<unknown>): Promise<void> {
        // stop waiting at the page's first error
        const { promise: thrown, resolve } = Promise.withResolvers<void>();
        const onError = () => resolve();
        this.page.on("pageerror", onError);
        try {
            // silence the work's later failure, as the page's error fails the step
            work.catch(() => undefined);
            await Promise.race([work, thrown]);
        } finally {
            this.page.off("pageerror", onError);
        }
        this.#requireErrorless();
    }

    /** Take one input step as a person would, then let the page settle and fail on its errors. */
    async act(step: Step): Promise<void> {
        // send the input, then let the page settle and fail on its errors
        const attributes = { "destack.test.step": Object.keys(step).join(", ") };
        await this.#telemetry.span("destack.test.screen.input", attributes, async () =>
            this.#input(step),
        );
        await this.settle();
        await this.requireClean();
    }

    /** Read a frame's font faces once its loads end. */
    static async #faces(frame: Frame): Promise<readonly FontFaceState[]> {
        return frame.evaluate(async () => {
            const { fonts } = document;
            await fonts.ready;

            return [...fonts].map(({ family, weight, style, status }) => ({
                family,
                weight,
                style,
                status,
            }));
        });
    }

    /** Refuse a page, or a framed page, that shows faults or threw, its faults first. */
    async requireClean(): Promise<void> {
        // read the faults of the page and of each framed page
        const frames = [this.page.mainFrame(), ...this.#framed()];
        const found = await Promise.all(
            frames.map(async (frame) => {
                // wait for each frame's current document to draw
                await this.#untilError(BrowserScreen.ready(frame));

                return await this.#call(frame, "screen", "faults", []);
            }),
        ).catch((error: unknown) => {
            // refuse the page's error first, as it tells why a frame cannot answer
            this.#requireErrorless();
            throw error;
        });

        // refuse the faults
        const faults = found.flatMap((each) => schema.array(schema.string()).parse(each));
        if (faults.length > 0) {
            throw new TypeError(`the page shows faults '${faults.join("', '")}'`);
        }

        // refuse an error of the page
        this.#requireErrorless();
    }

    /** Send one input step to the page as a person would. */
    async #input(step: Step): Promise<void> {
        // focus, point, click or scroll
        const { keyboard } = this.page;
        if ("focus" in step) {
            await this.#focus(step.focus, false);
        } else if ("click" in step) {
            const { button = "primary", clickCount = 1 } = step;
            await this.#pointerClick(step.click, step.position, button, clickCount);
        } else if ("pointerMove" in step) {
            await this.#pointerMove(step.pointerMove, step.position);
        } else if ("pointerDown" in step) {
            await this.#pointer.down(step.pointerDown.button ?? "primary");
            this.#isPressed = true;
        } else if ("pointerUp" in step) {
            await this.#pointer.up();
            this.#isPressed = false;
        } else if ("wheel" in step) {
            const { deltaX = 0, deltaY = 0 } = step.wheel;
            await this.#scroll(() => this.#pointer.scroll(deltaX, deltaY));
        }
        // compose drafts through the browser's input method, then write the last
        else if ("compose" in step) {
            const session = await this.page.context().newCDPSession(this.page);
            const caret = await this.page.evaluate(caretOffset);
            for (const [index, draft] of step.compose.entries()) {
                const end = draft.length;
                const replaced =
                    index === 0 && step.replace !== undefined
                        ? { replacementStart: caret - step.replace, replacementEnd: caret }
                        : {};
                await session.send("Input.imeSetComposition", {
                    text: draft,
                    selectionStart: end,
                    selectionEnd: end,
                    ...replaced,
                });
            }
            await session.send("Input.insertText", {
                text: present(step.compose.at(-1), "the last draft"),
            });
            await session.detach();
        }
        // press a key, focusing its target first, or type a field's value
        else if ("press" in step) {
            if (step.target !== undefined) {
                await this.#focus(step.target, false);
            }
            const key = step.press.endsWith(" ") ? `${step.press.slice(0, -1)}Space` : step.press;
            await (SCROLL_KEYS.has(key)
                ? this.#scroll(() => keyboard.press(key))
                : keyboard.press(key));
        }
        // hold or let go of a modifier, which the mouse's events carry
        // NOTE #Incomplete: a pen's and a finger's protocol events leave the held modifiers out
        else if ("keyDown" in step) {
            await keyboard.down(step.keyDown);
        } else if ("keyUp" in step) {
            await keyboard.up(step.keyUp);
        } else if ("fill" in step) {
            await this.#focus(step.fill, true);
            await (step.value === "" ? keyboard.press("Delete") : keyboard.insertText(step.value));
        }
        // paste files into the target through a synthetic paste event
        else if ("paste" in step) {
            const { frame, locator } = await this.#enter(step.paste);
            await this.#call(frame, "screen", "paste", [locator, step.files]);
        }
        // drag files over the target, then drop them, through synthetic drag events
        else if ("dragOver" in step) {
            const { frame, locator } = await this.#enter(step.dragOver);
            await this.#call(frame, "screen", "dragOver", [locator, step.files]);
        } else if ("drop" in step) {
            const { frame, locator } = await this.#enter(step.drop);
            await this.#call(frame, "screen", "drop", [locator, step.files]);
        }
        // refuse a run step, which the page's actions turn into input first
        else {
            throw new TypeError(`a screen takes no '${Object.keys(step).join(", ")}' step`);
        }
    }

    /** Read one observation: the served document, a screenshot, or what the screen reads. */
    async observe(observation: Observation): Promise<JsonValue> {
        // read the observation in its own span
        const attributes = { "destack.test.observation": Object.keys(observation).join(", ") };

        return await this.#telemetry.span("destack.test.screen.observe", attributes, async () =>
            this.#observe(observation),
        );
    }

    /** Read one observation from the page, its frames or the load. */
    async #observe(observation: Observation): Promise<JsonValue> {
        // read the markup the server sent for the load
        if ("document" in observation) {
            return await this.#load.text();
        }
        // take a screenshot of the viewport
        else if ("screenshot" in observation) {
            const png = await this.page.screenshot({ animations: "disabled", caret: "initial" });

            return `data:image/png;base64,${png.toBase64()}`;
        }

        // read the page's markup, then each framed page's after a comment with its frame's title
        else if ("markup" in observation) {
            const markup = schema.string();
            const parts = [markup.parse(await this.call("screen", "observe", observation))];
            for (const frame of this.#framed()) {
                const title = await this.#frameTitle(frame);
                const framed = await this.#call(frame, "screen", "observe", [observation]);
                parts.push(`<!-- frame '${title}' -->`, markup.parse(framed));
            }

            return parts.join("\n");
        }

        // read the other observations in the page of the locator
        const key = LOCATED_OBSERVATIONS.find((each) => each in observation);
        if (key === undefined) {
            return schema.json().parse(await this.call("screen", "observe", observation));
        }
        const { frame, locator } = await this.#enter(Locator.parse(Reflect.get(observation, key)));

        // trace the page restyling for one more element
        if ("restyles" in observation) {
            return await this.#restyles(frame, locator);
        }
        const entered = Observation.parse({ ...observation, [key]: locator });

        return schema.json().parse(await this.#call(frame, "screen", "observe", [entered]));
    }

    /** Count the elements the browser restyles for one put into the element a locator matches. */
    async #restyles(frame: Frame, locator: Locator): Promise<number> {
        // trace the page as the element comes, which Chromium does for one page at a time
        const browser = present(this.page.context().browser(), "the page's browser");
        await browser.startTracing(this.page, { categories: ["devtools.timeline"] });
        let trace: Uint8Array;
        try {
            await this.#call(frame, "screen", "restyle", [locator]);
        } finally {
            trace = await browser.stopTracing();
        }

        // find the two stamps of the page
        const { traceEvents } = Trace.parse(JSON.parse(new TextDecoder().decode(trace)));
        const stamps = traceEvents.filter(({ args }) => args.data?.message === RESTYLE_STAMP);
        const [start, end] = [
            present(stamps[0], "the first stamp"),
            present(stamps[1], "the second stamp"),
        ];

        // find the style passes between them, at least the one of the element itself
        const passes = traceEvents.filter(
            ({ name, pid, ts }) =>
                name === "UpdateLayoutTree" && pid === start.pid && ts >= start.ts && ts <= end.ts,
        );
        if (passes.length === 0) {
            throw new TypeError("the trace has no style pass for the element");
        }

        // add up the elements they styled
        const counts = passes.map(({ args }) => present(args.elementCount, "a pass's elements"));

        return counts.reduce((sum, count) => sum + count, 0);
    }

    /** Settle a frame's screen, finishing finite animations in the same call when asked. */
    async #settle(frame: Frame, animations?: "finish"): Promise<void> {
        // run screen.settle and finish finite animations in one page evaluation when asked
        const settled = frame.evaluate(
            async ([global, shouldFinish]) => {
                // settle the exposed screen, then finish finite animations when requested
                const targets: unknown = Reflect.get(globalThis, global);
                const screen: unknown = Reflect.get(Object(targets), "screen");
                const settle: unknown = Reflect.get(Object(screen), "settle");
                if (typeof settle !== "function") {
                    throw new TypeError("the page does not expose a screen");
                }
                await Reflect.apply(settle, screen, []);
                if (shouldFinish) {
                    const ending = document
                        .getAnimations()
                        .filter((each) =>
                            Number.isFinite(each.effect?.getComputedTiming().endTime),
                        );
                    for (const animation of ending) {
                        animation.finish();
                    }
                    await Promise.allSettled(ending.map(async (each) => each.finished));
                }
            },
            [TEST_GLOBAL, animations === "finish"] as const,
        );

        // pass a paused page's time meanwhile, as its work may wait for a frame
        await this.#pass(settled);
        await settled;
    }

    /** Wait for the page's work, then its transitions and animations, to end. */
    async settle(): Promise<void> {
        // advance one frame on a paused clock so deferred frame callbacks run before settling
        const isPaused = this.time === "paused";
        if (isPaused) {
            await this.page.clock.runFor(FRAME_INTERVAL);
        }

        // wait out the page's loads, finishing paused animations in the same call without child frames
        const { span } = this.#telemetry;
        const page = { "destack.test.frame": "" };
        const hasFrames = this.#framed().length > 0;
        await span("destack.test.screen.settle", page, async () =>
            this.#untilError(
                this.#settle(
                    this.page.mainFrame(),
                    isPaused && !hasFrames ? "finish" : undefined,
                ).catch(async (error: unknown) => {
                    await this.requireClean();
                    throw error;
                }),
            ),
        );

        // settle every framed scenario page in parallel, by its frame's title
        const framed = this.#framed();
        if (framed.length > 0) {
            await Promise.all(
                framed.map(async (frame) => {
                    const title = await this.#frameTitle(frame);
                    await span(
                        "destack.test.screen.settle",
                        { "destack.test.frame": title },
                        async () => {
                            if (!this.#readyFrames.has(frame)) {
                                await this.#untilError(BrowserScreen.ready(frame));
                                this.#readyFrames.add(frame);
                            }
                            await this.#settle(frame, isPaused ? "finish" : undefined);
                        },
                    );
                }),
            );

            // settle the page again for messages from the framed pages, finishing paused animations
            await span("destack.test.screen.settle", page, async () =>
                this.#settle(this.page.mainFrame(), isPaused ? "finish" : undefined),
            );
        }

        // read each newly settled frame's font faces once loaded, and record them on the span
        const unchecked = [this.page.mainFrame(), ...framed].filter(
            (frame) => !this.#fontsChecked.has(frame),
        );
        if (unchecked.length > 0) {
            await span("destack.test.screen.fonts", {}, async (fonts) => {
                // read the faces of each unchecked frame
                const faces = (
                    await Promise.all(unchecked.map((frame) => BrowserScreen.#faces(frame)))
                ).flat();
                fonts.setAttribute(
                    "destack.test.fonts",
                    faces.map(
                        (face) => `${face.family} ${face.weight} ${face.style} ${face.status}`,
                    ),
                );

                // refuse a face that did not load
                const failed = faces.find((face) => face.status === "error");
                if (failed !== undefined) {
                    throw new TypeError(`font '${failed.family}' is invalid: not loaded`);
                }
                for (const frame of unchecked) {
                    this.#fontsChecked.add(frame);
                }
            });
        }

        // wait for finite animations on real time, or if child frames closed before the second settle
        if (!isPaused || (hasFrames && framed.length === 0)) {
            await span("destack.test.screen.animations", {}, async () => {
                const ended = this.page.evaluate(async (finishImmediately) => {
                    const ending = document
                        .getAnimations()
                        .filter((each) =>
                            Number.isFinite(each.effect?.getComputedTiming().endTime),
                        );
                    if (finishImmediately) {
                        for (const animation of ending) {
                            animation.finish();
                        }
                    }
                    await Promise.allSettled(ending.map(async (each) => each.finished));
                }, isPaused);
                if (!isPaused) {
                    await this.#pass(ended);
                } else {
                    await ended;
                }
            });
        }
    }

    /** Refuse a page that threw or logged an error. */
    #requireErrorless(): void {
        if (this.#errors.length > 0) {
            throw new TypeError(`the page threw '${this.#errors.join("', '")}'`);
        }
    }

    /** Record an error of the page, such as a load it should not make. */
    fail(error: string): void {
        this.#errors.push(error);
    }

    /** Take the telemetry of the page and its frames. */
    async take(): Promise<readonly (readonly [string, PageTelemetry])[]> {
        // take the page's own, then each frame's
        const page = PageTelemetry.parse(await this.call("telemetry", "take"));
        const framed = await Promise.all(
            this.#framed().map(async (frame) => {
                // wait for the frame to start
                await this.#untilError(BrowserScreen.ready(frame));
                const taken = await this.#call(frame, "telemetry", "take", []);

                return [frame.url(), PageTelemetry.parse(taken)] as const;
            }),
        );

        return [["page", page], ...framed];
    }

    /** List what the page and each framed page wait on, or why one does not answer. */
    async pending(): Promise<JsonObject[]> {
        // ask the page and its frames in parallel
        const asked = [this.page.mainFrame(), ...this.#framed()].map(async (frame) => {
            const answer = await this.#call(frame, "synthetic", "pending", [])
                .then((value) => schema.json().parse(value))
                .catch((error: unknown) => Failure.of(error).message);

            return { url: frame.url(), pending: answer };
        });

        return await Promise.all(asked);
    }

    /** Call a verb of an object the page exposes, such as its screen. */
    async call(target: TestTarget, verb: string, ...values: unknown[]): Promise<unknown> {
        return await this.#call(this.page.mainFrame(), target, verb, values);
    }

    /** Read a child frame's title, caching non-empty titles across steps. */
    async #frameTitle(frame: Frame): Promise<string> {
        // return the cached title when already read
        const cached = this.#frameTitles.get(frame);
        if (cached !== undefined) {
            return cached;
        }

        // read and cache non-empty frame titles to avoid repeat element lookups
        const title = (await (await frame.frameElement()).getAttribute("title")) ?? "";
        if (title !== "") {
            this.#frameTitles.set(frame, title);
        }

        return title;
    }

    /** List the page's framed scenario pages, leaving out frames without an address. */
    #framed(): Frame[] {
        return this.page
            .frames()
            .slice(1)
            .filter((frame) => URL.parse(frame.url())?.pathname === OriginPath.scenario);
    }

    /** Call a verb of an object a frame of the page exposes. */
    async #call(
        frame: Frame,
        target: TestTarget,
        verb: string,
        values: unknown[],
    ): Promise<unknown> {
        // call the verb on the exposed object of the frame at its address
        const at = frame.url();
        const answer = frame.evaluate(
            async ([global, name, called, given, address]) => {
                // find the verb on the exposed object
                const targets: unknown = Reflect.get(globalThis, global);
                const noun: unknown =
                    typeof targets === "object" && targets !== null
                        ? Reflect.get(targets, name)
                        : undefined;
                const found: unknown =
                    typeof noun === "object" && noun !== null
                        ? Reflect.get(noun, called)
                        : undefined;
                if (typeof found !== "function") {
                    throw new TypeError(
                        `the page at '${address}' exposes no '${name}' with a verb '${called}'`,
                    );
                }
                const answered: unknown = await Reflect.apply(found, noun, given);

                return answered ?? null;
            },
            [TEST_GLOBAL, target, verb, values, at] as const,
        );

        // pass a paused page's time while the verb waits, failing after a step's limit
        const answered = this.#pass(answer).then(async () => await answer);

        return await Deadline.after(STEP_LIMIT, testHost().clock).race(
            answered,
            `the page does not answer '${target}.${verb}' within ${String(STEP_LIMIT)} ms`,
        );
    }

    /** Pass a paused page's time until a wait on the page ends, as it passes for a person. */
    async #pass(waiting: Promise<unknown>): Promise<void> {
        // pass time in steps until the wait ends, either way
        if (this.time === "paused") {
            const { clock } = testHost();
            const ended = waiting.then(
                () => true,
                () => true,
            );
            while (!(await Promise.race([ended, clock.sleep(FRAME_INTERVAL).then(() => false)]))) {
                await this.page.clock.runFor(FRAME_INTERVAL);
            }
        }
    }

    /** Take an input that may scroll, and wait for the scroll it starts to end. */
    async #scroll(input: () => Promise<void>): Promise<void> {
        // watch for the end of a scroll, which the browser applies after the input returns
        const scrolled = this.page.evaluate(
            async () =>
                new Promise<void>((resolve) => {
                    const options = { capture: true, once: true };
                    document.addEventListener("scrollend", () => resolve(), options);
                }),
        );
        await input();

        // go on once it ended, or once an input that scrolls nothing had its time
        await Promise.race([scrolled, this.page.waitForTimeout(SCROLL_TIME)]);
    }

    /** Locate an element's viewport point, refusing points outside the viewport. */
    async #locate(
        target: Locator,
        position: { readonly x: number; readonly y: number } | undefined,
    ): Promise<ViewportPoint> {
        // locate the element's point in its frame and add the frame's offset
        const to = await this.#telemetry.span("destack.test.screen.locate", {}, async () => {
            const { frame, locator, offset } = await this.#enter(target);
            const point = Point.parse(
                await this.#call(frame, "screen", "point", [locator, position, this.#isPressed]),
            );

            return { x: offset.x + point.x, y: offset.y + point.y };
        });

        // refuse a point outside the viewport, where a pointer reaches no element
        const window = present(this.page.viewportSize(), "the page's window");
        const isShown = to.x >= 0 && to.y >= 0 && to.x < window.width && to.y < window.height;
        if (!isShown) {
            throw new TypeError(
                `pointing at ${JSON.stringify(target)} is invalid: its point '${String(to.x)}', '${String(to.y)}' lies outside the viewport`,
            );
        }

        return to;
    }

    /** Move the pointer onto an element in steps. */
    async #pointerMove(
        target: Locator,
        position: { readonly x: number; readonly y: number } | undefined,
    ): Promise<void> {
        const to = await this.#locate(target, position);
        await this.#pointer.move(to);
    }

    /** Click an element directly without intermediate drag steps. */
    async #pointerClick(
        target: Locator,
        position: { readonly x: number; readonly y: number } | undefined,
        button: "primary" | "secondary",
        count: number,
    ): Promise<void> {
        const to = await this.#locate(target, position);
        await this.#pointer.click(to, button, count);
    }

    /** Focus the element of a locator. */
    async #focus(target: Locator, isSelecting: boolean): Promise<void> {
        const { frame, locator } = await this.#enter(target);
        await this.#call(frame, "screen", "focus", [locator, isSelecting]);
    }

    /** Enter the frames of a locator, outermost first, and return the frame, locator and offset. */
    async #enter(
        locator: Locator,
        frame = this.page.mainFrame(),
        offset = { x: 0, y: 0 },
    ): Promise<{
        readonly frame: Frame;
        readonly locator: Locator;
        readonly offset: ViewportPoint;
    }> {
        // find the outermost framed page the locator searches within, the page itself for none
        const scopes: Locator[] = [];
        for (let scope = locator.within; scope !== undefined; scope = scope.within) {
            scopes.push(scope);
        }
        const framed = scopes.findLast((scope) => "frame" in scope);
        if (framed === undefined) {
            return { frame, locator, offset };
        }

        // find the frame element, waiting until it shows
        const found = frame.evaluateHandle(
            async ([global, located]) => {
                // find the frame through the page's screen
                const targets: unknown = Reflect.get(globalThis, global);
                const screen: unknown =
                    typeof targets === "object" && targets !== null
                        ? Reflect.get(targets, "screen")
                        : undefined;
                const find: unknown =
                    typeof screen === "object" && screen !== null
                        ? Reflect.get(screen, "find")
                        : undefined;
                if (typeof find !== "function") {
                    throw new TypeError("the page does not expose a screen");
                }
                const element: unknown = await Reflect.apply(find, screen, [located]);
                if (!(element instanceof HTMLElement)) {
                    throw new TypeError("the screen did not find an element");
                }

                return element;
            },
            [TEST_GLOBAL, framed] as const,
        );
        await this.#pass(found);
        const element = (await found).asElement();

        // enter the page of the frame, at the position of the frame
        const entered = await element?.contentFrame();
        const box = await element?.boundingBox();
        if (entered === undefined || entered === null || box === undefined || box === null) {
            throw new TypeError(
                `${JSON.stringify(framed)} is invalid: the frame does not show a page`,
            );
        }
        if (!this.#readyFrames.has(entered)) {
            await BrowserScreen.ready(entered);
            this.#readyFrames.add(entered);
        }

        return await this.#enter(below(locator, framed), entered, { x: box.x, y: box.y });
    }
}

/** Cut a locator below one of its scopes. */
function below(locator: Locator, scope: Locator): Locator {
    // drop the scope and the scopes above it
    const { within, ...match } = locator;
    const inner = present(within, "the scope a locator searches within");

    return Locator.parse(inner === scope ? match : { ...match, within: below(inner, scope) });
}

/** A point in the page's viewport. */
const Point = schema.object({
    /** The horizontal position. */
    x: schema.number(),
    /** The vertical position. */
    y: schema.number(),
});

/** Count the characters before the caret in the focused editable, as input methods count. */
function caretOffset(): number {
    // measure from the editable's start to the caret
    const selection = getSelection();
    const root = document.activeElement;
    if (selection === null || selection.focusNode === null || root === null) {
        throw new TypeError("the caret is missing: nothing editable has focus");
    }
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEnd(selection.focusNode, selection.focusOffset);

    return range.toString().length;
}
