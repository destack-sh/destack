import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field } from "../index.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Channels of a space, each found by its unique slug as well as its identifier. */
const channel = defineObject(
    {
        name: "channel",
        plural: "channels",
        title: t`${plural(argument("count"), { one: "channel", other: "channels" })}`,
        scope: [principal.space],
        fields: {
            slug: field.string(schema.string().min(1)),
            title: field.string(schema.string().min(1)),
        },
        constraints: { slug: { kind: "unique", on: ["scope", "slug"] } },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
    },
    (method) => ({
        create: method.create(),
        rename: method.update({ key: ["slug"], fields: ["title"] }),
        remove: method.delete({ key: ["slug"] }),
        close: method.delete({ key: ["title", "id"] }),
    }),
);

/** Channels. */
const channelsPackage = definePackage({ ...testIdentity, objects: [channel] });

test("rename and remove by slug", async () => {
    // serve alice's space with a general channel
    await using objects = await TestObjectStore.open({
        packages: [channelsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(channelsPackage);
    const scope = objects.scope;
    const request = () => ({ scope });
    await client.channel.create({ ...request(), slug: "general", title: "General" });

    // rename it by its slug, then remove it by its slug, then try the slug again
    const renamed = await client.channel.rename({ ...request(), slug: "general", title: "Lobby" });
    await client.channel.remove({ ...request(), slug: "general" });
    const left = await client.channel.findMany({ scope: scope });
    const missing = await refusal(client.channel.remove({ ...request(), slug: "general" }));

    expect({ title: renamed.title, left: left.length, missing }).toEqual({
        title: "Lobby",
        left: 0,
        missing: ["NOT_FOUND", "OBJECT_NOT_FOUND", "channel 'general' not found"],
    });
});

test("remove by a key with the identifier", async () => {
    // create a channel in a space of its own
    await using objects = await TestObjectStore.open({
        packages: [channelsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(channelsPackage);
    const scope = objects.scope;
    const created = await client.channel.create({ scope, slug: "general", title: "General" });
    const id = schema.looseObject({ id: schema.string() }).parse(created).id;

    // remove it by its title and identifier
    const missed = await refusal(client.channel.close({ scope, title: "Lobby", id }));
    await client.channel.close({ scope, title: "General", id });
    const left = await client.channel.findMany({ scope });

    expect({ missed, left: left.length }).toEqual({
        missed: ["NOT_FOUND", "OBJECT_NOT_FOUND", `channel 'Lobby, ${id}' not found`],
        left: 0,
    });
});

/** Declare rooms renamed by their title, which nothing keeps unique. */
function declareRooms() {
    return defineObject(
        {
            name: "room",
            plural: "rooms",
            title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
            scope: [principal.space],
            fields: { title: field.string(schema.string().min(1)) },
            access: { permissions: { write: through("scope", "write") } },
        },
        (method) => ({ rename: method.update({ key: ["title"] }) }),
    ).requireValid();
}

test("refuse non-unique lookups", () => {
    expect(declareRooms).toThrow("object 'room' has no unique key on 'title'");
});
