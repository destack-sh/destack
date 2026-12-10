import { ViewMount } from "../page/context.ts";
import { ANONYMOUS, principal } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { t } from "@destack/locale";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import type { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { objectViews } from "../setting/view.ts";
import { ViewServer } from "../static/server.ts";
import { useSetting } from "./scope.ts";

/** The package of the served view. */
const tasks = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/tasks",
    version: "2026.11.0",
});

/** The person the view renders for. */
const ADA = "user-01a0c80b-614e-739e-a21a-66fd749e17cb";

/** What the host gives the served view: Tasks in Ada's home, for Ada. */
const CONTEXT: ViewContext = {
    installation: "installation-01a0c80b-614e-739e-a21a-66fd749e17cc",
    space: "space-01a0c80b-614e-739e-a21a-66fd749e17cd",
    account: "account-ada",
    address: "@example",
    view: "tasks",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: { packageId: tasks.id, type: "user", scope: Scope.universe.id, id: ADA },
    universe: "https://destack.example",
    catalogs: [],
};

/** Show how many views the person arranged. */
function Arranged(): string {
    const [views] = useSetting(objectViews);

    return `arranged ${Object.keys(views() ?? {}).length}`;
}

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}

test("end a server render reading a setting", async () => {
    // hold Ada's settings in a replica of her scope
    const environment = testHost();
    const objects = { setting };
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
        environment,
    });
    const caller = principal.user.reference(Scope.universe.id, ADA);
    const client = await DeviceReplica.open({
        environment,
        database,
        objects,
        scope: ADA,
        caller,
        remote: ObjectRemote.local(() => new TypeError("Ada's settings call no server")),
    });
    onTestFinished(async () => {
        await client.$close();
        await database.close();
    });

    // render a view showing how many views Ada arranged
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [setting],
            component: async () => ({ default: Arranged }),
        },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        (lifetime) => ({
            describe: ViewMount.refuse,
            lifts: ViewMount.unlifted,
            context: CONTEXT,
            signal: lifetime,
            clients: () => new Map([[ADA, client]]),
            open: unreachable,
            packages: new Map(),
            origin: unreachable,
            connect: unreachable,
            host: null,
            attach: null,
        }),
    );
    const html = await response.text();

    // end the render with the setting's default, before its deadline refuses it
    expect([html.includes(">arranged 0<"), html.includes("unavailable")]).toEqual([true, false]);
});

test("end a visitor's server render with a user setting's default", async () => {
    // render the view for an anonymous visitor, who opens no replica
    const environment = testHost();
    const visitor = { ...CONTEXT, user: ANONYMOUS };
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [setting],
            component: async () => ({ default: Arranged }),
        },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: visitor },
        (lifetime) => ({
            describe: ViewMount.refuse,
            lifts: ViewMount.unlifted,
            context: visitor,
            signal: lifetime,
            clients: () => new Map(),
            open: unreachable,
            packages: new Map(),
            origin: unreachable,
            connect: unreachable,
            host: null,
            attach: null,
        }),
    );
    const html = await response.text();

    // show the setting's default, with no refusal
    expect([html.includes(">arranged 0<"), html.includes("unavailable")]).toEqual([true, false]);
});
