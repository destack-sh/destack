import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object";
import { t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineScreen, defineView } from "../declare/view.ts";
import { Outlet } from "../location/index.ts";
import type { JSX } from "../solid/component.ts";
import { createMemo } from "../solid/reactive.ts";
import { changed, render } from "../test/dom.ts";
import { testWorld } from "../test/browser.ts";
import type { ViewErroredProperties } from "../declare/view.ts";
import { framedMount } from "../test/frame.ts";
import { ViewMountContext } from "./context.ts";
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

/** Fail as a page whose device runs a newer build does. */
function Outdated(): JSX.Element {
    throw ObjectError.of(
        "BUILD_CONFLICT",
        "cannot lead device 'notes': a later page runs build 'build-2'",
    );
}

/** Fail as a page whose server starts does, stating the wait. */
function Starting(): JSX.Element {
    throw ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it starts", {
        retryAfter: 1000,
    });
}

/** Fail as a page whose server is down does, stating no wait. */
function Down(): JSX.Element {
    throw ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down");
}

/** Fail as a page whose object is gone does, a failure its family describes. */
function Gone(): JSX.Element {
    throw ObjectError.of("OBJECT_NOT_FOUND", "object 'note-1' not found");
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
    const outdated = defineView({
        name: "outdated",
        title: t`Outdated`,
        component: async () => ({ default: Outdated }),
    });
    const starting = defineView({
        name: "starting",
        title: t`Starting`,
        component: async () => ({ default: Starting }),
    });
    const down = defineView({
        name: "down",
        title: t`Down`,
        component: async () => ({ default: Down }),
    });
    const gone = defineView({
        name: "gone",
        title: t`Gone`,
        component: async () => ({ default: Gone }),
    });

    // draw all seven
    const views = [own, plain, ended, outdated, starting, down, gone];
    await Promise.all(views.map((view) => view.preload()));
    const drawn = views.map((view) => render(() => <ViewContent view={view} />));

    // show the own part, the default without a way out, the defaults to sign in or reload,
    //  a start busy and polite without a way out, a server down to retry, and a described failure
    expect(
        drawn.map(({ container }) => {
            const place = container.querySelector("[role=alert], [role=status]");

            return [
                container.textContent,
                place?.getAttribute("role"),
                place?.getAttribute("aria-busy") ?? null,
            ];
        }),
    ).toEqual([
        ["NOT_FOUND", undefined, null],
        ["Nothing hereThere is no page at this address, or it moved.", "alert", null],
        ["Sign in to continueYour session ended, so sign in again.Sign in", "alert", null],
        ["A newer version is openReload to continue with it.Reload", "alert", null],
        ["StartingThis opens in a moment.", "status", "true"],
        ["Not available right nowTry again later.Try again", "alert", null],
        ["Nothing hereThis was deleted, or you can no longer see it.", "alert", null],
    ]);
});

test("keep a failed screen inside its outlet", async () => {
    // draw a frame around an outlet whose screen fails
    const framed = defineView({
        name: "framed",
        title: t`Framed`,
        screens: [
            defineScreen("/", { title: t`Missing`, component: async () => ({ default: Missing }) }),
        ],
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
    const { container } = render(() => <ViewContent view={framed} />);

    // show the frame, the failure drawn in the outlet's screen
    const drawn = [...container.children].map((child) => [child.tagName, child.innerHTML]);
    expect(drawn).toEqual([
        ["NAV", "Frame"],
        ["DIV", "<p>NOT_FOUND</p>"],
    ]);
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
    const { container } = render(() => <ViewContent view={flaky} />);
    const failed = container.textContent;
    container.querySelector("button")?.click();
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([failed, container.textContent]).toEqual([
        "Not available right nowTry again later.Try again",
        "Ready",
    ]);
});

/** Refuse the view's draw for a missing grant. */
function Ungranted(): JSX.Element {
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

test("request what the person lifts on continue", async () => {
    // define a view without its grant
    const ungranted = defineView({
        name: "ungranted",
        title: t`Ungranted`,
        component: async () => ({ default: Ungranted }),
    });

    // continue from the runtime's error part
    await ungranted.preload();
    const consented: string[] = [];
    const consenting = {
        ...framedMount(null),
        consent: (refusal: Failure) => consented.push(refusal.reason) > 0,
    };
    const { container } = render(() => (
        <ViewMountContext value={() => consenting}>
            <ViewContent view={ungranted} />
        </ViewMountContext>
    ));
    container.querySelector("button")?.click();

    // request the grant once, on the page
    expect([container.textContent, consented]).toEqual([
        "Allow to continueThis needs your approval.Continue",
        ["VIEW_GRANT_DENIED"],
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
    const { container } = render(() => <ViewContent view={pending} />);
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
    const { container } = render(() => <ViewContent view={offline} />);
    await changed(
        container,
        () => container.querySelector("[role=status]") !== null,
        RENDER_MILLISECONDS,
    );

    // wait a second short of the ask, then past it
    await simulation.jump(tab.clock.now() + 4000);
    const early = [draws, container.textContent];
    await simulation.jump(tab.clock.now() + 1000);
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([early, draws]).toEqual([[1, "StartingThis opens in a moment."], 2]);
});
