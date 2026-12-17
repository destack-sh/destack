import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { ViewMount } from "./context.ts";
import { testIdentity } from "@destack/object/test";
import { IconLibrary, IconSprite } from "@destack/icon";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { argument, type LocaleTag, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ViewContext } from "../declare/context.ts";
import { useNow } from "./now.ts";
import { mountPackages, usePackage } from "./view.ts";
import { CallError, definePackage } from "@destack/object";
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
import { defineScreen, defineView } from "../declare/view.ts";
import { Outlet } from "../location/index.ts";
import type { JSX } from "../solid/component.ts";
import { renderView, ViewContent } from "./mount.ts";
import { ActionRegistry } from "../page/action.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { TestErrored, TestLoading } from "../test/declared.tsx";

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
    installation: "installation-01996ab0-0000-7000-8000-00000000f001",
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f003",
    address: "@example",
    view: "notes",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    root: "/notes",
    universe: "https://destack.app",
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
        loading: TestLoading,
        error: TestErrored,
        mount: ViewMount.detached({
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

/** Fail as a page part does once the person's session ends. */
function Ended(): never {
    throw CallError.http("UNAUTHORIZED", {
        message: "authentication required: the person's session ended",
    });
}

test("show an ended session in place of the page, in the package's theme", async () => {
    // start from a root without a theme, restoring its style after
    const before = document.documentElement.getAttribute("style");
    document.documentElement.removeAttribute("style");
    onTestFinished(() => {
        // put back the style the root had, else none
        if (before === null) {
            document.documentElement.removeAttribute("style");
        } else {
            document.documentElement.setAttribute("style", before);
        }
    });
    await using simulation = testSimulation();
    const environment = new BrowserSimulation(simulation).environment("view");
    const element = document.createElement("div");
    const dispose = renderView(Ended, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        theme: destackTheme,
        sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        loading: TestLoading,
        error: TestErrored,
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        environment,
    });
    const shown = () => element.querySelector("[role=alert]")?.textContent;

    // expect the error component
    await expect.poll(shown).toBe("UNAUTHORIZED");

    // expect the package's theme on the root, which the failed page never styled
    const root = rootStyle();
    dispose();
    expect(root).toEqual(destackTheme.variables(DEFAULT_DISPLAY));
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
        loading: TestLoading,
        error: TestErrored,
        mount: ViewMount.detached({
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
            loading: TestLoading,
            error: TestErrored,
            mount: ViewMount.detached({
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
        loading: TestLoading,
        error: TestErrored,
        mount: ViewMount.detached({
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

/** Read the root's custom properties and scheme. */
function rootStyle(): Readonly<Record<string, string>> {
    const { style } = document.documentElement;
    const names = Array.from({ length: style.length }, (_, index) => style.item(index));

    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
}

/** Fail as a missing page does. */
function Missing(): JSX.Element {
    throw Failure.error(Failure.http("NOT_FOUND", "page 'x' not found"));
}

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
