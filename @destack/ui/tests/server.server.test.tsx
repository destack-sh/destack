import { TelemetryScope } from "@destack/telemetry";
import { IconLibrary, IconSprite } from "@destack/icon";
import { IconSpriteStream } from "@destack/view";
import { principal } from "@destack/access";
import typescript from "@destack/code/grammar/typescript";
import { testSimulation } from "@destack/test/world";
import { afterAll, expect, test, vi } from "@destack/test";
import { BrowserEnvironment } from "@destack/environment/browser";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { testHost } from "@destack/test/host";
import {
    ActionHost,
    ActionRegistry,
    For,
    type JSX,
    Loading,
    PageRoot,
    renderToString,
} from "@destack/view";
import { defineView, ViewContext } from "@destack/view/declare";
import { ViewServer } from "@destack/view/static";
import { Scenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { CodeBlockContent } from "@destack/ui/code-block";
import { Diff } from "@destack/ui/diff";
import { Icon } from "@destack/ui/icon";
import { Sidebar, SidebarContent, SidebarProvider, SidebarTrigger } from "@destack/ui/sidebar";
import { Toaster } from "@destack/ui/toast";
import { DIRECTORIES } from "./fixture/components.ts";
import { isRepeat } from "./fixture/scenarios.ts";

/** The class attributes StyleX writes, whose names hash the styles. */
const CLASS_ATTRIBUTE = / class="[^"]*"/gu;

/** The bodies of inline icons. */
const ICON_BODY = /(<svg[^>]*>).*?(<\/svg>)/gu;

/** The space the scenarios' page is in. */
const SPACE = "space-01996ab0-0000-7000-8000-000000000001";

/** The person at the scenarios' page. */
const PERSON = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000002",
);

/** The package of the served icons. */
const ICONS_PACKAGE = PackageVersion.parse({
    id: "package-01a0c80b-614e-739e-a21a-66fd749e17cc",
    name: "@example/icons",
    version: "2026.12.0",
});

/** What the host gives the served icons. */
const ICONS_CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f00d",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "icons",
    objects: {},
    build: Digest.parse("c".repeat(64)),
    base: "",
    user: { packageId: ICONS_PACKAGE.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** The icons of a space's apps. */
const APP_ICONS = [
    "house",
    "plug-zap",
    "message-circle",
    "bell",
    "activity",
    "git-branch",
    "messages-square",
    "vault",
    "list-checks",
] as const;

/** The scenarios module of each component, loaded once before the tests run. */
const SCENARIOS: readonly (readonly [string, object])[] = await Promise.all(
    DIRECTORIES.map(
        async (name) => [name, await import(`../src/${name}/${name}.scenario.tsx`)] as const,
    ),
);

/** Each scenario that renders on its own, by export, with its component's directory. */
const RENDERED = SCENARIOS.flatMap(([directory, scenarios]) =>
    Object.entries(scenarios).flatMap(([exported, scenario]) =>
        // skip the module URL the server compile adds, and a scenario repeating its start's render
        isRendering(scenario) && scenario.render !== undefined && !isRepeat(scenario)
            ? [[exported, scenario, directory] as const]
            : [],
    ),
);

/** The warnings of every render, among them Solid's one warning of a server write per process. */
const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
afterAll(() => warn.mockRestore());

test("render long code to strings", async () => {
    // render more lines than come near a screen, far past what is parsed at once
    await using simulation = testSimulation();
    const server = BrowserEnvironment.server(
        simulation.environment("server"),
        "https://example.test/",
    );
    const lines = Array.from(
        { length: 200 },
        (_, line) => `const value${String(line)} = 1; // ${"x".repeat(500)}\n`,
    );
    const after = lines.map((line) => line.replace("const", "let"));
    const html = renderToString(() => (
        <PageRoot
            environment={server}
            telemetry={TelemetryScope.of(import.meta.destack.package, server.telemetry)}
            actions={new ActionRegistry()}
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteStream())}
        >
            <CodeBlockContent code={lines.join("")} grammar={typescript} />
            <Diff
                aria-label="Values"
                before={lines.join("")}
                after={after.join("")}
                grammar={typescript}
            />
        </PageRoot>
    ));
    const count = (pattern: RegExp): number => [...html.matchAll(pattern)].length;

    // each line of the code and both lines of each change have a colored semicolon
    expect({
        lines: count(/data-slot="code-block-line"/gu),
        rows: count(/data-kind="(?:added|removed)"/gu),
        marks: count(/data-token="punctuation"/gu),
    }).toEqual({ lines: 200, rows: 400, marks: 600 });
});

test("render sidebar and toaster", async () => {
    // render on a server's environment in a world of its own
    await using simulation = testSimulation();
    const server = BrowserEnvironment.server(
        simulation.environment("server"),
        "https://example.test/",
    );
    const html = renderToString(() => (
        <PageRoot
            environment={server}
            telemetry={TelemetryScope.of(import.meta.destack.package, server.telemetry)}
            actions={new ActionRegistry()}
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteStream())}
        >
            <SidebarProvider>
                <Sidebar>
                    <SidebarContent>Notebooks</SidebarContent>
                </Sidebar>
                <SidebarTrigger />
                <Toaster />
            </SidebarProvider>
        </PageRoot>
    ));

    // the server renders the defaults with their hydration keys: an expanded sidebar on a wide screen and an empty stack
    expect(html.replaceAll(CLASS_ATTRIBUTE, "").replaceAll(ICON_BODY, "$1$2")).toBe(
        '<div _hk=00005040 data-slot="sidebar-wrapper">' +
            '<div _hk=0000504240 data-slot="sidebar" id="00000" data-open data-variant="sidebar" data-side="left"><div _hk=0000504241>' +
            '<div _hk=000050424240 data-slot="sidebar-content">Notebooks</div></div></div>' +
            '<button _hk=0000504b50 data-variant="ghost" data-size="default" type="button" aria-label="Toggle sidebar" aria-controls="00000" aria-expanded="true" data-slot="sidebar-trigger">' +
            '<svg _hk=0000504b570 viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></button>' +
            '<section _hk=0000504m1 aria-label="Notifications" aria-live="polite" aria-relevant="additions text" aria-atomic="false" tabindex="-1" data-slot="toaster" data-position="bottom-right">' +
            '<ol popover="manual" data-slot="toaster-stack" style="--x-height:0px"></ol></section></div>',
    );
});

test("render named icons from the page's sprite", async () => {
    // serve a page of named icons
    const view = defineView(
        {
            name: "icons",
            title: t`Icons`,
            component: async () => ({
                default: () => (
                    <Loading>
                        <For each={APP_ICONS}>{(name) => <Icon icon={name} />}</For>
                    </Loading>
                ),
            }),
        },
        { package: ICONS_PACKAGE },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, testHost(), []);
    const response = await server.respond(
        new Request("https://icons--home--ada.space.example/icons"),
        { script: "/view.js", stylesheets: [], preloads: [], context: ICONS_CONTEXT },
        null,
    );

    // draw each icon from its symbol, which the page holds once
    const html = await response.text();
    const icons = [...html.matchAll(/<svg[^>]*data-slot="icon"[^>]*>(.*?)<\/svg>/gu)];
    const symbols = [...html.matchAll(/<symbol id="([^"]+)"/gu)];
    expect({
        icons: icons.map(([, body]) => body),
        symbols: symbols.map(([, id]) => id),
    }).toEqual({
        icons: APP_ICONS.map((name) => `<use href="#icon-${name}"></use>`),
        symbols: APP_ICONS.map((name) => `icon-${name}`),
    });
});

test.each(RENDERED)("render %s to a string", async (_exported, scenario) => {
    // render the scenario on a server's page for a person
    await using simulation = testSimulation();
    const server = BrowserEnvironment.server(
        simulation.environment("server"),
        "https://example.test/",
    );
    const actions = new ActionRegistry();
    actions.attach(
        {
            clients: new Map(),
            open: ActionHost.closed,
            scope: SPACE,
            person: PERSON,
            installation: "installation-1",
        },
        new AbortController().signal,
    );
    const warned = warn.mock.calls.length;
    const html = renderToString(() => (
        <PageRoot
            environment={server}
            telemetry={TelemetryScope.of(import.meta.destack.package, server.telemetry)}
            actions={actions}
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteStream())}
        >
            {scenario.render?.(Scenario.properties(scenario))}
        </PageRoot>
    ));

    // render something without a write, which Solid warns of
    const warnings = warn.mock.calls
        .slice(warned)
        .map(([message]) => String(message).split("\n", 1)[0]);
    expect({ isEmpty: html === "", warnings }).toEqual({ isEmpty: false, warnings: [] });
});

test("render a scenario of every component to strings", () => {
    // render at least one scenario of each component the package exports
    expect([...new Set(RENDERED.map(([, , directory]) => directory))]).toEqual(DIRECTORIES);
});

/** Report whether an export is a scenario, which renders an element. */
function isRendering(
    value: unknown,
): value is Scenario<unknown, unknown, unknown, unknown, JSX.Element> {
    return (
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "scenario" &&
        "render" in value
    );
}
