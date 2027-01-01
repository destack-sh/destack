import { destackTheme } from "@destack/theme/declare";
import { ViewMount } from "./context.ts";
import { testIdentity } from "@destack/object/test";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { argument, type LocaleTag, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ViewContext } from "../declare/context.ts";
import { ViewState } from "../declare/state.ts";
import { useNow } from "./now.ts";
import { mountPackages, usePackage } from "./view.ts";
import { CallError, definePackage, ObjectError } from "@destack/object";
import { defineObject, method } from "@destack/object";
import { none } from "@destack/access";
import { PackageVersion } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { createMemo, createSignal, onSettled } from "solid-js";
import { Errored } from "../solid/flow.ts";
import { useLocale } from "./locale.ts";
import type { Catalog } from "@destack/locale";
import { changed, render } from "../test/dom.ts";
import { Failure } from "@destack/error";
import { defineRoute, defineView } from "../declare/view.ts";
import { Outlet } from "../location/index.ts";
import type { JSX } from "../solid/component.ts";
import { renderView, ViewBoundary, ViewContent } from "./mount.ts";
import { StyleStore } from "./style.ts";
import { useDisplay } from "./theme.ts";
import { DEFAULT_DISPLAY } from "@destack/theme";
import { ViewError } from "../error/error.ts";
import { TestStates } from "../test/declared.tsx";
import { testBrowser } from "../test/browser.ts";
import { ActionRegistry } from "../page/action.ts";
import { IconSpriteDocument } from "../page/sprite.ts";

/** Open no other space, as a test page's view opens only its context's scopes. */
function noSpace(scope: string): never {
    throw new TypeError(`a test page opens no '${scope}'`);
}

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** The first strong isolate MessageFormat 2 places around a string value. */
const OPEN = String.fromCodePoint(0x2068);

/** The pop directional isolate closing a string value. */
const CLOSE = String.fromCodePoint(0x2069);

/** What a host gives a view a visitor opens in a test. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01996ab0-0000-7000-8000-00000000f001", name: "home" },
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f003",
    address: "@example",
    view: "notes",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    link: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    root: "/notes",
    universe: "https://destack.app",
    pages: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.anonymous.reference(Scope.universe.id, "anonymous"),
});

/** The message the status shows. */
const SAVED = t`Saved ${"3"} notes`;

/** The catalogs of this package: its German translation of the status. */
const CATALOGS: readonly Catalog[] = [
    { package: SAVED.package, locale: "de", messages: { [SAVED.id]: "{$p0} Notizen gespeichert" } },
];

/** Show the mounted view's locale and one message rendered in it. */
function Status() {
    const locale = useLocale();

    return <p>{`${locale().tag}: ${locale().render(SAVED)}`}</p>;
}

/** Render the status into a detached element in a language and read its text. */
function readText(locale: LocaleTag, environment: BrowserEnvironment): string {
    const element = document.createElement("div");
    const dispose = renderView(Status, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: noSpace,
        }),
        localization: () => Localization.of(locale, CATALOGS, { timeZone: "UTC" }),
        environment: environment,
    });
    const text = element.textContent;
    dispose();

    return text;
}

test("localize a mounted view", async () => {
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");

    expect([readText(SOURCE_LOCALE, environment), readText("de-AT", environment)]).toEqual([
        `en: Saved ${OPEN}3${CLOSE} notes`,
        `de-AT: ${OPEN}3${CLOSE} Notizen gespeichert`,
    ]);
});

/** The package answering how many notes a person keeps, which declares the tallies. */
const COUNTER = PackageVersion.parse({
    id: "package-019f7480-0000-7000-8000-000000000002",
    name: "@example/counter",
    version: "2026.9.0",
});

/** Counts of a person's notes, answered by a package's query. */
const tally = defineObject(
    {
        name: "tally",
        plural: "tallies",
        title: t`${plural(argument("count"), { one: "tally", other: "tallies" })}`,
        scope: Scope.universe.id,
        fields: {},
        access: {
            permissions: { read: none() },
        },
    },
    () => ({
        count: method.query({
            title: t`Count`,
            permission: "read",
            target: "scope",
            output: schema.object({ notes: schema.number() }),
        }),
    }),
    { package: COUNTER },
);

/** A package answering how many notes a person keeps. */
const counter = definePackage(
    {
        ...testIdentity,
        objects: [tally],
    },
    { package: COUNTER },
);

/** Show the note count the counter package answers. */
function Count() {
    // ask the counter once the view mounts
    const [notes, setNotes] = createSignal<number>();
    const client = usePackage(counter);
    onSettled(() => {
        void client()
            .tally.count({})
            .then((answer) => setNotes(answer.notes));
    });

    return <p>{`notes: ${notes() ?? "…"}`}</p>;
}

test("draw a view for a person whose style cannot be read", async () => {
    // mount the status for a person whose own scope does not open
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");
    const element = document.createElement("div");
    const person = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-00000000f004",
    );
    const dispose = renderView(Status, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: { ...CONTEXT, user: person },
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: () =>
                Promise.reject(
                    ObjectError.of(
                        "DATABASE_UNAVAILABLE",
                        "database 'notes' is unavailable: its worker failed",
                    ),
                ),
        }),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment,
    });

    // expect the status in the default theme, not a blank page
    await changed(element, () => element.textContent !== "", RENDER_MILLISECONDS);
    const { textContent } = element;
    dispose();
    expect(textContent).toBe(`en: Saved ${OPEN}3${CLOSE} notes`);
});

/** Show the appearance and text size the page is drawn in. */
function Look() {
    const display = useDisplay();

    return <p>{`${display().appearance}:${display().textSize}`}</p>;
}

test("draw a view in the style its person last saw, defaulting on first visit and for another person", async () => {
    // store a dark, large style for the returning person while the device never opens
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");
    const person = "user-01996ab0-0000-7000-8000-00000000f004";
    const other = "user-01996ab0-0000-7000-8000-00000000f005";
    const draw = (id: string) => {
        const element = document.createElement("div");
        const dispose = renderView(Look, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: {
                    ...CONTEXT,
                    user: principal.user.reference(Scope.universe.id, id),
                },
                clients: () => new Map(),
                signal: new AbortController().signal,
                open: () => Promise.withResolvers<never>().promise,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment,
        });

        // read synchronously before the device answers
        const immediate = element.textContent;
        dispose();

        return immediate;
    };

    // first visit draws immediately with defaults before the device answers
    const firstVisit = draw(person);

    // returning person draws immediately with stored dark + large style, zero flash
    new StyleStore(person, environment.storage.local).write({
        theme: null,
        ...DEFAULT_DISPLAY,
        appearance: "dark",
        textSize: "large",
        keybindings: {},
    });
    const returning = draw(person);

    // another person on the same browser never sees the former person's style
    const otherPerson = draw(other);

    expect({ firstVisit, returning, otherPerson }).toEqual({
        firstVisit: `${DEFAULT_DISPLAY.appearance}:${DEFAULT_DISPLAY.textSize}`,
        returning: "dark:large",
        otherPerson: `${DEFAULT_DISPLAY.appearance}:${DEFAULT_DISPLAY.textSize}`,
    });
});

test("keep stored appearance and size unchanged when the device answers with the same style", async () => {
    // open a real in-memory replica with dark appearance and large text size stored
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");
    const person = "user-01996ab0-0000-7000-8000-00000000f004";
    new StyleStore(person, environment.storage.local).write({
        theme: null,
        ...DEFAULT_DISPLAY,
        appearance: "dark",
        textSize: "large",
        keybindings: {},
    });
    const opened = Promise.withResolvers<never>();
    const seen: string[] = [];
    function Tracked() {
        const display = useDisplay();
        const label = () => {
            const value = `${display().appearance}:${display().textSize}`;
            seen.push(value);

            return value;
        };

        return <aside>{label()}</aside>;
    }
    const element = document.createElement("div");
    const dispose = renderView(Tracked, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: {
                ...CONTEXT,
                user: principal.user.reference(Scope.universe.id, person),
            },
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: () => opened.promise,
        }),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment,
    });

    // rail/sidebar renders immediately with stored style before the device answers
    const beforeDevice = element.textContent;
    await simulation.idle();
    dispose();

    expect({ beforeDevice, seen }).toEqual({
        beforeDevice: "dark:large",
        seen: ["dark:large"],
    });
});

test("close a page while its person's style loads", async () => {
    // mount the status for a person whose own scope opens until the page closes
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");
    const opening = Promise.withResolvers<never>();
    const dispose = renderView(Status, document.createElement("div"), {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: {
                ...CONTEXT,
                user: principal.user.reference(
                    Scope.universe.id,
                    "user-01996ab0-0000-7000-8000-00000000f004",
                ),
            },
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: () => opening.promise,
        }),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment,
    });
    await simulation.idle();

    // close it, which stops the opening, and expect no failure recorded
    dispose();
    opening.reject(new DOMException("signal is aborted without reason", "AbortError"));
    await simulation.idle();
    const recorded = simulation.telemetry.logs.map((log) => log.eventName);
    expect(recorded).toEqual([]);
});

test("call declared packages only", async () => {
    // mount the counter below the view's space path, answering from a fetch recording the path
    await using simulation = testSimulation();
    const paths: string[] = [];
    const space = "space-01996ab0-0000-7000-8000-000000000001";
    const mounted = mountPackages([counter], space, (path) => ({
        url: new URL(path, "https://notes--personal--florian.localhost").href,
    }));
    const packages = new Map(
        [...mounted].map(([packageId, options]) => [
            packageId,
            {
                ...options,
                fetch: async (request: Request) => {
                    paths.push(new URL(request.url).pathname);

                    return Response.json({ notes: 3 });
                },
            },
        ]),
    );
    const element = document.createElement("div");
    const dispose = renderView(Count, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: noSpace,
            packages,
        }),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment: new BrowserSimulation(simulation).environment("view"),
    });

    // read the count through the declared package's mount
    await changed(element, () => element.textContent === "notes: 3", RENDER_MILLISECONDS);
    dispose();
    expect(paths).toEqual([`/.destack/${space}/${counter.id}/tallies/count`]);

    // refuse the package to a view declaring none, into the error boundary
    const refused = document.createElement("div");
    const disposeRefused = renderView(
        () => (
            <Errored fallback={(error) => <p>{String(error())}</p>}>
                {(() => {
                    usePackage(counter)();

                    return <p>counted</p>;
                })()}
            </Errored>
        ),
        refused,
        {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: CONTEXT,
                clients: () => new Map(),
                signal: new AbortController().signal,
                open: noSpace,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: new BrowserSimulation(simulation).environment("view"),
        },
    );
    expect(refused.textContent).toBe(
        "FamilyError: cannot use package '@example/counter': undeclared by the view",
    );
    disposeRefused();
});

/** Show the time on the mounted view's clock. */
function Now() {
    const now = useNow();

    return <p>{String(now())}</p>;
}

test("tick the view's clock", async () => {
    // render the time on a simulated clock
    await using simulation = testSimulation();
    const { clock } = simulation;
    const start = clock.now();
    const element = document.createElement("div");
    const dispose = renderView(Now, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        mount: ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: noSpace,
        }),
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment: new BrowserSimulation(simulation).environment("view"),
    });
    const first = element.textContent;

    // move the clock a second, then two more once the view went
    await simulation.jump(clock.now() + 1000);
    await changed(element, () => element.textContent !== first, RENDER_MILLISECONDS);
    const moved = element.textContent;
    dispose();
    await simulation.jump(clock.now() + 2000);
    expect([first, moved, clock.next]).toEqual([String(start), String(start + 1000), undefined]);
});

/** Fail as a missing page does. */
function Missing(): JSX.Element {
    throw Failure.error(Failure.http("NOT_FOUND", "page 'x' not found"));
}

test("keep a failed route inside its outlet", async () => {
    // draw a frame around an outlet whose route fails
    const framed = defineView({
        name: "framed",
        title: t`Framed`,
        routes: [
            defineRoute("/", { title: t`Missing`, component: async () => ({ default: Missing }) }),
        ],
        component: async () => ({
            default: () => (
                <>
                    <nav>Frame</nav>
                    <Outlet view={framed} />
                </>
            ),
        }),
        render: {
            mode: "static",
            origin: "https://example.test",
            pages: async () => ({ paths: ["/"] }),
        },
    });
    await framed.preload();
    const { container } = render(() => <ViewContent view={framed} />);

    // show the error inside the frame
    expect(container.textContent).toBe("FrameNOT_FOUND");
});

test("retry a failed view", async () => {
    // fail the first draw, then draw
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

    // retry from the error component
    await flaky.preload();
    const { container } = render(() => <ViewContent view={flaky} />);
    const failed = container.textContent;
    container.querySelector("button")?.click();
    await changed(container, () => container.textContent === "Ready", RENDER_MILLISECONDS);

    expect([failed, container.textContent]).toEqual(["SERVICE_UNAVAILABLE", "Ready"]);
});

test("show an older store format unreported", async () => {
    // read a value the store refuses once released, as an older app's query is
    const { promise: arriving, reject } = Promise.withResolvers<string>();
    const Refused = (): JSX.Element => {
        const value = createMemo(async () => await arriving);

        return <p>{value()}</p>;
    };
    const refused = defineView({
        name: "refused",
        title: t`Refused`,
        component: async () => ({ default: Refused }),
    });

    // count reported failures, swapping the global for this test alone
    const reported: unknown[] = [];
    const report = globalThis.reportError;
    globalThis.reportError = (error) => reported.push(error);
    onTestFinished(() => {
        globalThis.reportError = report;
    });

    // draw it, then refuse its read
    await refused.preload();
    const { container } = render(() => <ViewContent view={refused} />);
    const refusal = new CallError("NOT_IMPLEMENTED", {
        reason: "STORE_FORMAT_UNSUPPORTED",
        domain: "@destack/object",
        message: "format 'destack.object.store.7' is not supported",
    });
    reject(refusal);
    await changed(container, () => container.querySelector("button") !== null, RENDER_MILLISECONDS);

    // expect the failure part with the state the kit words, and no report
    const state = ViewState.of(Failure.of(refusal));
    expect([container.textContent, state, reported]).toEqual([
        "NOT_IMPLEMENTED",
        "old-computer",
        [],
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

    // expect the loading component
    expect([busy, container.textContent]).toEqual(["true", "Ready"]);
});

test("draw why children failed, then the children once they succeed", async () => {
    // fail as missing until the note is shared, which the note's home explains as refused
    const [isShared, setShared] = createSignal(false);
    const read = () => {
        if (!isShared()) {
            throw ViewError.of("OBJECT_NOT_FOUND", "note 'groceries' not found");
        }

        return "Groceries";
    };
    const explained: string[] = [];
    const explain = async (thrown: unknown) => {
        explained.push(Failure.of(thrown).reason ?? "");

        return ObjectError.of("WRITE_DENIED", "note 'groceries' is forbidden: you cannot read");
    };
    const { container } = render(
        () => (
            <TestStates>
                <ViewBoundary explain={explain}>
                    <p>{read()}</p>
                </ViewBoundary>
            </TestStates>
        ),
        { environment: testBrowser() },
    );
    const shown = () => container.textContent;
    await expect.poll(shown).toBe("FORBIDDEN");

    // share it
    setShared(true);
    await expect.poll(shown).toBe("Groceries");
    expect(explained).toEqual(["OBJECT_NOT_FOUND"]);
});
