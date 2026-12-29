import { principal, relation } from "@destack/access";
import { space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import {
    defineObject,
    favorite,
    field,
    nested,
    ObjectConnectionState,
    Place,
    presentable,
    toggleFavorite,
} from "@destack/object";
import { ObjectRemote, type ObjectReplica, Observable } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { destackTheme } from "@destack/theme/declare";
import { defineView } from "../declare/view.ts";
import { ActionRegistry } from "../page/action.ts";
import { renderView } from "../page/mount.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { testWorld } from "../test/browser.ts";
import { testMount } from "../test/frame.ts";
import { useFavoriteToggle } from "./favorite.ts";

/** A letter, which has a title of its own. */
const letter = defineObject({
    name: "letter",
    plural: "letters",
    title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller(), title: field.string() },
    access: { permissions: { read: relation("owner") } },
    traits: [presentable({ title: "title" })],
});

/** A stamp, which has the title of the letter it is on. */
const stamp = defineObject({
    name: "stamp",
    plural: "stamps",
    title: t`${plural(argument("count"), { one: "stamp", other: "stamps" })}`,
    scope: space,
    fields: { owner: field.reference(principal.user).caller() },
    access: { permissions: { read: relation("owner"), stamp: relation("owner") } },
    traits: [nested({ in: "any", add: "stamp" }), presentable({ title: "parent" })],
});

/** A view of letters with their stamps and stars. */
const mail = defineView({
    name: "mail",
    title: t.context("title")`Mail`,
    objects: [letter, stamp, favorite],
    component: async () => ({ default: () => null }),
});

test("star only objects with a title of their own", async () => {
    // open the favorites on the device
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const { context } = testMount(null);
    const spaceId = schema.identifier("space").parse(context.space);
    const objects = { favorite };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, spaceId, objects);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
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

    // mount the toggle beside a letter and its stamp
    const actions = new ActionRegistry();
    const clients = new Map<string, ObjectReplica>([[spaceId, client]]);
    const mounted = Promise.withResolvers<void>();
    const Page = () => {
        useFavoriteToggle(mail);
        mounted.resolve();

        return null;
    };
    onTestFinished(
        renderView(() => <Page />, document.createElement("main"), {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: testMount(null, clients),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    await mounted.promise;

    // list the actions on each
    const listed = await Promise.all(
        [letter, stamp].map(async (type) => {
            const element = document.createElement("div");
            document.body.append(element);
            onTestFinished(() => element.remove());
            actions.place(() => Place.current(type.reference(spaceId, type.name)), element);

            return (await actions.on(element)).map(({ name }) => name);
        }),
    );

    expect(listed).toEqual([[toggleFavorite.name], []]);
});
