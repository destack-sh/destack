import type { BrowserContext, CDPSession, Page } from "playwright";

/** The moves a pointer makes on its way to a point. */
const MOVE_STEPS = 4;

/** The pressed buttons the protocol reports for each button, as a bit mask. */
const BUTTONS = { none: 0, left: 1, right: 2 } as const;

/** The speed of a swipe in CSS pixels per second. */
const SWIPE_SPEED = 3000;

/** A point in the page's viewport, in CSS pixels. */
export interface ViewportPoint {
    /** The horizontal position. */
    readonly x: number;
    /** The vertical position. */
    readonly y: number;
}

/** The button of a pointer a step presses. */
export type PointerButton = "primary" | "secondary";

/** The device a browser driver points with: it moves, presses and releases as that device does. */
export interface BrowserPointer {
    /** Where the pointer is. */
    readonly point: ViewportPoint;
    /** Move to a point in steps. */
    readonly move: (to: ViewportPoint) => Promise<void>;
    /** Click a point some times in a row, without intermediate drag steps. */
    readonly click: (to: ViewportPoint, button: PointerButton, count: number) => Promise<void>;
    /** Press a button where the pointer is. */
    readonly down: (button: PointerButton) => Promise<void>;
    /** Release the button it pressed, where the pointer is. */
    readonly up: () => Promise<void>;
    /** Scroll at the pointer, in CSS pixels. */
    readonly scroll: (deltaX: number, deltaY: number) => Promise<void>;
}

/** Open the pointer a scenario's globals ask for on a page, a mouse when they ask for none. */
export async function openPointer(
    kind: "mouse" | "pen" | "touch",
    context: BrowserContext,
    page: Page,
): Promise<BrowserPointer> {
    // a finger or a pen sends its input through the Chrome DevTools Protocol
    if (kind === "touch") {
        return new TouchPointer(await context.newCDPSession(page));
    }
    // a pen
    else if (kind === "pen") {
        return new PenPointer(await context.newCDPSession(page));
    }

    return new MousePointer(page);
}

/** A mouse, through Playwright's mouse. */
class MousePointer implements BrowserPointer {
    /** The page it points at. */
    readonly #page: Page;
    /** The button it pressed last. */
    #button: "left" | "right" = "left";
    /** Where the mouse is. */
    #point: ViewportPoint = { x: 0, y: 0 };

    /** Create a mouse on a page. */
    constructor(page: Page) {
        this.#page = page;
    }

    /** Read where the pointer is. */
    get point(): ViewportPoint {
        return this.#point;
    }

    /** Move the mouse to a point in steps. */
    async move(to: ViewportPoint): Promise<void> {
        this.#point = to;
        await this.#page.mouse.move(to.x, to.y, { steps: MOVE_STEPS });
    }

    /** Click a point some times in a row, after one move. */
    async click(to: ViewportPoint, button: PointerButton, count: number): Promise<void> {
        this.#point = to;
        this.#button = buttonOf(button);
        await this.#page.mouse.click(to.x, to.y, { button: this.#button, clickCount: count });
    }

    /** Press a mouse button. */
    async down(button: PointerButton): Promise<void> {
        this.#button = buttonOf(button);
        await this.#page.mouse.down({ button: this.#button });
    }

    /** Release the mouse button it pressed. */
    async up(): Promise<void> {
        await this.#page.mouse.up({ button: this.#button });
    }

    /** Turn the mouse wheel. */
    async scroll(deltaX: number, deltaY: number): Promise<void> {
        await this.#page.mouse.wheel(deltaX, deltaY);
    }
}

/** A finger, through the protocol's touch events. */
class TouchPointer implements BrowserPointer {
    /** The session that sends the touches. */
    readonly #session: CDPSession;
    /** Whether the finger is on the screen, which a move needs to send anything. */
    #isDown = false;
    /** Where the finger is, or hovers. */
    #point: ViewportPoint = { x: 0, y: 0 };

    /** Create a finger on a session. */
    constructor(session: CDPSession) {
        this.#session = session;
    }

    /** Read where the pointer is. */
    get point(): ViewportPoint {
        return this.#point;
    }

    /** Slide a finger that is down to a point, and send nothing for one that hovers. */
    async move(to: ViewportPoint): Promise<void> {
        // move the finger, sending nothing while it hovers
        const from = this.#point;
        this.#point = to;
        if (!this.#isDown) {
            return;
        }

        // slide it in steps
        for (const point of stepsBetween(from, to)) {
            await this.#session.send("Input.dispatchTouchEvent", {
                type: "touchMove",
                touchPoints: [{ ...point, id: 1 }],
            });
        }
    }

    /** Tap a point some times in a row. */
    async click(to: ViewportPoint, _button: PointerButton, count: number): Promise<void> {
        await this.move(to);
        for (let tap = 1; tap <= count; tap += 1) {
            await this.down();
            await this.up();
        }
    }

    /** Land the finger where it is. */
    async down(): Promise<void> {
        this.#isDown = true;
        await this.#session.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ ...this.#point, id: 1 }],
        });
    }

    /** Lift the finger. */
    async up(): Promise<void> {
        this.#isDown = false;
        await this.#session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }

    /** Swipe to scroll. */
    async scroll(deltaX: number, deltaY: number): Promise<void> {
        await swipe(this.#session, this.#point, deltaX, deltaY);
    }
}

/** A pen, through the protocol's mouse events marked as a pen's. */
class PenPointer implements BrowserPointer {
    /** The session that sends the pen's input. */
    readonly #session: CDPSession;
    /** The button the pen presses, none while it hovers. */
    #button: "left" | "right" | "none" = "none";
    /** Where the pen is. */
    #point: ViewportPoint = { x: 0, y: 0 };

    /** Create a pen on a session. */
    constructor(session: CDPSession) {
        this.#session = session;
    }

    /** Read where the pointer is. */
    get point(): ViewportPoint {
        return this.#point;
    }

    /** Move the pen to a point in steps. */
    async move(to: ViewportPoint): Promise<void> {
        // move the pen in steps
        const from = this.#point;
        this.#point = to;
        for (const point of stepsBetween(from, to)) {
            await this.#send("mouseMoved", point);
        }
    }

    /** Click a point some times in a row with the pen. */
    async click(to: ViewportPoint, button: PointerButton, count: number): Promise<void> {
        // move directly to the target point, then press and release each time
        this.#point = to;
        await this.#send("mouseMoved", to);
        this.#button = buttonOf(button);
        for (let click = 1; click <= count; click += 1) {
            await this.#send("mousePressed", to, click);
            await this.#send("mouseReleased", to, click);
        }
        this.#button = "none";
    }

    /** Press the pen where it is. */
    async down(button: PointerButton): Promise<void> {
        this.#button = buttonOf(button);
        await this.#send("mousePressed", this.#point);
    }

    /** Lift the pen where it is. */
    async up(): Promise<void> {
        await this.#send("mouseReleased", this.#point);
        this.#button = "none";
    }

    /** Send a move, a press or a release of the pen at a point. */
    async #send(
        type: "mouseMoved" | "mousePressed" | "mouseReleased",
        point: ViewportPoint,
        count = 1,
    ): Promise<void> {
        await this.#session.send("Input.dispatchMouseEvent", {
            type,
            ...point,
            button: this.#button,
            buttons: BUTTONS[this.#button],
            clickCount: type === "mouseMoved" ? 0 : count,
            pointerType: "pen",
        });
    }

    /** Swipe to scroll. */
    async scroll(deltaX: number, deltaY: number): Promise<void> {
        await swipe(this.#session, this.#point, deltaX, deltaY);
    }
}

/** Read the browser's name of a step's button. */
function buttonOf(button: PointerButton): "left" | "right" {
    return button === "secondary" ? "right" : "left";
}

/** List the points a move passes through on its way, the last one its end. */
function stepsBetween(from: ViewportPoint, to: ViewportPoint): ViewportPoint[] {
    return Array.from({ length: MOVE_STEPS }, (_, index) => {
        const share = (index + 1) / MOVE_STEPS;

        return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
    });
}

/** Swipe from a point. */
async function swipe(
    session: CDPSession,
    from: ViewportPoint,
    deltaX: number,
    deltaY: number,
): Promise<void> {
    await session.send("Input.synthesizeScrollGesture", {
        ...from,
        xDistance: -deltaX,
        yDistance: -deltaY,
        speed: SWIPE_SPEED,
        gestureSourceType: "touch",
    });
}
