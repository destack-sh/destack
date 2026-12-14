import { ViewMount } from "../page/context.ts";
import { principal, through } from "@destack/access";
import { connectBunSqlite } from "@destack/db/bun";
import { t } from "@destack/locale";
import { defineObject, device, field } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest, Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ViewContext } from "../declare/context.ts";
import { defineView } from "../declare/view.ts";
import { ViewServer } from "../static/server.ts";
import { useObject } from "./lookup.ts";

/** The package of the served view. */
const tasks = PackageVersion.parse({
    id: PackageId.parse("package-01a0c80b-614e-739e-a21a-66fd749e17ca"),
    name: "@example/tasks",
    version: "2026.11.0",
});

/** The cards a mention refers to, kept on the rendering device. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`Cards`,
        scope: device,
        storage: "local",
        fields: { title: field.string() },
        access: {
            permissions: { read: through("device", "use"), write: through("device", "use") },
        },
    },
    (method) => ({ create: method.create() }),
    { package: tasks },
);

/** What the host gives the served view: Tasks in Ada's home. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f009",
    space: "space-01996ab0-0000-7000-8000-00000000f005",
    account: "account-01996ab0-0000-7000-8000-00000000f006",
    address: "@example",
    view: "tasks",
    objects: {},
    build: Digest.parse("a".repeat(64)),
    base: "",
    user: { packageId: tasks.id, type: "anonymous", scope: "universe", id: "anonymous" },
    universe: "https://destack.example",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
});

/** Refuse what a render must not reach: another origin or store. */
function unreachable(): never {
    throw new TypeError("a render reaches no origin or store");
}

test("show a mention in a server render", async () => {
    // keep one card on the rendering device
    const environment = testHost();
    const database = await connectBunSqlite(":memory:", DeviceReplica.tables({ card }), {
        environment,
    });
    const caller = principal.device.reference(
        Scope.universe.id,
        Identifier.create("device", environment),
    );
    await DeviceReplica.migrate(database, caller.id, { card });
    const client = await DeviceReplica.open({
        environment,
        database,
        objects: { card },
        scope: caller.id,
        caller,
        device: caller,
        remote: ObjectRemote.local(() => new TypeError("a device's cards call no server")),
    });
    onTestFinished(async () => {
        await client.$close();
        await database.close();
    });
    const { id } = await client.card.create({ title: "Apples" }).predicted;

    // render a view showing the card by its reference
    const Mention = () => {
        const found = useObject(() => ({ ...card.typeReference, scope: caller.id, id }));
        const object = found();

        return object === undefined ? "missing" : schema.string().parse(object.row["title"]);
    };
    const view = defineView(
        {
            name: "tasks",
            title: t`Tasks`,
            objects: [card],
            component: async () => ({ default: Mention }),
        },
        { package: tasks },
    );
    const server = await ViewServer.open(view, { actions: [], icons: [] }, environment, []);
    const response = await server.respond(
        new Request("https://tasks--home--ada.space.example/tasks"),
        { script: "/view.js", stylesheets: [], preloads: [], context: CONTEXT },
        (lifetime) =>
            ViewMount.detached({
                context: CONTEXT,
                clients: () => new Map([[caller.id, client]]),
                signal: lifetime,
                open: unreachable,
            }),
    );
    const html = await response.text();

    // show the card's title, not its waiting state
    expect([html.includes(">Apples<"), html.includes("waiting")]).toEqual([true, false]);
});
