import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { defineObject, field, ObjectConnectionState } from "@destack/object";
import { ObjectRemote, type ObjectReplica, Observable } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Identifier, schema } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { destackTheme } from "@destack/theme/declare";
import { defineRoute, defineView } from "../declare/view.ts";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { ViewMount } from "../page/context.ts";
import { renderView } from "../page/mount.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { testWorld } from "../test/browser.ts";
import { testMount } from "../test/frame.ts";
import { Outlet } from "./outlet.tsx";

/** A plan with a title and a key, which its owner reads and writes. */
const plan = defineObject(
    {
        name: "plan",
        plural: "plans",
        title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
        scope: space,
        key: { on: "key" },
        fields: {
            owner: field.reference(principal.user).caller(),
            title: field.string(),
            key: field.string(schema.string().regex(/^[A-Z]+$/u)).optional(),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
            reserved: ["read", "write"],
        },
    },
    (method) => ({
        get: method.get(),
        list: method.list(),
        create: method.create(),
        update: method.update({ permission: "write", fields: ["title", "key"] }),
    }),
);

/** The view showing one plan. */
const plans = defineView({
    name: "plans",
    title: t`Plans`,
    objects: [plan],
    routes: [
        defineRoute("/plans/:plan", {
            parameters: { plan },
            component: async () => ({
                default: (properties: {
                    readonly parameters: { readonly plan: { readonly id: string } };
                }) => <p>{properties.parameters.plan.id}</p>,
            }),
        }),
    ],
    component: async () => ({ default: () => <Outlet view={plans} /> }),
});

/** Open a plan on the device by the address a test writes from it. */
async function openPlan(addressOf: (id: string) => string) {
    // store a plan on the device
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const { context } = testMount(null);
    const spaceId = schema.identifier("space").parse(context.space);
    const storage = await TestDatabase.create(DeviceReplica.tables({ plan }), { environment });
    await DeviceReplica.migrate(storage.database, spaceId, { plan });
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: { plan },
        scope: spaceId,
        caller: context.user,
        remote: {
            ...ObjectRemote.unanswered(),
            connection: new Observable(ObjectConnectionState.online),
        },
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    const created = await client.plan.create({ title: "One home" }).predicted;

    // find no plan by a key, which the home knows as a former one
    vi.spyOn(client.$source, "find").mockResolvedValue([]);
    const ask = vi.spyOn(client, "$ask").mockResolvedValue(created);

    // open its address
    await plans.preload();
    const url = (path: string) =>
        new URL(`${context.root}${path}`, tab.navigation.currentEntry.url).href;
    tab.navigation.navigate(url(`/plans/${addressOf(created.id)}`), { history: "replace" });
    const closing = new AbortController();
    onTestFinished(() => closing.abort());
    const clients = new Map<string, ObjectReplica>([[spaceId, client]]);
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Outlet view={plans} />, element, {
            package: import.meta.destack.package,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context,
                clients: () => clients,
                signal: closing.signal,
                open: ActionHost.closed,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    await expect.poll(() => element.textContent).toBe(created.id);

    return { client, created, ask, tab, url, compact: Identifier.compact(created.id) };
}

test("replace a former address", async () => {
    // open a plan by its whole identifier, and expect its title in the same entry
    const { client, created, tab, url, compact } = await openPlan((id) => id);
    const { key, index } = tab.navigation.currentEntry;
    const shown = () => tab.navigation.currentEntry.url;
    await expect.poll(shown).toBe(url(`/plans/one-home-${compact}`));
    expect(tab.navigation.currentEntry.index).toBe(index);

    // leave the address while the title changes
    await client.plan.update({ id: created.id, title: "Two homes" }).predicted;
    expect(shown()).toBe(url(`/plans/one-home-${compact}`));

    // write the new title once the former address opens again
    tab.navigation.navigate(url(`/plans/one-home-${compact}`), { history: "push" });
    await expect.poll(shown).toBe(url(`/plans/two-homes-${compact}`));
    expect(tab.navigation.currentEntry.key).not.toBe(key);
});

test("read a former key at the home", async () => {
    // open a plan by a key the device lacks
    const { ask, created, tab, url, compact } = await openPlan(() => "former");
    await expect
        .poll(() => tab.navigation.currentEntry.url)
        .toBe(url(`/plans/one-home-${compact}`));

    // expect one question to the home
    expect(ask.mock.calls.map(([type, name, input]) => [type.name, name, input])).toEqual([
        ["plan", "get", { id: "FORMER", spaceId: created.scope }],
    ]);
});
