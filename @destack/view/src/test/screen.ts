import { JsonValue, schema } from "@destack/schema";
import { LOG_LEVEL_VARIABLE } from "@destack/environment/line";
import { testHost } from "@destack/test/host";
import type { Page } from "playwright";
import { REACH_INTERVAL, SCREEN } from "../example/screen.ts";
import type { Locator, Observation, Step, World } from "../scenario/index.ts";
import type { BrowserPointer, ViewportPoint } from "./pointer.ts";

/** The viewport of a scenario's page: a common laptop's, at 1x. */
export const VIEWPORT = { width: 1280, height: 800 };

/** The milliseconds a wheel that scrolls nothing is waited for, in real time. */
const WHEEL_TIME = 500;

/** How a page's time passes: paused for a world's clock to drive it, or as it does for a person. */
export type ScreenTime = "paused" | "real";

/** A page's screen in Chromium, which a person's input steps act on and observations read. */
export class BrowserScreen {
    /** The page. */
    readonly page: Page;
    /** How the page's time passes. */
    readonly #time: ScreenTime;
    /** The mouse, finger or pen the steps point with. */
    readonly #pointer: BrowserPointer;
    /** The errors the page threw or logged since it opened. */
    readonly #errors: string[];
    /** The world the steps and observations name. */
    readonly #world: World;
    /** Where the pointer is. */
    #point: ViewportPoint = { x: 0, y: 0 };

    /** Create the screen of a page in a world, its pointer and the errors it collects. */
    constructor(
        page: Page,
        time: ScreenTime,
        pointer: BrowserPointer,
        errors: string[],
        world: World,
    ) {
        // keep the page, how its time passes, the pointer, the errors and the world
        this.page = page;
        this.#time = time;
        this.#pointer = pointer;
        this.#errors = errors;
        this.#world = world;
    }

    /** Collect the errors a page throws or logs, printing its other log at the run's level. */
    static collect(page: Page, name: string): string[] {
        // keep each thrown error
        const { process } = testHost();
        const errors: string[] = [];
        const level = process.variables[LOG_LEVEL_VARIABLE];
        page.on("pageerror", (error) => errors.push(error.stack ?? error.message));

        // keep each logged error, naming where it comes from, such as a resource that failed
        page.on("console", (message) => {
            if (message.type() === "error") {
                const { url } = message.location();
                errors.push(
                    url === undefined || url === ""
                        ? message.text()
                        : `${message.text()} at ${url}`,
                );
            } else if (level !== undefined) {
                process.stderr.writeSync(`${name}: ${message.text()}\n`);
            }
        });

        return errors;
    }

    /** Take one input step as a person would, then let the page settle and fail on its errors. */
    async act(given: Step): Promise<void> {
        // focus, point, click or scroll, as the world binds the step
        const step = this.#world.step(given);
        const { keyboard } = this.page;
        if ("focus" in step) {
            await this.call(SCREEN, "focus", step.focus, false);
        } else if ("click" in step) {
            await this.#pointerMove(step.click, step.position);
            await this.#pointer.down(this.#point, step.button ?? "primary");
            await this.#pointer.up(this.#point);
        } else if ("pointerMove" in step) {
            await this.#pointerMove(step.pointerMove, step.position);
        } else if ("pointerDown" in step) {
            await this.#pointer.down(this.#point, step.pointerDown.button ?? "primary");
        } else if ("pointerUp" in step) {
            await this.#pointer.up(this.#point);
        } else if ("wheel" in step) {
            await this.#wheel(step.wheel.deltaX ?? 0, step.wheel.deltaY ?? 0);
        }
        // press a key, focusing its target first, or type a field's value
        else if ("press" in step) {
            if (step.target !== undefined) {
                await this.call(SCREEN, "focus", step.target, false);
            }
            await keyboard.press(
                step.press.endsWith(" ") ? `${step.press.slice(0, -1)}Space` : step.press,
            );
        } else if ("fill" in step) {
            await this.call(SCREEN, "focus", step.fill, true);
            await (step.value === "" ? keyboard.press("Delete") : keyboard.insertText(step.value));
        }

        // let the page settle and fail on its errors
        await this.settle();
        this.requireClean();
    }

    /** Read one observation: a screenshot of the viewport, else what the page's screen reads. */
    async observe(given: Observation): Promise<JsonValue> {
        // read the observation as the world binds it
        const observation = this.#world.observation(given);
        if ("screenshot" in observation) {
            const png = await this.page.screenshot({ animations: "disabled", caret: "initial" });

            return `data:image/png;base64,${png.toBase64()}`;
        }

        return await this.call(SCREEN, "observe", observation);
    }

    /** Wait for the page's work, then its transitions and animations, to end. */
    async settle(): Promise<void> {
        await this.call(SCREEN, "idle");
        await this.page.evaluate(async () => {
            // wait for every animation that ends
            const ending = document
                .getAnimations()
                .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime));
            await Promise.allSettled(ending.map(async (each) => each.finished));
        });
    }

    /** Refuse a page that threw or logged an error. */
    requireClean(): void {
        if (this.#errors.length > 0) {
            throw new TypeError(`the page threw '${this.#errors.join("', '")}'`);
        }
    }

    /** Record an error of the page, such as a load it should not make. */
    fail(error: string): void {
        this.#errors.push(error);
    }

    /** Call a verb of a noun the page exposes, such as its screen. */
    async call(exposed: string, verb: string, ...values: unknown[]): Promise<JsonValue> {
        // call the verb on the exposed noun
        const answer = this.page.evaluate(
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

        // pass a paused page's time while the verb waits for its target, as it passes for a waiting person
        if (this.#time === "paused") {
            const { clock } = testHost();
            const settled = answer.then(
                () => true,
                () => true,
            );
            while (
                !(await Promise.race([settled, clock.sleep(REACH_INTERVAL).then(() => false)]))
            ) {
                await this.page.clock.runFor(REACH_INTERVAL);
            }
        }
        const result: unknown = await answer;

        return schema.json().parse(result);
    }

    /** Turn the wheel where the pointer is and wait for the scroll it starts to end. */
    async #wheel(deltaX: number, deltaY: number): Promise<void> {
        // watch for the end of a scroll, which the browser applies after the wheel returns
        const scrolled = this.page.evaluate(
            async () =>
                new Promise<void>((resolve) => {
                    const options = { capture: true, once: true };
                    document.addEventListener("scrollend", () => resolve(), options);
                }),
        );
        await this.page.mouse.wheel(deltaX, deltaY);

        // go on once it ended, or once a wheel that scrolls nothing had its time
        await Promise.race([scrolled, this.page.waitForTimeout(WHEEL_TIME)]);
    }

    /** Move the pointer onto an element in steps. */
    async #pointerMove(
        target: Locator,
        position: { readonly x: number; readonly y: number } | undefined,
    ): Promise<void> {
        // read the point on the element and move there
        const from = this.#point;
        this.#point = Point.parse(await this.call(SCREEN, "point", target, position));
        await this.#pointer.move(from, this.#point);
    }
}

/** A point in the page's viewport. */
const Point = schema.object({
    /** The horizontal position. */
    x: schema.number(),
    /** The vertical position. */
    y: schema.number(),
});
