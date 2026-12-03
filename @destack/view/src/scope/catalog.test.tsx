import { testWorld } from "../test/browser.ts";
import { principal, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import {
    customizable,
    defineObject,
    type Field,
    field,
    objectView,
    presentable,
    property,
} from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import type { ObjectReplica } from "@destack/object/client";
import { Digest, schema } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { ActionRegistry } from "../page/action.ts";
import { renderView } from "../page/mount.ts";
import { changed } from "../test/dom.ts";
import { ViewCatalog } from "./index.ts";

/** The longest a test waits for a render, far above the few microtasks a local resource takes. */
const RENDER_MILLISECONDS = 2000;

/** The space the cards and their saved views live in. */
const SPACE_ID = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000011");

/** The person the page is for. */
const USER = principal.user.reference(
    Scope.universe.id,
    "user-01996ab0-0000-7000-8000-000000000012",
);

/** Cards of a space by state, declaring a view of the open ones, taking the space's properties. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "Card", other: "Cards" })}`,
    scope: [principal.space],
    fields: { title: field.string(), state: field.enum(["open", "done"]).default("open") },
    access: { permissions: { read: through("scope", "read") } },
    traits: [
        presentable({
            views: [
                {
                    name: "open",
                    title: t`Open`,
                    where: { state: "open" },
                    layout: { kind: "list" },
                },
            ],
        }),
        customizable(),
    ],
});

/** List fields as name and type. */
function described(fields: Readonly<Record<string, Field>>): string {
    return Object.entries(fields)
        .map(([name, each]) => `${name}:${each.type}`)
        .join(" ");
}

/** List a catalog's views as name, layout and groups, and its properties, arranging on a press. */
function Views() {
    const catalog = new ViewCatalog(card);
    const describe = () =>
        catalog
            .views()
            .map((view) => `${view.name}:${view.layout.kind}:${view.groupBy ?? ""}`)
            .join(" ");
    const properties = () => `${described(catalog.properties())} | ${described(catalog.active())}`;

    return (
        <>
            <output>{describe()}</output>
            <data>{properties()}</data>
            <button
                type="button"
                onClick={() => void catalog.arrange("open", { layout: { kind: "list" } })}
            >
                List
            </button>
        </>
    );
}

test("list saved and declared views", async () => {
    // keep the space's cards and views, and the person's settings, offline
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, objectView, property }, SPACE_ID);
    const person = await openClient(environment, { setting, deviceSetting }, USER.id);

    // show the declared and derived views
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Views />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            mount: {
                context: {
                    installation: "installation-01996ab0-0000-7000-8000-000000000013",
                    space: SPACE_ID,
                    account: "account-01996ab0-0000-7000-8000-000000000014",
                    address: "@example",
                    view: "cards",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    universe: "https://destack.app",
                    catalogs: [],
                    user: USER,
                },
                signal: new AbortController().signal,
                clients: () =>
                    new Map<string, ObjectReplica>([
                        [SPACE_ID, space],
                        [USER.id, person],
                    ]),
                packages: new Map(),
                open: (scope) => {
                    throw new TypeError(`a test page opens no '${scope}'`);
                },
                origin: (path) => {
                    throw new TypeError(`a test page reaches no '${path}'`);
                },
                connect: (path) => {
                    throw new TypeError(`the test view connects to no '${path}'`);
                },
                instruments: null,
            },
            localization: Localization.of(SOURCE_LOCALE, []),
            environment: tab,
        }),
    );
    const output = () => element.querySelector("output")?.textContent;
    await changed(element, () => (output() ?? "") !== "", RENDER_MILLISECONDS);
    const declared = output();

    // save the open view as a board by state, then show it as a list for the person
    await space.objectView.create({
        of: card.typeReference,
        name: "open",
        view: { title: t`Open`, layout: { kind: "board" }, groupBy: "state" },
    }).predicted;
    await changed(element, () => output() !== declared, RENDER_MILLISECONDS);
    const saved = output();
    element.querySelector("button")?.click();
    await changed(element, () => output() !== saved, RENDER_MILLISECONDS);

    // define a priority property of cards, which the catalog follows live
    const listed = output();
    const data = () => element.querySelector("data")?.textContent;
    const priority = await space.property.create({
        of: card.typeReference,
        key: "priority",
        name: "Priority",
        field: [{ builder: "enum", arguments: [["high", "low"]] }],
    }).predicted;
    await changed(element, () => (data() ?? " | ") !== " | ", RENDER_MILLISECONDS);
    const defined = data();

    // archive it: saved views still read it, new offers leave it out
    await space.property.archive({ id: priority.id }).predicted;
    await changed(element, () => data() !== defined, RENDER_MILLISECONDS);

    // list the declared view, the saved board in its place, the person's list of it, and the property
    expect([declared, saved, listed, defined, data()]).toEqual([
        "open:list:",
        "open:board:state",
        "open:list:state",
        "properties.priority:enum | properties.priority:enum",
        "properties.priority:enum | ",
    ]);
});

/** Open a scope's objects offline, as a view's page keeps them, predicting every change locally. */
async function openClient<
    const Objects extends Readonly<
        Record<
            string,
            | typeof card
            | typeof objectView
            | typeof property
            | typeof setting
            | typeof deviceSetting
        >
    >,
>(
    environment: ReturnType<ReturnType<typeof testWorld>["simulation"]["environment"]>,
    objects: Objects,
    scope: string,
): Promise<DeviceReplica<Objects>> {
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope,
        caller: USER,
        device: principal.device.reference(
            Scope.universe.id,
            "device-01996ab0-0000-7000-8000-000000000015",
        ),
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // record the scope, so the person's chain holds the values they place in it
    await new TestAccess(storage.database, environment).replicateScope(
        scope === USER.id ? USER : principal.space.reference(Scope.universe.id, scope),
        scope === USER.id ? principal.user : principal.space,
    );

    return client;
}
