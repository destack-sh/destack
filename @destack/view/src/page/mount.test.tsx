import { ViewMount } from "./context.ts";
import { testIdentity } from "@destack/object/test";
import { IconLibrary } from "@destack/icon";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { argument, type LocaleTag, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import type { ViewContext } from "../declare/context.ts";
import { renderView } from "./mount.ts";
import { useNow } from "./now.ts";
import { mountPackages, usePackage } from "./view.ts";
import { definePackage } from "@destack/object";
import { defineObject, method } from "@destack/object";
import { none } from "@destack/access";
import { PackageVersion } from "@destack/package";
import { Digest, schema } from "@destack/schema";
import { createSignal } from "solid-js";
import { Errored } from "../solid/flow.ts";
import { useLocale } from "./locale.ts";
import type { Catalog } from "@destack/locale";
import { changed } from "../test/dom.ts";
import { ActionRegistry } from "../page/action.ts";

/** A page origin that calls nothing, as a test page has none. */
function noOrigin(path: string): never {
    throw new TypeError(`a test page reaches no '${path}'`);
}

/** Refuse a connection the test's view makes to its page's origin. */
function noConnect(path: string): never {
    throw new TypeError(`the test view connects to no path, yet connected to '${path}'`);
}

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

/** What a host gives a view mounted in a test, before setting the person's locale. */
const CONTEXT: ViewContext = {
    installation: "installation-notes",
    space: "space-personal",
    account: "account-florian",
    address: "@example",
    view: "notes",
    objects: {},
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    universe: "https://destack.app",
    catalogs: [],
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
};

/** The message the status shows. */
const SAVED = t`Saved ${"3"} notes`;

/** The catalogs of this package: its German translation of the status. */
const CATALOGS: readonly Catalog[] = [
    { package: SAVED.package, locale: "de", messages: { [SAVED.id]: "{$p0} Notizen gespeichert" } },
];

/** Show the mounted view's locale and one message rendered in it. */
function Status() {
    const locale = useLocale();

    return <p>{`${locale.tag}: ${locale.render(SAVED)}`}</p>;
}

/** Render the status into a detached element in a language and read its text. */
function readText(locale: LocaleTag, environment: BrowserEnvironment): string {
    const element = document.createElement("div");
    const dispose = renderView(Status, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        components: () => [],
        icons: new IconLibrary([]),
        mount: {
            describe: ViewMount.refuse,
            lifts: ViewMount.unlifted,
            context: CONTEXT,
            signal: new AbortController().signal,
            clients: () => new Map(),
            packages: new Map(),
            open: noSpace,
            origin: noOrigin,
            connect: noConnect,
            host: null,
            attach: null,
        },
        localization: Localization.of(locale, CATALOGS),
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
        title: t`${plural(argument("count"), { one: "Tally", other: "Tallies" })}`,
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
    const [notes, setNotes] = createSignal<number>();
    void usePackage(counter)()
        .tally.count({})
        .then((answer) => setNotes(answer.notes));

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
        components: () => [],
        icons: new IconLibrary([]),
        mount: {
            describe: ViewMount.refuse,
            lifts: ViewMount.unlifted,
            context: CONTEXT,
            signal: new AbortController().signal,
            clients: () => new Map(),
            packages,
            open: noSpace,
            origin: noOrigin,
            connect: noConnect,
            host: null,
            attach: null,
        },
        localization: Localization.of(SOURCE_LOCALE, []),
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
            components: () => [],
            icons: new IconLibrary([]),
            mount: {
                describe: ViewMount.refuse,
                lifts: ViewMount.unlifted,
                context: CONTEXT,
                signal: new AbortController().signal,
                clients: () => new Map(),
                packages: new Map(),
                open: noSpace,
                origin: noOrigin,
                connect: noConnect,
                host: null,
                attach: null,
            },
            localization: Localization.of(SOURCE_LOCALE, []),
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
        components: () => [],
        icons: new IconLibrary([]),
        mount: {
            describe: ViewMount.refuse,
            lifts: ViewMount.unlifted,
            context: CONTEXT,
            signal: new AbortController().signal,
            clients: () => new Map(),
            packages: new Map(),
            open: noSpace,
            origin: noOrigin,
            connect: noConnect,
            host: null,
            attach: null,
        },
        localization: Localization.of(SOURCE_LOCALE, []),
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
