import { AccessContext, CONTAINED, Caller, accessTables, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { Identifier } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testCallKey } from "@destack/object/test";
import { device, tablesOf } from "../index.ts";
import objectPackage from "../package.ts";
import { ObjectStore } from "../server/index.ts";
import { serversOf, testEvents, testSimulation } from "../test/index.ts";
import { selection } from "./selection.ts";

test("replace an entry's selection, apart from other entries and devices", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // store a laptop's selections
    const laptop = device.reference(Scope.universe.id, Identifier.create("device", world));
    const desk = principal.device.reference(Scope.universe.id, Identifier.create("device", world));
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage],
            follows: [],
            tables: [...accessTables, selection.table],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await new TestAccess(storage.database, world).replicateScope(laptop, device.policy);

    // serve them at the laptop's store, as the laptop
    const itself = principal.device.reference(Scope.universe.id, laptop.id);
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: world,
        principal: itself,
        servers: serversOf([selection]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: selection.package },
    });
    // call as ada signed in on the laptop, and as the desk
    const ada = Caller.of(
        principal.user.reference(Scope.universe.id, Identifier.create("user", world)),
    );
    const callers = {
        laptop: AccessContext.of(
            { ...ada, groups: [...ada.groups, { ...laptop, relation: CONTAINED }] },
            world.clock.now(),
        ),
        desk: AccessContext.of(Caller.of(desk), world.clock.now()),
    };

    // select shapes in two tabs, then select again in the first
    const shape = (id: string) => ({
        packageId: Identifier.create("package", world),
        type: "shape",
        scope: "space",
        id,
    });
    const select = (caller: AccessContext, entry: string, items: readonly string[]) =>
        refusal(
            store.mutate(caller, {
                id: RequestId.create(world),
                calls: [
                    selection.call("set", {
                        deviceId: laptop.id,
                        entry,
                        items: items.map((id) => shape(id)),
                    }),
                ],
            }),
        );
    const list = (caller: AccessContext) =>
        store.query(caller, selection.call("list", { deviceId: laptop.id })).then(
            (page) => page.items.map((row) => [row.entry, row.items.map((item) => item.id)]),
            (error: unknown) => refusal(Promise.reject(error)),
        );

    // expect one selection per entry, the second set replacing the first, the desk seeing none
    const lists = {
        first: await select(callers.laptop, "entry-1", ["draft", "review"]),
        second: await select(callers.laptop, "entry-2", ["ship"]),
        again: await select(callers.laptop, "entry-1", ["fix"]),
        atOnce: await Promise.all([
            select(callers.laptop, "entry-4", ["draft"]),
            select(callers.laptop, "entry-4", ["ship"]),
        ]),
        desk: await select(callers.desk, "entry-3", ["draft"]),
        laptopLists: await list(callers.laptop),
        deskLists: await list(callers.desk),
    };

    // read entry-4, set twice at once, as either set may commit last
    const page = await store.query(callers.laptop, selection.call("list", { deviceId: laptop.id }));
    const winner = page.items.find((row) => row.entry === "entry-4")?.items.map((item) => item.id);
    expect([["draft"], ["ship"]]).toContainEqual(winner);

    // expect the rest exactly
    expect(lists).toEqual({
        first: "done",
        second: "done",
        again: "done",
        atOnce: ["done", "done"],
        desk: ["NOT_FOUND", "NOT_FOUND", "selection not found"],
        laptopLists: [
            ["entry-1", ["fix"]],
            ["entry-2", ["ship"]],
            ["entry-4", winner],
        ],
        deskLists: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${laptop.id}' not found`],
    });
});
