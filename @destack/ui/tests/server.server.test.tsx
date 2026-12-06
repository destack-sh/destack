import { principal } from "@destack/access";
import typescript from "@destack/code/grammar/typescript";
import { testSimulation } from "@destack/test/world";
import { afterAll, expect, test, vi } from "@destack/test";
import { BrowserEnvironment } from "@destack/environment/browser";
import { ActionHost, ActionRegistry, type JSX, PageRoot, renderToString } from "@destack/view";
import { Scenario } from "@destack/scenario";
import { Scope } from "@destack/sync";
import { CodeBlockContent } from "@destack/ui/code-block";
import { Diff } from "@destack/ui/diff";
import { Sidebar, SidebarContent, SidebarProvider, SidebarTrigger } from "@destack/ui/sidebar";
import { Toaster } from "@destack/ui/toast";
import { DIRECTORIES } from "./fixture/components.ts";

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

/** The scenarios module of each component, loaded once before the tests run. */
const SCENARIOS: readonly (readonly [string, object])[] = await Promise.all(
    DIRECTORIES.map(
        async (name) => [name, await import(`../src/${name}/${name}.scenario.tsx`)] as const,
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
        <PageRoot environment={server} actions={new ActionRegistry()}>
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
        <PageRoot environment={server} actions={new ActionRegistry()}>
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
        '<div _hk=005040 data-slot="sidebar-wrapper">' +
            '<div _hk=00504240 data-slot="sidebar" id="000" data-open data-variant="sidebar" data-side="left"><div _hk=00504241>' +
            '<div _hk=0050424240 data-slot="sidebar-content">Notebooks</div></div></div>' +
            '<button _hk=00504c50 data-variant="ghost" data-size="default" type="button" aria-label="Toggle sidebar" aria-controls="000" aria-expanded="true" data-slot="sidebar-trigger">' +
            '<svg _hk=00504c52 viewBox="0 0 256 256" fill="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></button>' +
            '<section _hk=00504n1 aria-label="Notifications" aria-live="polite" aria-relevant="additions text" aria-atomic="false" tabindex="-1" data-slot="toaster" data-position="bottom-right">' +
            '<ol popover="manual" data-slot="toaster-stack" style="--x-height:0px"></ol></section></div>',
    );
});

test("render every scenario to strings", async () => {
    // render the scenarios of each component the package exports on a server's environment
    await using simulation = testSimulation();
    const server = BrowserEnvironment.server(
        simulation.environment("server"),
        "https://example.test/",
    );
    const rendered = new Set<string>();
    const failures: string[] = [];
    for (const [name, scenarios] of SCENARIOS) {
        for (const [exported, scenario] of Object.entries(scenarios)) {
            // skip the module URL the server compile adds to component modules
            if (!isRendering(scenario) || scenario.render === undefined) {
                continue;
            }

            // render the scenario on a page for a person, recording an empty result, an error or a warning
            const actions = new ActionRegistry();
            actions.attach({
                clients: new Map(),
                open: ActionHost.closed,
                scope: SPACE,
                person: PERSON,
            });
            const warned = warn.mock.calls.length;
            try {
                const html = renderToString(() => (
                    <PageRoot environment={server} actions={actions}>
                        {scenario.render?.(Scenario.properties(scenario))}
                    </PageRoot>
                ));
                if (html === "") {
                    failures.push(`${exported}: empty`);
                }
            } catch (error) {
                failures.push(
                    `${exported}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
                );
            }
            for (const [message] of warn.mock.calls.slice(warned)) {
                failures.push(`${exported}: ${String(message).split("\n", 1)[0]}`);
            }
            rendered.add(name);
        }
    }

    // render every scenario without a write, which Solid warns of, and at least one of each component
    expect([failures, [...rendered]]).toEqual([[], DIRECTORIES]);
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
