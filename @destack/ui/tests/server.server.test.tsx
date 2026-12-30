import { TelemetryScope } from "@destack/telemetry";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { IconSpriteMarkup } from "@destack/view";
import { principal } from "@destack/access";
import typescript from "@destack/code/grammar/typescript";
import { testSimulation } from "@destack/test/world";
import { afterAll, expect, test, vi } from "@destack/test";
import { BrowserEnvironment } from "@destack/environment/browser";
import { t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { testHost } from "@destack/test/host";
import {
    ActionHost,
    ActionRegistry,
    For,
    type JSX,
    Loading,
    PageRoot,
    renderToString,
    ViewMountContext,
} from "@destack/view";
import { testMount } from "@destack/view/test";
import { defineView } from "@destack/view/declare";
import { ViewServer } from "@destack/view/static";
import { Scenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { CodeBlockContent } from "@destack/ui/code-block";
import { Diff } from "@destack/ui/diff";
import { Icon } from "@destack/ui/icon";
import { PanelContent } from "@destack/ui/panel";
import { Shell, ShellContent, ShellStart } from "@destack/ui/shell";
import { ShellLayout } from "@destack/view/frame/layout";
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
/** The errors of every render, among them Solid's contained SSR boundary diagnostic. */
const error = vi.spyOn(console, "error").mockImplementation(() => {});
afterAll(() => {
    warn.mockRestore();
    error.mockRestore();
});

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
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteMarkup())}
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

test("render shell regions and toaster", async () => {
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
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteMarkup())}
        >
            <Shell layout={ShellLayout.of()} onLayoutChange={() => undefined}>
                <ShellStart>
                    <PanelContent>Notebooks</PanelContent>
                </ShellStart>
                <ShellContent />
                <Toaster />
            </Shell>
        </PageRoot>
    ));

    // the server renders the shown start region with its handle, the content, and an empty stack
    expect(html.replaceAll(CLASS_ATTRIBUTE, "").replaceAll(ICON_BODY, "$1$2")).toBe(
        '<div _hk=0000001800000010040 data-slot="shell">' +
            '<aside _hk=000000180000001004170 data-slot="shell-start"><div _hk=00000018000000100417140 data-slot="panel-content">Notebooks</div>' +
            '<div _hk=00000018000000100417440 data-slot="shell-handle" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize"></div></aside>' +
            '<main _hk=0000001800000010041c0 data-slot="shell-content"></main>' +
            '<section _hk=0000001800000010041o1 aria-label="Notifications" aria-live="polite" aria-relevant="additions text" aria-atomic="false" tabindex="-1" data-slot="toaster" data-position="bottom-right">' +
            '<ol popover="manual" data-slot="toaster-stack" style="--x-height:0px"></ol></section>' +
            '<div _hk=0000001800000010048 data-slot="shell-scrim" aria-hidden="true"></div></div>',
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
                    <Loading fallback={null}>
                        <For each={APP_ICONS}>{(name) => <Icon icon={name} />}</For>
                    </Loading>
                ),
            }),
            render: {
                mode: "static",
                origin: "https://icons.example",
                pages: async () => ({ paths: ["/"] }),
            },
        },
        { package: ICONS_PACKAGE },
    );
    const server = new ViewServer(view, { package: null, actions: [], icons: [] }, testHost());
    const response = await server.respond(
        new Request("https://icons.example/"),
        { script: "/view.js", stylesheets: [], preloads: [] },
        [],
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

    // give the part a mount
    const mount = testMount(null);
    const warned = warn.mock.calls.length;
    const errored = error.mock.calls.length;
    const html = renderToString(() => (
        <PageRoot
            environment={server}
            telemetry={TelemetryScope.of(import.meta.destack.package, server.telemetry)}
            actions={actions}
            sprite={new IconSprite(new IconLibrary([]), new IconSpriteMarkup())}
        >
            {/* Mounted part */}
            <ViewMountContext value={() => mount}>
                {scenario.render?.(Scenario.properties(scenario))}
            </ViewMountContext>
        </PageRoot>
    ));

    // render something without a write or uncontained error, which Solid warns or errors of
    const warnings = warn.mock.calls
        .slice(warned)
        .map(([message]) => String(message).split("\n", 1)[0]);
    const errors = error.mock.calls
        .slice(errored)
        .map(([message]) => String(message).split("\n", 1)[0])
        .filter((line) => line?.startsWith("[SSR_RENDER_ERROR_CONTAINED]") !== true);
    expect({ isEmpty: html === "", warnings, errors }).toEqual({
        isEmpty: false,
        warnings: [],
        errors: [],
    });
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
