import { Failure } from "@destack/error";
import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineScreen, defineView } from "../declare/view.ts";
import { Outlet } from "../location/index.ts";
import type { JSX } from "../solid/component.ts";
import { createMemo } from "../solid/reactive.ts";
import { changed, render } from "../test/dom.ts";
import { testWorld } from "../test/browser.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import type { View } from "../declare/view.ts";
import { framedMount } from "../test/frame.ts";
import { CONSENT_EVENT, type ViewMount, ViewMountContext } from "./context.ts";
import { ViewContent } from "./mount.ts";

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** Fail as a missing page does. */
function Missing(): JSX.Element {
    throw Failure.error(Failure.http("NOT_FOUND", "page 'x' not found"));
}

/** Fail as a page whose session ended does. */
function SignedOut(): JSX.Element {
    throw Failure.error(Failure.http("UNAUTHORIZED", "authentication required: the session ended"));
}

/** Show the failure's code, as a view's own error part may. */
function Code(properties: ViewErroredProperties): JSX.Element {
    return <p>{properties.failure.code}</p>;
}

test("draw failed views", async () => {
    // declare a missing page with an error part of its own, and one without
    const own = defineView({
        name: "own",
        title: t`Own`,
        component: async () => ({ default: Missing }),
        error: Code,
    });
    const plain = defineView({
        name: "plain",
        title: t`Plain`,
        component: async () => ({ default: Missing }),
    });
    const ended = defineView({
        name: "ended",
        title: t`Ended`,
        component: async () => ({ default: SignedOut }),
    });

    // draw all three
    await own.preload();
    await plain.preload();
    await ended.preload();
    const drawn = [content(own), content(plain), content(ended)];

    // show the own part, the default without a way out, and the default offering to sign in
    expect(drawn.map(({ container }) => container.textContent)).toEqual([
        "NOT_FOUND",
        "Nothing hereThere is no page at this address, or it moved.",
        "Sign in to continueYour session ended, so sign in again.Sign in",
    ]);
});

test("keep a failed screen inside its outlet", async () => {
    // draw a frame around an outlet whose screen fails
    const framed = defineView({
        name: "framed",
        title: t`Framed`,
        screens: [defineScreen("/", { component: async () => ({ default: Missing }) })],
        component: async () => ({
            default: () => (
                <>
                    <nav>Frame</nav>
                    <Outlet view={framed} />
                </>
            ),
        }),
        error: Code,
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/"] }),
        },
    });
    await framed.preload();
    const { container } = content(framed);

    // show the frame, the failure drawn where the screen was
    expect(container.innerHTML).toBe("<nav>Frame</nav><p>NOT_FOUND</p>");
});

test("retry transient failures", async () => {
    // fail the first draw as an unavailable service does, then draw
    let draws = 0;
    const Flaky = (): JSX.Element => {
        draws += 1;
        if (draws === 1) {
            throw Failure.error(Failure.http("SERVICE_UNAVAILABLE", "app 'tasks' is starting"));
        }

        return <p>Ready</p>;
    };
    const flaky = defineView({
        name: "flaky",
        title: t`Flaky`,
        component: async () => ({ default: Flaky }),
    });

    // try again from the runtime's error part
    await flaky.preload();
    const { container } = content(flaky);
    const failed = container.textContent;
    container.querySelector("button")?.click();
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([failed, container.textContent]).toEqual([
        "Not available right nowIt should be back in a moment.Try again",
        "Ready",
    ]);
});

test("ask again for what the person lifts", async () => {
    // refuse the first draw for a launch's consent, then draw
    let draws = 0;
    const Asking = (): JSX.Element => {
        draws += 1;
        if (draws === 1) {
            throw Failure.error(
                Failure.parse({
                    code: "FORBIDDEN",
                    reason: "VIEW_GRANT_DENIED",
                    domain: "@destack/machine",
                    message: "view of 'tasks' is forbidden",
                    data: { installation: "tasks" },
                }),
            );
        }

        return <p>Ready</p>;
    };
    const asking = defineView({
        name: "asking",
        title: t`Asking`,
        component: async () => ({ default: Asking }),
    });

    // continue from the runtime's error part, the person consenting
    await asking.preload();
    const consenting = framedMount(null);
    const { container } = content(asking, {
        ...consenting,
        consent: async () => {
            consenting.consents.dispatchEvent(new Event(CONSENT_EVENT));

            return true;
        },
    });
    const refused = container.textContent;
    container.querySelector("button")?.click();
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([refused, container.textContent]).toEqual([
        "Allow to continueThis needs your approval.Continue",
        "Ready",
    ]);
});

test("hold the place while pending", async () => {
    // read a value that arrives once released
    const { promise: arriving, resolve: release } = Promise.withResolvers<string>();
    const Pending = (): JSX.Element => {
        const value = createMemo(async () => await arriving);

        return <p>{value()}</p>;
    };
    const pending = defineView({
        name: "pending",
        title: t`Pending`,
        component: async () => ({ default: Pending }),
    });

    // draw it before and after the value arrives
    await pending.preload();
    const { container } = content(pending);
    const busy = container.querySelector("[aria-busy]")?.getAttribute("aria-busy");
    release("Ready");
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    // hold the place with the runtime's empty, busy part
    expect([busy, container.textContent]).toEqual(["true", "Ready"]);
});

test("retry a view once its failure asks", async () => {
    // fail the first draw as an offline read asking to wait five seconds, then draw
    const { simulation, tab } = testWorld();
    let draws = 0;
    const Offline = (): JSX.Element => {
        draws += 1;
        if (draws === 1) {
            const failure = Failure.http("SERVICE_UNAVAILABLE", "replica is unavailable");
            throw Failure.error({ ...failure, retryAfter: 5000 });
        }

        return <p>Ready</p>;
    };
    const offline = defineView({
        name: "offline",
        title: t`Offline`,
        component: async () => ({ default: Offline }),
    });
    await offline.preload();
    const { container } = content(offline);
    await changed(
        container,
        () => container.querySelector("[role=alert]") !== null,
        RENDER_MILLISECONDS,
    );

    // wait a second short of the ask, then past it
    await simulation.jump(tab.clock.now() + 4000);
    const early = [draws, container.textContent];
    await simulation.jump(tab.clock.now() + 1000);
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([early, draws]).toEqual([
        [1, "Not available right nowIt should be back in a moment.Try again"],
        2,
    ]);
});

/** Draw a view's content under a mount, as every page does. */
function content(view: View, mount: ViewMount = framedMount(null)) {
    return render(() => (
        <ViewMountContext value={() => mount}>
            <ViewContent view={view} />
        </ViewMountContext>
    ));
}
