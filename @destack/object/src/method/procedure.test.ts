import { expect, expectTypeOf, test, onTestFinished, refusal } from "@destack/test";
import { principal, relation, through } from "@destack/access";
import { defineObject } from "../object/object.ts";
import { ListPage } from "./page.ts";
import { type MethodInput, scopeRoute } from "./procedure.ts";
import { field } from "../field/index.ts";
import { argument, plural, t } from "@destack/locale";
import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { defineDatabase, Expression } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { type JsonObject, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { tablesOf } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { spaceId } from "../../tests/fixture/device.ts";
import { testCallKey } from "@destack/object/test";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { ObjectStore } from "../server/store.ts";

test("read every page", async () => {
    // answer three pages of a list, recording the cursors asked
    const pages: Readonly<Record<string, ListPage<number>>> = {
        first: { items: [1, 2], cursor: "second" },
        second: { items: [3], cursor: "third" },
        third: { items: [4, 5], cursor: null },
    };
    const asked: (string | undefined)[] = [];
    const list = async (input: { readonly scope: string; readonly cursor?: string }) => {
        asked.push(input.cursor);

        return pages[input.cursor ?? "first"] ?? { items: [], cursor: null };
    };

    expect({
        rows: await Array.fromAsync(ListPage.all(list, { scope: "space-1" })),
        asked,
    }).toEqual({
        rows: [1, 2, 3, 4, 5],
        asked: [undefined, "second", "third"],
    });
});

test("route by scope type", () => {
    // scope a type by account's space type through its policy, listed and alone
    const listed = defineObject({
        name: "listed",
        plural: "listeds",
        title: t`${plural(argument("count"), { one: "listed", other: "listeds" })}`,
        scope: [principal.space],
    });
    const single = defineObject({
        name: "single",
        plural: "singles",
        title: t`${plural(argument("count"), { one: "single", other: "singles" })}`,
        scope: principal.space,
    });

    // route the listed one through a scope field, and refuse the single one
    expect([scopeRoute(listed), refusalOf(() => scopeRoute(single))]).toEqual([
        { prefix: "", field: "scope" },
        "object single: list a policy scope, or scope it by its type",
    ]);
});

/** Read the message a definition's refusal throws. */
function refusalOf(work: () => unknown): string {
    try {
        work();

        return "none";
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

test("type list conditions", () => {
    // list cards by their owner
    const card = defineObject(
        {
            name: "card",
            plural: "cards",
            title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
            scope: principal.space,
            fields: { owner: field.reference(principal.user).optional() },
            access: { permissions: { read: relation("owner") } },
        },
        (method) => ({ list: method.list() }),
    );

    // take the owner as one value, never its columns
    type Where = NonNullable<MethodInput<typeof card, "list">["where"]>;
    expectTypeOf<Where>().toHaveProperty("owner");
    expectTypeOf<Where>().not.toHaveProperty("ownerId");
});

/** Cards whose `title` became `name`. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        convert: { 2: { name: Expression.column("title") } },
        fields: {
            owner: field.reference(principal.user).caller(),
            name: field.string(schema.string().min(1)),
        },
        access: {
            permissions: { read: relation("owner"), write: relation("owner") },
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
    }),
);

test("convert earlier edition calls", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { card }, tables: [] }],
                follows: [],
                tables: [],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([card]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: card.package,
        },
    });
    const context = userContext(users.alice, spaceId, { environment: world });

    // create and rename a card through calls of the edition before the rename
    const [result] = await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            {
                type: card.typeReference,
                method: "create",
                release: "2026.8.0",
                edition: 1,
                input: { spaceId, title: "Plan" },
            },
        ],
    });
    const created = schema.looseObject({ id: schema.string() }).parse(result);
    await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            {
                type: card.typeReference,
                method: "update",
                release: "2026.8.0",
                edition: 1,
                input: { spaceId, id: created.id, title: "Roadmap" },
            },
        ],
    });

    // refuse a call made against an edition the server does not serve yet
    const later = store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [
            {
                type: card.typeReference,
                method: "update",
                release: objectPackage.version,
                edition: 3,
                input: { spaceId, id: created.id, name: "Next" },
            },
        ],
    });
    expect(await refusal(later)).toEqual([
        "BAD_REQUEST",
        "RELEASE_INVALID",
        "edition '3' is invalid: 'card.update' targets it, but 'card' is at edition '2'",
    ]);
    const stored = await store.query(
        context.access(),
        card.call("get", { spaceId, id: created.id }),
    );
    expect(stored.name).toBe("Roadmap");
});

test("convert only the given fields of an earlier edition's change", () => {
    // fill an opacity in the second edition, and a count the resize takes
    const shape = defineObject(
        {
            name: "shape",
            plural: "shapes",
            title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
            scope: space,
            convert: { 2: { opacity: Expression.literal(1), label: Expression.column("title") } },
            fields: { label: field.string(), opacity: field.integer() },
            access: {
                permissions: { read: through("scope", "read"), write: through("scope", "write") },
            },
        },
        (method) => ({
            create: method.create(),
            update: method.update(),
            resize: method.mutation({
                title: t`Resize`,
                permission: "write",
                input: schema.object({ count: schema.number().int() }),
                convert: { 2: { count: Expression.literal(2) } },
            }),
        }),
    );
    const upgrade = (name: string, input: JsonObject) =>
        shape.upgrade(name, {
            type: shape.typeReference,
            method: name,
            release: "2026.8.0",
            edition: 1,
            input,
        });

    // expect a creation to take the opacity, and a change only its label
    expect([
        upgrade("create", { title: "Plan" }),
        upgrade("update", { id: "shape-1", title: "Plan" }),
        upgrade("resize", { id: "shape-1" }),
    ]).toEqual([
        { label: "Plan", opacity: 1 },
        { id: "shape-1", label: "Plan" },
        { id: "shape-1", count: 2 },
    ]);
});
