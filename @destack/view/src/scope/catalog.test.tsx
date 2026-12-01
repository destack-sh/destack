import { testWorld } from "../test/browser.ts";
import { principal, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { defineObject, field, objectView, presentable } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { ObjectClient } from "@destack/object/device";
import { Digest, schema } from "@destack/schema";
import { deviceSetting, setting } from "@destack/setting/object";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import type {} from "@destack/package/import-meta";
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

/** Cards of a space by state, declaring a view of the open ones. */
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
    ],
});

/** List a catalog's views as name, layout and groups, arranging the open one on a press. */
function Views() {
    const catalog = new ViewCatalog(card);
    const describe = () =>
        catalog
            .views()
            .map((view) => `${view.name}:${view.layout.kind}:${view.groupBy ?? ""}`)
            .join(" ");

    return (
        <>
            <output>{describe()}</output>
            <button
                type="button"
                onClick={() => catalog.arrange("open", { layout: { kind: "list" } })}
            >
                List
            </button>
        </>
    );
}

test("list a type's views with saved ones in place of declared ones, each as the person arranged it", async () => {
    // keep the space's cards and views, and the person's settings, offline
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const space = await openClient(environment, { card, objectView }, SPACE_ID);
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
                    view: "cards",
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    universe: "https://destack.app",
                    registry:
                        "https://destack.app/.npm/universe-01996ab0-0000-7000-8000-000000000000",
                    catalogs: [],
                    user: USER,
                },
                signal: new AbortController().signal,
                clients: () =>
                    new Map<string, ObjectClient>([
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
            },
            localization: Localization.of(SOURCE_LOCALE, []),
            environment: tab,
        }),
    );
    const output = () => element.querySelector("output")?.textContent;
    await changed(element, () => (output() ?? "") !== "", RENDER_MILLISECONDS);
    const declared = output();

    // save the open view as a board by state, then show it as a list for the person
    await space.mutate(objectView).create({
        ...card.typeReference,
        name: "open",
        view: { title: t`Open`, layout: { kind: "board" }, groupBy: "state" },
    }).predicted;
    await changed(element, () => output() !== declared, RENDER_MILLISECONDS);
    const saved = output();
    element.querySelector("button")?.click();
    await changed(element, () => output() !== saved, RENDER_MILLISECONDS);

    // list the declared view, the saved board in its place, and the person's list of it
    expect([declared, saved, output()]).toEqual([
        "open:list:",
        "open:board:state",
        "open:list:state",
    ]);
});

/** Open a scope's objects offline, as a view's page keeps them, predicting every change locally. */
async function openClient<
    const Objects extends Readonly<
        Record<string, typeof card | typeof objectView | typeof setting | typeof deviceSetting>
    >,
>(
    environment: ReturnType<ReturnType<typeof testWorld>["simulation"]["environment"]>,
    objects: Objects,
    scope: string,
): Promise<ObjectClient<Objects>> {
    const storage = await TestDatabase.create(ObjectClient.tables(objects), { environment });
    const client = await ObjectClient.open({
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
        await client.close();
        await storage.close();
    });

    // record the scope, so the person's chain holds the values they place in it
    await new TestAccess(storage.database, environment).replicateScope(
        scope === USER.id ? USER : principal.space.reference(Scope.universe.id, scope),
        scope === USER.id ? principal.user : principal.space,
    );

    return client;
}
