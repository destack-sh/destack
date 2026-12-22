import { principal } from "@destack/access";
import { sql } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { AuditStorage, documentRename, rename } from "../../tests/fixture/journal.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { defineObject, definePackage, field } from "../index.ts";
import { testIdentity, TestObjectStore } from "../test/index.ts";
import { space } from "../test/space.ts";

/** A ticket, whose issue answers a secret code and whose admission takes one. */
const ticket = defineObject(
    {
        name: "ticket",
        plural: "tickets",
        title: t`${plural(argument("count"), { one: "ticket", other: "tickets" })}`,
        scope: space,
        access: { permissions: ["read", "write"] },
        fields: { seat: field.string() },
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        issue: method.mutation({
            title: t`Issue`,
            permission: "write",
            target: "scope",
            input: schema.object({ seat: schema.string() }),
            output: schema.object({ code: schema.sensitive(schema.string()) }),
        }),
        admit: method.mutation({
            title: t`Admit`,
            permission: "write",
            target: "scope",
            input: schema.object({ code: schema.sensitive(schema.string()) }),
            output: schema.object({ gate: schema.string() }),
        }),
    }),
).implement({
    methods: {
        issue: async (call) => {
            const spaceId = schema.identifier("space").parse(call.scope);
            await call.mutate(call.caller, [
                ticket.call("create", { spaceId, seat: call.input.seat }),
            ]);

            return { code: "hunter2" };
        },
        admit: async () => ({ gate: "north gate" }),
    },
});

test("append one event per ended call", async () => {
    let storage = await AuditStorage.open();
    try {
        // record an ended call
        const recorded = await storage.recorder.record(undefined, documentRename, {
            ...rename,
            outcome: { kind: "success" },
        });

        // record it again after a restart, with the one event
        storage = await storage.reopen();
        await storage.recorder.append(recorded);
        expect(await storage.calls("universe")).toEqual([recorded]);
    } finally {
        await storage.close();
    }
});

test("replay a call's secret answer, which the log stores encrypted", async () => {
    // create a ticket, issue another with a secret code, and admit its holder
    const spaceId = "space-01996ab0-0000-7000-8000-000000000342";
    await using objects = await TestObjectStore.open({
        packages: [definePackage({ ...testIdentity, objects: [ticket] })],
        scope: space.reference(Scope.universe.id, spaceId),
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { store, environment } = objects;
    const alice = userContext(users.alice, spaceId, { environment }).access();
    const create = ticket.call("create", { spaceId, seat: "front row" });
    await store.mutate(alice, { id: RequestId.create(environment), calls: [create] });
    const issue = {
        id: RequestId.create(environment),
        calls: [ticket.call("issue", { spaceId, seat: "back row" })],
    };
    const issued = await store.mutate(alice, issue);
    const replayed = await store.mutate(alice, issue);
    const admit = ticket.call("admit", { spaceId, code: "hunter2" });
    await store.mutate(alice, { id: RequestId.create(environment), calls: [admit] });

    // read which seats and codes the log has in clear
    const rows = await store.database.all(
        sql`SELECT results, steps FROM ${sql.relation("__destack_log")} WHERE request IS NOT NULL ORDER BY sequence`,
    );
    const clear = rows.map((row) =>
        ["front row", "back row", "north gate", "hunter2"].filter((word) =>
            JSON.stringify(row).includes(word),
        ),
    );
    expect({ issued, replayed, clear }).toEqual({
        issued: [{ code: "hunter2" }],
        replayed: [{ code: "hunter2" }],
        clear: [["front row"], [], ["north gate"]],
    });
});
