import { principal } from "@destack/access";
import { Row } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import type { JsonObject } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import { defineHandler, defineObject, definePackage, field, shareable } from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";

/** Parcels in a crate. */
const parcel = defineObject(
    {
        name: "parcel",
        plural: "parcels",
        title: t`${plural(argument("count"), { one: "parcel", other: "parcels" })}`,
        scope: [principal.space],
        fields: {
            crate: field
                .reference(() => crate)
                .inverse("parcels")
                .labeled(t.context("label")`crate`),
            isOpen: field
                .boolean()
                .default(false)
                .labeled(t.context("label")`open`),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update(), list: method.list() }),
);

/** Crates that ship once they have a closed parcel. */
const crate = defineObject(
    {
        name: "crate",
        plural: "crates",
        title: t`${plural(argument("count"), { one: "crate", other: "crates" })}`,
        scope: [principal.space],
        fields: {
            isShipped: field
                .boolean()
                .default(false)
                .labeled(t.context("label")`shipped`),
            closedCount: field.rollup("count", "parcels", { where: { isOpen: { eq: false } } }),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create(),
        list: method.list(),
        ship: method.mutation({
            title: t.context("action")`Ship`,
            icon: "send",
            permission: "write",
            where: { closedCount: { gt: 0 }, isShipped: false },
            isPredicted: true,
        }),
    }),
);

/** Ship a crate. */
const crateHandler = defineHandler(crate, { ship: (call) => call.update({ isShipped: true }) });

test("meet a method's condition on a count of related objects", async () => {
    // serve a crate with an open parcel
    const cratePackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), crate, parcel],
    });
    await using objects = await TestObjectStore.open({
        packages: [cratePackage],
        handlers: [crateHandler],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(cratePackage);
    const { id } = await alice.crate.create({ scope });
    const content = await alice.parcel.create({
        scope,
        crate: crate.reference(scope, id),
        isOpen: true,
    });

    // offer the methods a listed crate takes
    const context = {
        subject: principal.user.reference(Scope.universe.id, users.alice),
        scope,
        installation: undefined,
        moment: { now: objects.environment.clock.now(), timeZone: "UTC" },
    };
    const offered = async () => {
        const items = await alice.crate.findMany({ scope });

        // list it derived from the method, then declared by a page
        const derived = crate.actions(items, [], context).map(({ name }) => name);
        const declared = crate.actions(items, [crate.action("ship")], context);

        return [derived, declared.map(({ name }) => name)];
    };

    // ship it before and after its parcel closes, then again
    const open = [await offered(), await refusal(alice.crate.ship({ scope, id }))];
    await alice.parcel.update({ scope, id: content.id, isOpen: false });
    const closed = [await offered(), (await alice.crate.ship({ scope, id })).isShipped];
    const shipped = [await offered(), await refusal(alice.crate.ship({ scope, id }))];

    // leave a crate read without its count to the call, which refuses it without a count
    const row = Row.parse(await objects.database.snapshot().read(crate.table).findFirst({}));
    const ship = async (measures: JsonObject | undefined) =>
        await refusal(() => crate.refuseBlocked(crate.method("ship"), row, measures, 0));
    const uncounted = [await ship({}), await ship(undefined)];
    expect(crate.meets("ship", { id, isShipped: false }, 0)).toBe(true);

    const refused = [
        "PRECONDITION_FAILED",
        "OBJECT_BLOCKED",
        "cannot change crate: does not meet the condition of the method",
    ];
    expect({ open, closed, shipped, uncounted }).toEqual({
        open: [[[], []], refused],
        closed: [[["crate.ship"], ["crate.ship"]], true],
        shipped: [[[], []], refused],
        uncounted: [refused, "done"],
    });
});

test("predict a method without the counted objects", async () => {
    // serve a crate with a closed parcel
    const cratePackage = definePackage({
        ...testIdentity,
        objects: [...Object.values(objectPackage.objects), crate, parcel],
    });
    const caller = principal.user.reference(Scope.universe.id, users.alice);
    await using objects = await TestObjectStore.open({
        packages: [cratePackage],
        handlers: [crateHandler],
        owners: [caller],
    });
    const { scope } = objects;
    const alice = objects.as(users.alice).client(cratePackage);
    const { id } = await alice.crate.create({ scope });
    await alice.parcel.create({ scope, crate: crate.reference(scope, id) });

    // ship it on a device that follows the crate alone
    const device = await objects.replicate(
        {
            crate: crate.implement({
                methods: { ship: (call) => call.update({ isShipped: true }) },
            }),
            parcel,
        },
        { scope, caller },
    );
    const crates = device.crate.findMany({}).subscribe();
    await crates.ready;
    const parcels = await device.$database.select().from(parcel.table);
    const shipped = device.crate.ship({ id });
    await shipped.predicted;
    const [predicted] = await crates.read();
    const settled = await shipped;
    await crates.close();
    expect({
        parcels,
        predicted: predicted?.isShipped,
        settled: settled.isShipped,
    }).toEqual({
        parcels: [],
        predicted: true,
        settled: true,
    });
});
