import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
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
            permission: "write",
            where: { closedCount: { gt: 0 }, isShipped: false },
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

    // leave a crate read without its count to the call
    expect(crate.meets("ship", { id, isShipped: false }, 0)).toBe(true);

    const refused = [
        "PRECONDITION_FAILED",
        "OBJECT_BLOCKED",
        "cannot change crate: does not meet the condition of the method",
    ];
    expect({ open, closed, shipped }).toEqual({
        open: [[[], []], refused],
        closed: [[["crate.ship"], ["crate.ship"]], true],
        shipped: [[[], []], refused],
    });
});

test("measure objects by a count of related objects", async () => {
    // serve crates with two, one and no closed parcels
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
    for (const count of [2, 1, 0]) {
        const { id } = await alice.crate.create({ scope });
        for (let index = 0; index < count; index += 1) {
            await alice.parcel.create({ scope, crate: crate.reference(scope, id), isOpen: false });
        }
    }

    // measure them by the count in a condition, a group and a measure
    const crates = { function: "count" } as const;
    const filled = await alice.crate.aggregate({
        scope,
        where: { closedCount: { gt: 0 } },
        values: { crates },
    });
    const grouped = await alice.crate.aggregate({
        scope,
        groupBy: ["closedCount"],
        values: { crates },
    });
    const total = await alice.crate.aggregate({
        scope,
        values: { closed: { function: "sum", column: "closedCount" } },
    });
    expect({ filled, grouped, total }).toEqual({
        filled: [{ group: {}, values: { crates: 2 } }],
        grouped: [0, 1, 2].map((closedCount) => ({
            group: { closedCount },
            values: { crates: 1 },
        })),
        total: [{ group: {}, values: { closed: 3 } }],
    });
});
