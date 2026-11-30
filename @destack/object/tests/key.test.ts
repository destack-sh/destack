import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { defineObject, definePackage, field } from "../src/index.ts";
import { TestObjectStore, testIdentity } from "../src/test/index.ts";
import { users } from "./fixture/user.ts";

/** Channels of a space, each found by its unique slug as well as its identifier. */
const channel = defineObject(
    {
        name: "channel",
        plural: "channels",
        title: t`${plural(argument("count"), { one: "Channel", other: "Channels" })}`,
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
        create: method.create("write"),
        rename: method.update("write", { key: ["slug"], fields: ["title"] }),
        remove: method.delete("write", { key: ["slug"] }),
    }),
);

/** Channels. */
const channelsPackage = definePackage({ ...testIdentity, objects: [channel] });

test("rename and remove an object by its unique slug, refusing a slug nobody holds", async () => {
    // serve alice's space with a general channel
    await using objects = await TestObjectStore.open({
        packages: [channelsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(channelsPackage);
    const scope = objects.scope;
    const request = () => ({ scope, requestId: RequestId.create(objects.environment) });
    await client.channel.create({ ...request(), slug: "general", title: "General" });

    // rename it by its slug, then remove it by its slug, then try the slug again
    const renamed = await client.channel.rename({ ...request(), slug: "general", title: "Lobby" });
    await client.channel.remove({ ...request(), slug: "general" });
    const left = await client.channel.list({ scope });
    const missing = await refusal(client.channel.remove({ ...request(), slug: "general" }));

    expect({ title: renamed.title, left: left.items.length, missing }).toEqual({
        title: "Lobby",
        left: 0,
        missing: ["NOT_FOUND", "NOT_FOUND", "channel not found"],
    });
});

/** Declare rooms renamed by their title, which nothing keeps unique. */
function declareRooms() {
    return defineObject(
        {
            name: "room",
            plural: "rooms",
            title: t`${plural(argument("count"), { one: "Room", other: "Rooms" })}`,
            scope: [principal.space],
            fields: { title: field.string(schema.string().min(1)) },
            access: { permissions: { write: through("scope", "write") } },
        },
        (method) => ({ rename: method.update("write", { key: ["title"] }) }),
    ).requireValid();
}

test("refuse a method finding its object by fields that form no unique key", () => {
    expect(declareRooms).toThrow("object 'room' has no unique key on 'title'");
});
