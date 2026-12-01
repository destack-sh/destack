import { expect, onTestFinished, test, vi } from "@destack/test";
import type { Environment } from "@destack/environment";
import { SimulatedClock } from "@destack/environment/simulation";
import { testHost } from "@destack/test/host";
import { t } from "@destack/locale";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest, present } from "@destack/schema";
import type { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { none } from "@destack/access";
import { defineObject, field, ObjectType } from "@destack/object";
import { useQuery } from "../scope/index.ts";
import { connectBunSqlite } from "@destack/db/bun";
import { type ObjectNode, ObjectConnection } from "@destack/object/client";
import { ObjectClient } from "@destack/object/device";
import { ViewServer } from "./server.ts";

/** The package of the served view. */
const tasks = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/tasks",
    version: "2026.11.0",
});

/** The cards the served view lists. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`Cards`,
        fields: { title: field.string() },
        access: { permissions: { read: none() } },
    },
    () => ({}),
    { package: tasks },
);

/** What the host gives the served view: Tasks in Ada's home, for an anonymous visitor. */
const CONTEXT: ViewContext = {
    installation: "installation-tasks",
    space: "space-home",
    account: "account-ada",
    view: "tasks",
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: { packageId: tasks.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    registry: "https://destack.example/.npm/universe-01996ab0-0000-7000-8000-000000000000",
    catalogs: [],
};

test("prerender a hovered link to another origin of the page's site, as another installation", async () => {
    // serve a page of Tasks
    const view = defineView(
        { name: "tasks", title: t`Tasks`, component: async () => ({ default: () => "Tasks" }) },
        { package: tasks },
    );
    const server = await ViewServer.open(view, {}, testHost());
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        null,
    );

    // read the speculation rule the page's head links: links below the page's domain, but its own origin's
    const html = await response.text();
    const rules = /<script type="speculationrules">(.*?)<\/script>/u.exec(html)?.[1];
    expect(JSON.parse(present(rules, "the page's speculation rules"))).toEqual({
        prerender: [
            {
                source: "document",
                where: {
                    and: [
                        { href_matches: "https://*.space.example/*" },
                        { not: { href_matches: "/*" } },
                    ],
                },
                eagerness: "moderate",
            },
        ],
    });
});

test("end a page and report its failure when a scope it queries refuses to open", async () => {
    // render cards of a scope that refuses to open
    const reported = captureReports();
    const refused = new TypeError("scope 'space-home' is unreachable");
    const failing: Promise<never> = Promise.reject(refused);
    failing.catch(() => undefined);
    const response = await renderCards(testHost(), () => failing);
    const html = await response.text();

    // expect the page ended and the refusal reported
    expect([html.endsWith("</html>"), reported]).toEqual([true, [refused]]);
});

test("fail a page at its render's deadline when a scope it queries never opens", async () => {
    // render cards of a scope that never opens, on a clock the test moves
    const reported = captureReports();
    const clock = new SimulatedClock(0);
    const opening = Promise.withResolvers<never>();
    const response = await renderCards({ ...testHost(), clock }, () => opening.promise);

    // pass the deadline after the shell streamed: the page ends, and the render is reported
    clock.advance(5000);
    const html = await response.text();
    expect([html.endsWith("</html>"), reported.map(String)]).toEqual([
        true,
        ["FamilyError: render of view 'tasks' is unavailable: it has not ended within 5000 ms"],
    ]);
});

test("name a query still waiting for its rows at its render's deadline", async () => {
    // open the scope on a client whose store never answers, so its rows never come
    const reported = captureReports();
    const clock = new SimulatedClock(0);
    const environment = { ...testHost(), clock };
    const objects = ObjectType.keyed([card]);
    const database = await connectBunSqlite(":memory:", ObjectClient.tables(objects), {
        environment,
    });
    const remote = ObjectConnection.open({
        scope: CONTEXT.space,
        locate: () => Promise.withResolvers<string>().promise,
        environment,
    });
    await using opened = new AsyncDisposableStack();
    const client = await ObjectClient.start(
        { database, objects, scope: CONTEXT.space, caller: CONTEXT.user, environment, remote },
        opened,
    );
    const response = await renderCards(environment, () => Promise.resolve(client));

    // pass the deadline: the query is refused, then the page ends
    clock.advance(5000);
    await response.text();
    expect(reported.map(String)).toEqual([
        "FamilyError: render of view 'tasks' is unavailable: it has not ended within 5000 ms",
        "FamilyError: render of view 'tasks' is unavailable: its query of 'card' in scope 'space-home' is still at step 'read access' after 5000 ms",
    ]);
});

/** Collect what the code under test reports instead of failing the run with it. */
function captureReports(): unknown[] {
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => report.mockRestore());

    return reported;
}

/** Render a page listing cards, its scopes opened by a function, once its shell streamed. */
async function renderCards(
    environment: Environment,
    open: (scope: string) => Promise<ObjectNode>,
): Promise<Response> {
    // declare a view listing cards
    const Cards = () => {
        const cards = useQuery({ card }, (query) => query.card.findMany({}));

        return `${cards().length} cards`;
    };
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [card],
            component: async () => ({ default: Cards }),
        },
        { package: tasks },
    );

    // render it under a mount reaching nothing but the given scopes
    const server = await ViewServer.open(view, {}, environment);
    const mount = (lifetime: AbortSignal) => ({
        context: CONTEXT,
        signal: lifetime,
        clients: () => new Map(),
        open,
        packages: new Map(),
        origin: unreachable,
        connect: unreachable,
    });

    return await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        mount,
    );
}

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}
