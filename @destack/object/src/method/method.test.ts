import { worldTelemetry } from "../test/world.ts";
import {
    testSimulation,
    testEvents,
    serversOf,
    auditedActions,
    settleControl,
} from "../test/index.ts";
import type { Simulation } from "@destack/environment/simulation";
import type { Environment } from "@destack/environment";
import {
    type CallableName,
    AuditTarget,
    defineObject,
    field,
    method,
    settlement,
    suspendable,
    Suspendable,
} from "../index.ts";
import { RequestId, Scope, Subject } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { TestDatabase } from "@destack/db/test";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { CallError } from "@destack/object";
import { ObjectError } from "../error/error.ts";
import { eq, Table } from "@destack/db";
import { Identifier, present, schema, toJsonSchema, Uuid } from "@destack/schema";
import { Settlement } from "../server/index.ts";
import { describeAuditAction } from "../inspect/index.ts";
import {
    remark,
    folder,
    objectDatabase,
    task,
    taskCopy,
    taskVersion,
} from "../../tests/fixture/schema.ts";
import {
    AccessContext,
    Caller,
    type GrantPermission,
    none,
    principal,
    relation,
    self,
    through,
    type Grant,
    accessInvitation,
    Invitation,
    INVITATION_LIFETIME_MILLISECONDS,
    Role,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import { request, type RequestInput } from "../../tests/fixture/request.ts";
import { invitation, relationship } from "../access/index.ts";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { ObjectStore } from "../server/store.ts";

/** The space containing the tasks. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The grant a delegate acts under for the current user. */
const grantId = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-000000000002");

/** The routes of derived procedures, by method name. */
const PROCEDURES = schema.record(
    schema.string(),
    schema.looseObject({
        "~orpc": schema.looseObject({
            route: schema.looseObject({ method: schema.string(), path: schema.string() }),
        }),
    }),
);

test("derive and describe routes", () => {
    // derive one route per method under the object's scope
    expect(
        Object.fromEntries(
            Object.entries(PROCEDURES.parse(task.procedures)).map(([name, procedure]) => [
                name,
                `${procedure["~orpc"].route.method} ${procedure["~orpc"].route.path}`,
            ]),
        ),
    ).toEqual({
        get: "GET /spaces/{spaceId}/tasks/{id}",
        list: "POST /spaces/{spaceId}/tasks/query",
        create: "POST /spaces/{spaceId}/tasks",
        update: "PATCH /spaces/{spaceId}/tasks/{id}",
        delete: "DELETE /spaces/{spaceId}/tasks/{id}",
        archive: "POST /spaces/{spaceId}/tasks/{id}/archive",
        archiveAll: "POST /spaces/{spaceId}/tasks/archive-all",
        export: "POST /spaces/{spaceId}/tasks/{id}/export",
        complete: "POST /spaces/{spaceId}/tasks/{id}/complete",
        reopen: "POST /spaces/{spaceId}/tasks/{id}/reopen",
        restore: "POST /spaces/{spaceId}/tasks/{id}/restore",
        purge: "POST /spaces/{spaceId}/tasks/{id}/purge",
        detach: "POST /spaces/{spaceId}/tasks/{id}/detach",
        attach: "POST /spaces/{spaceId}/tasks/{id}/attach",
        undo: "POST /spaces/{spaceId}/tasks/{id}/undo",
    });

    // audit each change with its target, and reads only of read-audited types
    expect([describeAuditAction(task.audit("archive")), task.isReadAudited]).toEqual([
        {
            name: "task.archive",
            package: {
                id: task.policy.definition.packageId,
                name: "@destack/object",
                version: task.package.version,
            },
            target: toJsonSchema(AuditTarget),
            details: toJsonSchema(task.audit("archive").details),
        },
        false,
    ]);

    // take every writable field in an update, requiring only the target and request
    const update = present(task.procedures["update"], "the update procedure")["~orpc"];
    const updateInput = schema
        .looseObject({
            properties: schema.record(schema.string(), schema.unknown()),
            required: schema.array(schema.string()),
        })
        .parse(toJsonSchema(present(update.inputSchema, "the update input")));
    expect([Object.keys(updateInput.properties), updateInput.required]).toEqual([
        ["spaceId", "id", "requestId", "revision", "title", "estimate", "current", "labels"],
        ["id", "requestId", "spaceId"],
    ]);
});

test("refuse scoped methods reading past their scope", () => {
    // declare a type whose scoped methods read their scope, their written field, or the stored row
    type Permission = "read" | "bump" | "reset";
    const tally = (query: Permission, mutation: Permission, selected?: readonly string[]) =>
        defineObject(
            {
                name: "tally",
                plural: "tallies",
                title: t`${plural(argument("count"), { one: "tally", other: "tallies" })}`,
                scope: space,
                fields: { owner: field.reference(principal.user) },
                access: {
                    permissions: {
                        read: through("scope", "read"),
                        bump: relation("owner"),
                        reset: self(),
                    },
                },
            },
            (declared) => ({
                count: declared.query({
                    title: t.context("action")`Count`,
                    permission: query,
                    target: "scope",
                    ...(selected === undefined ? {} : { selected }),
                    input: schema.object({ owner: schema.string() }),
                    output: schema.object({ count: schema.number() }),
                }),
                bump: declared.mutation({
                    title: t.context("action")`Bump`,
                    permission: mutation,
                    target: "scope",
                    input: schema.object({ owner: schema.string() }),
                }),
            }),
        );
    const decide = (...declared: Parameters<typeof tally>) => {
        try {
            tally(...declared).requireValid();

            return "valid";
        } catch (error) {
            return String(error);
        }
    };

    // allow what reads the scope, or an owner that the input gives
    expect([
        decide("read", "bump"),
        decide("bump", "bump", ["owner"]),
        decide("bump", "bump", ["holder"]),
        decide("bump", "bump"),
        decide("read", "reset"),
    ]).toEqual([
        "valid",
        "valid",
        "TypeError: object 'tally' scoped method is invalid: selects the unknown field 'holder'",
        "TypeError: object 'tally' scoped method permission 'bump' is invalid: reads 'relation owner', not only its 'scope'",
        "TypeError: object 'tally' scoped method permission 'reset' is invalid: reads 'self', not only its 'columns'",
    ]);
});

test("refuse an address field as input", () => {
    // declare each field in each kind of method, and the identifier of a new object
    expect([
        declare("query", "id"),
        declare("mutation", "revision"),
        declare("stream", "id"),
        declare("mutation", "id", "create"),
        declare("mutation", "revision", "create"),
    ]).toEqual([
        "TypeError: input of a 'query' is invalid: 'id' is the address of the target",
        "TypeError: input of a 'mutation' is invalid: 'revision' is the address of the target",
        "TypeError: input of a 'stream' is invalid: 'id' is the address of the target",
        "valid",
        "TypeError: input of a 'mutation' is invalid: 'revision' is the address of the target",
    ]);
});

test("refuse a list method under another name", () => {
    // refuse a list method named find
    expect(() =>
        defineObject(
            {
                name: "note",
                plural: "notes",
                title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
                scope: space,
                fields: {},
                access: { permissions: { list: through("scope", "read") } },
            },
            (declared) => ({ find: declared.list() }),
        ),
    ).toThrow(
        ObjectError.of(
            "METHOD_INVALID",
            "method 'find' of object 'note' is invalid: must be named 'list'",
        ),
    );
});

test("route named creations", () => {
    // declare a type created by create and by import
    const note = defineObject(
        {
            name: "note",
            plural: "notes",
            title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
            scope: "universe",
            fields: { title: field.string(schema.string().min(1)) },
            access: {
                permissions: { create: none() },
            },
        },
        (declared) => ({
            create: declared.create({ fields: ["title"] }),
            import: declared.create({ fields: ["title"] }),
        }),
    );

    // route create at the collection and import below it
    const routes = PROCEDURES.parse(note.procedures);
    expect(
        ["create", "import"].map((name) => {
            const { route } = present(routes[name], `the ${name} procedure`)["~orpc"];

            return `${route.method} ${route.path}`;
        }),
    ).toEqual(["POST /notes", "POST /notes/import"]);
});

test("create once per request id", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    const { store, database, execute, events, observed } = await serveTasks(simulation);

    // route each served object, the store procedures served over connections alone
    expect(Object.keys(store.router())).toEqual([
        "task",
        "remark",
        "taskVersion",
        "folder",
        "invitation",
        "relationship",
    ]);

    // create once per request identifier, replaying the original result
    const creation = { requestId: RequestId.create(store.environment), title: "Write the plan" };
    const created = await execute("create", creation);
    expect(observed().watermarks.at(-1)).toEqual(await store.watermark(spaceId));
    expect(await execute("create", creation)).toEqual(created);

    // take a chosen identifier and refuse a taken one
    const chosen = Identifier.create("task", store.environment);
    const drafted = { requestId: RequestId.create(store.environment), id: chosen, title: "Draft" };
    expect((await execute("create", drafted)).id).toBe(chosen);
    expect(
        await refusal(
            execute("create", {
                requestId: RequestId.create(store.environment),
                id: chosen,
                title: "Again",
            }),
        ),
    ).toEqual(["CONFLICT", "ID_EXISTS", "'task' identifier already exists"]);
    const ahead = Identifier.create(
        "task",
        testSimulation({ start: simulation.clock.now() + 3_600_000 }).environment("ahead"),
    );
    const later = { requestId: RequestId.create(store.environment), id: ahead, title: "Later" };
    expect((await execute("create", later)).id).toBe(ahead);
    await database.transaction(
        async (transaction) =>
            await transaction.delete(task.table).where(eq(task.table.id, chosen)),
    );
    await database.transaction(
        async (transaction) => await transaction.delete(task.table).where(eq(task.table.id, ahead)),
    );
    expect((await execute("list", {})).items.map((item) => item.title)).toEqual(["Write the plan"]);

    // audit each creation once
    expect(await events()).toEqual([
        "task.create",
        "task.create",
        "task.create CONFLICT",
        "task.create",
    ]);
});

test("hide and update objects", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    const { database, execute, events, act, environment } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(environment),
        title: "Write the plan",
    });

    // hide the task from another user, and refuse them changes without revealing it
    act(users.grace);
    expect((await execute("list", {})).items).toEqual([]);
    expect(await refusal(execute("get", { id: created.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${created.id}' not found`,
    ]);
    expect(
        await refusal(
            execute("update", {
                id: created.id,
                requestId: RequestId.create(environment),
                revision: created.revision,
                title: "Taken",
            }),
        ),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `task '${created.id}' not found`]);
    act(users.frank);

    // update at the observed revision and reject a stale one
    const updated = await execute("update", {
        id: created.id,
        requestId: RequestId.create(environment),
        revision: created.revision,
        title: "Ship the plan",
        estimate: 3,
    });
    expect(updated.estimate).toBe(3);
    expect([updated.title, updated.revision]).toEqual(["Ship the plan", 2]);
    expect(
        await refusal(
            execute("update", {
                id: created.id,
                requestId: RequestId.create(environment),
                revision: created.revision,
                title: "Stale",
            }),
        ),
    ).toEqual(["CONFLICT", "REVISION_CONFLICT", "cannot update task: its revision changed"]);

    // leave the revision of an update that changes nothing
    const unchanged = await execute("update", {
        id: created.id,
        requestId: RequestId.create(environment),
        revision: updated.revision,
        title: "Ship the plan",
        estimate: 3,
    });
    expect([unchanged.title, unchanged.revision]).toEqual(["Ship the plan", 2]);

    // store a sensitive field in the database, out of every row a caller reads and its schema
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set({ token: "secret" })
                .where(eq(task.table.id, created.id)),
    );
    const read = await execute("get", { id: created.id });
    expect(["token" in read, Object.hasOwn(task.schema.row.shape, "token")]).toEqual([
        false,
        false,
    ]);

    // audit each call once
    expect(await events()).toEqual([
        "task.create",
        "task.update",
        "task.update CONFLICT",
        "task.update",
    ]);
});

test("share and narrow agents", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    const { clock, execute, invite, relate, events, act, delegate, environment } =
        await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(environment),
        title: "Ship the plan",
    });
    const object = task.reference(spaceId, created.id);

    // share the task with another user as a viewer, list it, and revoke it again
    const viewer = principal.user.reference("universe", users.grace);
    const shared = await relate("create", {
        requestId: RequestId.create(environment),
        object,
        relation: "viewer",
        subject: viewer,
    });
    expect(await relate("get", { id: shared.id })).toEqual({
        id: shared.id,
        object: {
            packageId: task.policy.definition.packageId,
            type: "task",
            scope: spaceId,
            id: created.id,
        },
        relation: "viewer",
        subject: viewer,
        createdAt: clock.now(),
        expiresAt: null,
    });
    act(users.grace);
    expect((await execute("get", { id: created.id })).title).toBe("Ship the plan");
    expect(
        await refusal(
            relate("create", {
                requestId: RequestId.create(environment),
                object,
                relation: "viewer",
                subject: { ...viewer, id: users.ivan },
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'task.write' is forbidden: user 'universe/${users.grace}' cannot write task '${spaceId}/${created.id}'`,
    ]);
    act(users.frank);
    await relate("delete", { id: shared.id, requestId: RequestId.create(environment) });
    act(users.grace);
    expect(await refusal(execute("get", { id: created.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${created.id}' not found`,
    ]);
    act(users.frank);

    // let a user without access ask for it, and apply it once the owner accepts
    act(users.heidi);
    const asked = await invite("create", {
        requestId: RequestId.create(environment),
        object,
        relation: "viewer",
        subject: { ...viewer, id: users.heidi },
        purpose: "follow the plan",
    });
    expect(await refusal(execute("get", { id: created.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${created.id}' not found`,
    ]);
    expect(
        await refusal(invite("accept", { id: asked.id, requestId: RequestId.create(environment) })),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        `permission 'task.write' is forbidden: user 'universe/${users.heidi}' cannot write task '${spaceId}/${created.id}'`,
    ]);
    act(users.frank);
    expect(await invite("list", { where: { object: { id: created.id } } })).toEqual({
        items: [
            Invitation.encode({
                id: asked.id,
                title: "Ship the plan",
                relationship: {
                    object: task.reference(spaceId, created.id),
                    relation: "viewer",
                    expiresAt: null,
                    subject: { ...viewer, id: users.heidi },
                },
                inviter: { ...viewer, id: users.heidi },
                purpose: "follow the plan",
                status: "pending",
                createdAt: clock.now(),
                expiresAt: clock.now() + INVITATION_LIFETIME_MILLISECONDS,
            }),
        ],
        cursor: null,
    });
    await invite("accept", { id: asked.id, requestId: RequestId.create(environment) });
    act(users.heidi);
    expect((await execute("get", { id: created.id })).title).toBe("Ship the plan");
    act(users.frank);

    // challenge an agent whose grant gives too little, and allow what it gives
    const agent = principal.installation.reference(spaceId, "assistant");
    await delegate(agent, [{ permission: task.permission("delete"), scope: spaceId }]);
    await expect(execute("get", { id: created.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: `'read' on task '${created.id}' is forbidden: outside grant '${grantId}'`,
        data: { grant: grantId, scope: spaceId, objectId: created.id },
    });
    await delegate(agent, [{ permission: task.permission("read"), scope: spaceId }]);
    expect((await execute("get", { id: created.id })).title).toBe("Ship the plan");

    // refuse a missing task as not found
    const gone = Identifier.create("task", environment);
    expect(await refusal(execute("get", { id: gone }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${gone}' not found`,
    ]);
    const planned = Identifier.create("task", environment);
    expect(
        await refusal(
            execute("create", {
                requestId: RequestId.create(environment),
                id: planned,
                title: "Planned",
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "GRANT_DENIED",
        `'create' on task '${planned}' is forbidden: outside grant '${grantId}'`,
    ]);
    expect(
        await refusal(
            execute("update", {
                id: created.id,
                requestId: RequestId.create(environment),
                revision: 1,
                title: "Taken",
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "GRANT_DENIED",
        `'write' on task '${created.id}' is forbidden: outside grant '${grantId}'`,
    ]);

    // grant the agent the tasks with one title
    const titled = { title: "Ship the plan" };
    await delegate(agent, [
        { permission: task.permission("read"), scope: spaceId, where: titled },
        { permission: task.permission("write"), scope: spaceId, where: titled },
    ]);
    const other = Identifier.create("task", environment);
    const matching = Identifier.create("task", environment);
    const conditioned = {
        read: (await execute("get", { id: created.id })).title,
        created: (
            await execute("create", {
                requestId: RequestId.create(environment),
                id: matching,
                title: "Ship the plan",
            })
        ).title,
        refused: await refusal(
            execute("create", {
                requestId: RequestId.create(environment),
                id: other,
                title: "Other",
            }),
        ),
        moved: await refusal(
            execute("update", {
                id: matching,
                requestId: RequestId.create(environment),
                revision: 1,
                title: "Other",
            }),
        ),
    };
    expect(conditioned).toEqual({
        read: "Ship the plan",
        created: "Ship the plan",
        refused: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'create' on task '${other}' is forbidden: outside grant '${grantId}'`,
        ],
        moved: [
            "FORBIDDEN",
            "GRANT_DENIED",
            `'write' on task '${matching}' is forbidden: outside grant '${grantId}'`,
        ],
    });

    // ask the delegator for a matching task under an approval grant
    await delegate(agent, [
        { permission: task.permission("read"), scope: spaceId, where: titled },
        { permission: task.permission("write"), scope: spaceId, where: titled, mode: "approval" },
    ]);
    expect(
        await refusal(
            execute("update", {
                id: matching,
                requestId: RequestId.create(environment),
                revision: 1,
                title: "Ship the plan",
            }),
        ),
    ).toEqual([
        "FORBIDDEN",
        "APPROVAL_DENIED",
        `'write' on task '${matching}' is forbidden: needs the approval of the grant's delegator`,
    ]);
    await delegate(undefined, []);

    // audit each change once
    expect(await events()).toEqual([
        "task.create",
        "relationship.create",
        "relationship.delete",
        "invitation.create",
        "invitation.accept",
        "task.create",
    ]);
});

test("guard fields and run transitions once", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    const { execute, relate, events, act, environment } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(environment),
        title: "Write the plan",
    });
    await execute("update", {
        id: created.id,
        requestId: RequestId.create(environment),
        revision: created.revision,
        title: "Ship the plan",
        estimate: 3,
    });
    const viewer = principal.user.reference("universe", users.heidi);
    await relate("create", {
        object: task.reference(spaceId, created.id),
        requestId: RequestId.create(environment),
        relation: "viewer",
        subject: viewer,
    });

    // hide the guarded estimate and refuse setting it
    act(users.heidi);
    const viewed = await execute("get", { id: created.id });
    expect([viewed.title, "estimate" in viewed]).toEqual(["Ship the plan", false]);
    expect((await execute("list", {})).items.map((item) => "estimate" in item)).toEqual([false]);
    act(users.frank);
    await relate("create", {
        object: task.reference(spaceId, created.id),
        requestId: RequestId.create(environment),
        relation: "editor",
        subject: { ...viewer, id: users.judy },
    });
    act(users.judy);
    const edited = await execute("update", {
        id: created.id,
        requestId: RequestId.create(environment),
        revision: 2,
        title: "Ship the plan today",
    });
    expect([edited.revision, "estimate" in edited]).toEqual([3, false]);
    expect(
        await refusal(
            execute("update", {
                id: created.id,
                requestId: RequestId.create(environment),
                revision: 3,
                title: "Ship the plan",
                estimate: 8,
            }),
        ),
    ).toEqual(["FORBIDDEN", "FIELD_DENIED", "field 'estimate' is forbidden: not writable"]);
    act(users.frank);

    // complete the task once and refuse a second and a guarded completion
    const completed = await execute("complete", {
        id: created.id,
        requestId: RequestId.create(environment),
    });
    expect(completed.status).toBe("done");
    expect(
        await refusal(
            execute("complete", { id: created.id, requestId: RequestId.create(environment) }),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "TRANSITION_BLOCKED",
        "cannot 'complete' task: 'status' is 'done'",
    ]);
    await execute("reopen", { id: created.id, requestId: RequestId.create(environment) });

    // audit each change once
    expect(await events()).toEqual([
        "task.create",
        "task.update",
        "relationship.create",
        "relationship.create",
        "task.update",
        "task.complete",
        "task.complete PRECONDITION_FAILED",
        "task.reopen",
    ]);
});

test("update managed fields", async () => {
    // create a task, then manage it as a stack's declaration would
    const simulation = testSimulation();
    const { store, database, execute } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(store.environment),
        title: "Ship the plan",
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set({
                    managerInstallationId: schema
                        .identifier("installation")
                        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
                    managerPackageId: schema
                        .identifier("package")
                        .parse("package-01996ab0-0000-7000-8000-000000000003"),
                    managerName: "plan",
                })
                .where(eq(task.table.id, created.id)),
    );

    // estimate it, which no declaration sets, then refuse renaming it
    const estimated = await execute("update", {
        id: created.id,
        requestId: RequestId.create(store.environment),
        revision: created.revision,
        estimate: 8,
    });
    const renamed = await refusal(
        execute("update", {
            id: created.id,
            requestId: RequestId.create(store.environment),
            revision: estimated.revision,
            title: "Ship it",
        }),
    );
    expect({ estimate: estimated.estimate, title: estimated.title, renamed }).toEqual({
        estimate: 8,
        title: "Ship the plan",
        renamed: [
            "PRECONDITION_FAILED",
            "DECLARATION_BLOCKED",
            "cannot change 'task': managed by its declaration, so detach it first",
        ],
    });
});

test("protect managed objects", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    const { store, database, execute, events, purges } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(store.environment),
        title: "Ship the plan",
    });

    // refuse standard changes to a managed task
    const archived = await execute("archive", {
        id: created.id,
        requestId: RequestId.create(store.environment),
    });
    expect(archived.archived).toBe(true);
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set({
                    managerInstallationId: schema
                        .identifier("installation")
                        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
                    managerPackageId: schema
                        .identifier("package")
                        .parse("package-01996ab0-0000-7000-8000-000000000003"),
                    managerName: "plan",
                })
                .where(eq(task.table.id, created.id)),
    );
    expect(
        await refusal(
            execute("delete", {
                id: created.id,
                requestId: RequestId.create(store.environment),
                revision: archived.revision,
            }),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "DECLARATION_BLOCKED",
        "cannot change 'task': managed by its declaration, so detach it first",
    ]);

    // delete once detached: hidden from lists, listed in the trash, restorable and purged at last
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set({ detachedAt: simulation.clock.now() })
                .where(eq(task.table.id, created.id)),
    );
    await execute("delete", {
        id: created.id,
        requestId: RequestId.create(store.environment),
        revision: archived.revision,
    });
    const titles = async (deleted: "exclude" | "only") =>
        (await execute("list", { deleted })).items.map((item) => item.title);
    expect([await titles("exclude"), await titles("only")]).toEqual([[], ["Ship the plan"]]);
    await execute("restore", { id: created.id, requestId: RequestId.create(store.environment) });
    expect(await titles("exclude")).toEqual(["Ship the plan"]);
    const restored = await execute("get", {
        id: created.id,
    });
    await execute("delete", {
        id: created.id,
        requestId: RequestId.create(store.environment),
        revision: restored.revision,
    });
    await execute("purge", { id: created.id, requestId: RequestId.create(store.environment) });
    expect(await refusal(execute("get", { id: created.id }))).toEqual([
        "NOT_FOUND",
        "OBJECT_NOT_FOUND",
        `task '${created.id}' not found`,
    ]);

    // purge the trash once the recovery window passes
    const stale = await execute("create", {
        requestId: RequestId.create(store.environment),
        title: "Old",
    });
    await execute("delete", {
        id: stale.id,
        requestId: RequestId.create(store.environment),
        revision: stale.revision,
    });
    await simulation.jump(simulation.clock.now() + 60_000);
    await settleControl(store);
    expect(await purges()).toEqual(["task.purge"]);

    // purge more trash than one batch takes, across several transactions
    const trashed = Array.from({ length: 100 }, () => ({
        ...stale,
        id: Identifier.create("task", store.environment),
        deletedAt: simulation.clock.now(),
    }));
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(task.table)
                .values(
                    trashed.map((each) =>
                        Table.completeRow(task.table, Table.values(task.table, each)),
                    ),
                ),
    );
    await simulation.jump(simulation.clock.now() + 60_000);
    await settleControl(store);

    // audit each purge as the system's, and each caller's change once
    expect(await purges()).toEqual(Array.from({ length: 101 }, () => "task.purge"));
    expect(await events()).toEqual([
        "task.create",
        "task.archive",
        "task.delete PRECONDITION_FAILED",
        "task.delete",
        "task.restore",
        "task.delete",
        "task.purge",
        "task.create",
        "task.delete",
    ]);
});

test("page invitations", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    // create 101 pending invitations to view a task, in creation order
    const { database, execute, invite, environment } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(environment),
        title: "Ship the plan",
    });
    const object = task.reference(spaceId, created.id);
    const invited = Array.from({ length: 101 }, (_, index) => `user-${100 + index}`);
    await database.transaction(
        async (transaction) =>
            await transaction.insert(accessInvitation).values(
                invited
                    .map((id) =>
                        Invitation.encode({
                            id: Identifier.create("invitation", environment),
                            title: "Ship the plan",
                            relationship: {
                                object,
                                role: Role.VIEWER.id,
                                subject: principal.user.reference("universe", id),
                                expiresAt: null,
                            },
                            inviter: principal.user.reference("universe", users.frank),
                            status: "pending",
                            createdAt: 1,
                            expiresAt: simulation.clock.now() + 60_000,
                        }),
                    )
                    .map((each) =>
                        Table.completeRow(accessInvitation, Table.values(accessInvitation, each)),
                    ),
            ),
    );

    // read a page of 100 with a cursor, then the last one
    const Listed = schema.object({
        items: schema.array(
            schema.looseObject({ subject: schema.looseObject({ id: schema.string() }) }),
        ),
        cursor: schema.string().nullable(),
    });
    const where = { object: { id: created.id } };
    const first = Listed.parse(await invite("list", { where, limit: 100 }));
    const last = Listed.parse(
        await invite("list", {
            where,
            limit: 100,
            cursor: present(first.cursor, "the next page's cursor"),
        }),
    );

    expect({
        first: first.items.map((item) => item.subject.id),
        last: last.items.map((item) => item.subject.id),
        cursor: last.cursor,
    }).toEqual({
        first: invited.slice(0, 100),
        last: invited.slice(100),
        cursor: null,
    });
});

test("refuse trashed invitations", async () => {
    // invite a user to a task, then move the task to the trash
    const simulation = testSimulation();
    const { database, execute, invite, environment } = await serveTasks(simulation);
    const created = await execute("create", {
        requestId: RequestId.create(environment),
        title: "Ship the plan",
    });
    const object = task.reference(spaceId, created.id);
    const wanted = {
        relation: "viewer",
        subject: principal.user.reference("universe", users.heidi),
    };
    const asked = await invite("create", {
        requestId: RequestId.create(environment),
        object,
        ...wanted,
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(task.table)
                .set({ deletedAt: simulation.clock.now() })
                .where(eq(task.table.id, created.id)),
    );

    // refuse a new invitation and the pending one's acceptance, and withdraw the pending one
    const trashed = [
        "PRECONDITION_FAILED",
        "TRASH_BLOCKED",
        `cannot change task '${created.id}': in the trash, so call 'restore' first`,
    ];
    expect({
        invited: await refusal(
            invite("create", {
                requestId: RequestId.create(environment),
                object,
                ...wanted,
            }),
        ),
        accepted: await refusal(
            invite("accept", { id: asked.id, requestId: RequestId.create(environment) }),
        ),
        withdrawn: (
            await invite("delete", { id: asked.id, requestId: RequestId.create(environment) })
        ).status,
    }).toEqual({ invited: trashed, accepted: trashed, withdrawn: "revoked" });
});

test("prepare and settle external work", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const { clock } = simulation;
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // archive through an external system by exporting
    const external: string[] = [];
    let isFailing = false;
    const handled = task.implement({
        methods: {
            export: {
                prepare: async (context) => {
                    if (context.target.title === "Broken") {
                        throw new Error("reservation failed");
                    }
                    external.push(`reserve ${context.target.title}`);

                    return `reservation-${context.target.id}`;
                },
                handle: async (context) => {
                    if (isFailing) {
                        throw new Error("archive failed");
                    }

                    return context.update({
                        archived: true,
                        title: `${context.target.title} (${context.prepared})`,
                    });
                },
                confirm: async (_call, prepared) => {
                    external.push(`confirm ${prepared}`);
                },
                cancel: async (_call, prepared) => {
                    external.push(`release ${String(prepared)}`);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([handled, remark, taskVersion, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    let context = userContext(users.frank, spaceId, { environment: world });
    const execute = <Name extends CallableName<typeof handled>>(
        name: Name,
        input: NoInfer<RequestInput<typeof handled, Name>>,
    ) => request(store, handled, name, spaceId, input, context);
    const created = await execute("create", {
        requestId: RequestId.create(world),
        title: "Plan",
    });
    const reservation = `reservation-${created.id}`;

    // refuse a caller without the permission before any external work
    context = userContext(users.grace, spaceId, { environment: world });
    expect(
        await refusal(execute("export", { requestId: RequestId.create(world), id: created.id })),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `task '${created.id}' not found`]);
    expect(external).toEqual([]);

    // release the prepared work and leave the task unchanged when the transaction fails
    context = userContext(users.frank, spaceId, { environment: world });
    isFailing = true;
    await expect(
        execute("export", { requestId: RequestId.create(world), id: created.id }),
    ).rejects.toThrow(new Error("archive failed"));
    expect(external).toEqual(["reserve Plan", `release ${reservation}`]);

    // confirm after commit and replay without repeating the work
    isFailing = false;
    external.length = 0;
    const exported = { requestId: RequestId.create(world), id: created.id };
    const archived = await execute("export", exported);
    const author = principal.user.reference("universe", users.frank);
    expect(archived).toEqual({
        id: created.id,
        createdAt: clock.now(),
        createdBy: Subject.object(author),
        updatedAt: clock.now(),
        updatedBy: Subject.object(author),
        deletedBy: null,
        revision: 2,
        labels: {},
        scope: spaceId,
        deletedAt: null,
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        managerObject: null,
        detachedAt: null,
        detachedFields: [],
        owner: principal.user.reference(Scope.universe.id, users.frank),
        title: `Plan (${reservation})`,
        archived: true,
        estimate: null,
        origin: null,
        current: null,
        status: "open",
        statusChangedAt: clock.now(),
    });
    expect(await execute("export", exported)).toEqual(archived);
    expect(external).toEqual(["reserve Plan", `confirm ${reservation}`]);

    // release the earlier calls' prepared work and the failed preparation's work once one fails
    const other = await execute("create", {
        requestId: RequestId.create(world),
        title: "Other",
    });
    const broken = await execute("create", {
        requestId: RequestId.create(world),
        title: "Broken",
    });
    external.length = 0;
    await expect(
        store.mutate(context.access(), {
            id: RequestId.create(world),
            calls: [
                handled.call("export", { spaceId, id: other.id }),
                handled.call("export", { spaceId, id: broken.id }),
            ],
        }),
    ).rejects.toThrow(new Error("reservation failed"));
    expect(external).toEqual([
        "reserve Other",
        `release reservation-${other.id}`,
        "release undefined",
    ]);

    // refuse a mutation acting in two scopes
    external.length = 0;
    const elsewhere = schema.identifier("space").parse(`space-${Uuid.v7(world)}`);
    expect(
        await refusal(
            store.mutate(userContext(users.frank, undefined, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [
                    handled.call("export", { spaceId, id: other.id }),
                    handled.call("export", { spaceId: elsewhere, id: other.id }),
                ],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "SCOPES_INVALID",
        "mutation is invalid: its calls must act in one scope",
    ]);
    expect(external).toEqual([]);
});

test("run prepare and cancel apart", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // rename a log task as the store while preparing and cancelling an export, then fail the export
    const log: { id?: string } = {};
    const seen: string[] = [];
    const rename = (title: string) =>
        task.call("update", { spaceId, id: present(log.id, "the log task"), title });
    const handled = task.implement({
        methods: {
            export: {
                prepare: async (context) => {
                    await context.mutate(context.self, [rename("prepared")]);

                    return "reserved";
                },
                handle: async (context) => {
                    const id = task.identifier(present(log.id, "the log task"));
                    const read = await context.read(task).findFirst({ where: { id } });
                    seen.push(present(read, "the log task").title);
                    throw new Error("export failed");
                },
                cancel: async (context) => {
                    await context.mutate(context.self, [rename("cancelled")]);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([handled, remark, taskVersion, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const execute = <Name extends CallableName<typeof handled>>(
        name: Name,
        input: NoInfer<RequestInput<typeof handled, Name>>,
    ) => request(store, handled, name, spaceId, input, context);
    const plan = await execute("create", {
        requestId: RequestId.create(world),
        title: "Plan",
    });
    const created = await execute("create", {
        requestId: RequestId.create(world),
        title: "Log",
    });
    log.id = created.id;

    // see the prepared rename inside the failing mutation, and the cancelled one after it
    await expect(
        execute("export", { requestId: RequestId.create(world), id: plan.id }),
    ).rejects.toThrow("export failed");
    const after = await execute("get", { id: created.id });

    expect({ seen, title: after.title }).toEqual({ seen: ["prepared"], title: "cancelled" });
});

test("deny a creation before its handler", async () => {
    // serve task versions whose handler refuses every creation
    const simulation = testSimulation();
    const world = simulation.environment("test");
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const guarded = taskVersion.implement({
        methods: {
            create: {
                authorize: async () => {
                    throw ObjectError.of(
                        "OBJECT_BLOCKED",
                        "cannot create task: the handler refused",
                    );
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, guarded, taskCopy, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    const access = (user: Identifier<"user">) =>
        userContext(user, spaceId, { environment: world }).access();
    const created = await store
        .mutate(access(users.frank), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);
    const version = taskVersion.call("create", {
        spaceId,
        parent: { id: created.id },
        title: "Draft",
    });
    const create = (user: Identifier<"user">) =>
        refusal(
            store
                .mutate(access(user), { id: RequestId.create(world), calls: [version] })
                .then(([written]) => written),
        );

    // deny grace before the handler, and let the handler refuse frank
    expect([await create(users.grace), await create(users.frank)]).toEqual([
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `task '${created.id}' not found`],
        ["PRECONDITION_FAILED", "OBJECT_BLOCKED", "cannot create task: the handler refused"],
    ]);
});

test("settle after failed confirmation", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // record each version's external copy, failing the first confirmation after commit
    const external: string[] = [];
    let isSettling = false;
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => {
                    external.push(`copy ${context.input["title"]}`);

                    return `copy-${present(context.id, "the version's identifier")}`;
                },
                confirm: async (_call, prepared) => {
                    // fail the first confirmation, then confirm
                    if (!isSettling) {
                        isSettling = true;
                        throw new Error("confirmation failed");
                    }
                    external.push(`confirm ${prepared}`);
                },
                cancel: async (_call, prepared) => {
                    external.push(`release ${String(prepared)}`);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    let context = userContext(users.frank, spaceId, { environment: world });
    const created = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);

    // refuse a caller who may not write the task before any external work
    context = userContext(users.grace, spaceId, { environment: world });
    const version = { spaceId, parent: { id: created.id }, title: "Draft" };
    expect(
        await refusal(
            store
                .mutate(context.access(), {
                    id: RequestId.create(world),
                    calls: [copies.call("create", { ...version })],
                })
                .then(([written]) => written),
        ),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", `task '${created.id}' not found`]);
    expect(external).toEqual([]);

    // commit and retain the settlement despite a failed confirmation
    context = userContext(users.frank, spaceId, { environment: world });
    const drafted = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [copies.call("create", { ...version })],
        })
        .then(([written]) => written);
    const settled = await storage.database.select().from(settlement);
    expect([
        external,
        settled.map((row) => [row.method, row.target]),
        worldTelemetry(world).take(),
    ]).toEqual([
        ["copy Draft"],
        [["create", drafted.id]],
        [{ scope: "@destack/object", name: "Error", message: "confirmation failed" }],
    ]);

    // confirm it through the controller once its claim's grace passes
    await simulation.jump(world.clock.now() + 60_000);
    await settleControl(store);
    expect([external, await storage.database.select().from(settlement)]).toEqual([
        ["copy Draft", `confirm copy-${drafted.id}`],
        [],
    ]);
});

test("key prepared system work", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // key the external copy by the identifier the system creation takes
    const external: string[] = [];
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => {
                    const copy = `copy-${present(context.id, "the version's identifier")}`;
                    external.push(copy);

                    return copy;
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: task.package },
    });
    const created = await store
        .mutate(userContext(users.frank, spaceId, { environment: world }).access(), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);
    const [drafted] = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
        {
            id: RequestId.create(world),
            calls: [
                copies.call("create", {
                    ...copies.in(spaceId),
                    parent: { id: created.id },
                    title: "Draft",
                }),
            ],
        },
    );

    expect(external).toEqual([`copy-${present(drafted, "the copy").id}`]);
});

test("cancel overdue calls", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // store external copies by call key, pausing mid-copy
    const external: string[] = [];
    let during: () => Promise<void> = idle;
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => {
                    external.push(
                        `copy ${context.idempotencyKey === undefined ? "unkeyed" : "keyed"}`,
                    );
                    await during();

                    return present(context.idempotencyKey, "the copy's key");
                },
                confirm: async () => {
                    external.push("confirm prepared");
                },
                cancel: async (_call, prepared) => {
                    external.push(`cancel ${prepared === undefined ? "by key" : "prepared"}`);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const created = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);

    // cancel the reserved settlement mid-copy
    during = async () => {
        const reserved = await storage.database.select().from(settlement);
        await Settlement.recover(store, reserved);
    };
    const version = {
        spaceId,
        parent: { id: created.id },
        title: "Draft",
    };
    expect(
        await refusal(
            store
                .mutate(context.access(), {
                    id: RequestId.create(world),
                    calls: [copies.call("create", version)],
                })
                .then(([written]) => written),
        ),
    ).toEqual([
        "SERVICE_UNAVAILABLE",
        "SETTLEMENT_UNAVAILABLE",
        "settlement of 'task-copy.create' is unavailable: exceeded its settlement grace period",
    ]);

    // cancel it once by key
    expect([
        external,
        await storage.database.select().from(settlement),
        await storage.database.select().from(taskCopy.table),
    ]).toEqual([["copy keyed", "cancel by key"], [], []]);
});

test("run scoped mutations", async () => {
    // run in a world of its own
    const simulation = testSimulation();

    // create two tasks as their owner and archive one
    const { store, execute } = await serveTasks(simulation);
    const first = await execute("create", {
        requestId: RequestId.create(store.environment),
        title: "First",
    });
    await execute("create", { requestId: RequestId.create(store.environment), title: "Second" });
    await execute("archive", { requestId: RequestId.create(store.environment), id: first.id });

    // refuse the owner of the tasks, who is no owner of the space, on the space's tasks
    const refused = await refusal(
        execute("archiveAll", {
            requestId: RequestId.create(store.environment),
        }),
    );

    // archive the rest as the space, the owner of it
    const [archived] = await store.mutate(
        AccessContext.of(Caller.of(spacePrincipal(spaceId)), simulation.clock.now()),
        {
            id: RequestId.create(store.environment),
            calls: [task.call("archiveAll", task.in(spaceId))],
        },
    );
    const left = await execute("list", { where: { archived: false } });
    expect([refused, archived, left.items]).toEqual([
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'task.tidy' is forbidden: user 'universe/${users.frank}' cannot tidy tasks in '${spaceId}'`,
        ],
        { archived: 1 },
        [],
    ]);
});

test("draw deterministic identifiers", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // create two tasks under one request and draw under another, on each of two servers
    const [creation, drawing] = [RequestId.create(world), RequestId.create(world)];
    const run = async () => {
        const { store } = await serveTasks(simulation);
        const caller = AccessContext.of(
            Caller.of(principal.user.reference("universe", users.frank)),
            world.clock.now(),
        );
        const created = await store.mutate(caller, {
            id: creation,
            calls: [
                task.call("create", { ...task.in(spaceId), title: "First" }),
                task.call("create", { ...task.in(spaceId), title: "Second" }),
            ],
        });
        const [drawn] = await store.mutate(
            AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()),
            {
                id: drawing,
                calls: [folder.call("draw", folder.in(spaceId))],
            },
        );

        return [
            ...created.map((row) => schema.looseObject({ id: schema.string() }).parse(row).id),
            drawn,
        ];
    };
    const first = await run();
    const second = await run();

    // repeat every identifier and draw, each apart from the others
    const [one, two, drawn] = first;
    const { id, draws } = schema
        .object({ id: schema.string(), draws: schema.array(schema.number()) })
        .parse(drawn);
    expect({
        isRepeated: JSON.stringify(first) === JSON.stringify(second),
        distinct: new Set([one, two, id]).size + new Set(draws).size,
        isUnit: draws.every((draw) => draw >= 0 && draw < 1),
    }).toEqual({ isRepeated: true, distinct: 5, isUnit: true });
});

test("share procedures with declarations", () => {
    // implement the task type twice and change it once
    const implemented = [task.implement({}), task.implement({})];
    const changed = task.with({ methods: { ...task.methods } });

    // reuse the declared procedure in each implementation, and build the changed type's anew
    const declared = task.procedure("get");
    expect([
        ...implemented.map((type) => type.procedure("get") === declared),
        changed.procedure("get") === declared,
    ]).toEqual([true, true, false]);
});

test("predict custom methods carefully", () => {
    // predict only methods with a handler on the client
    const unhandled = method.mutation({ title: t`Unhandled`, permission: "archive" });
    const handled = unhandled.handle(async (context) => context.target);
    expect([
        unhandled.isPredicted,
        handled.isPredicted,
        Suspendable.method("suspend", { by: "update" }).isPredicted,
        Suspendable.method("resume", { by: "update" }).isPredicted,
    ]).toEqual([false, true, false, false]);
});

test("suspend and resume scopes", () => {
    // derive suspend and resume on a suspendable scope type
    const room = defineObject({
        name: "room",
        plural: "rooms",
        title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            permissions: ["read", "write", "manage"],
        },
        traits: [suspendable({ by: "manage", resume: "write" })],
    });
    const { suspend, resume } = room.methods;
    expect([suspend.permission, resume.permission]).toEqual(["manage", "write"]);
    expect(Object.keys(room.methods).toSorted()).toEqual([
        "get",
        "list",
        "resume",
        "suspend",
        "undo",
    ]);
});

/** Serve tasks, remarks, versions and folders in a space to a scenario's caller. */
async function serveTasks(simulation: Simulation) {
    // run in the test's world
    const { clock } = simulation;
    const world = simulation.environment("test");

    // store the space's objects in a migrated database
    const database = await openTaskDatabase(world);

    // handle archiving
    const handled = handleArchive();

    // decide as the current user, through the current delegate
    let current = users.frank;
    let agent: Subject | undefined;
    let granted: Grant | undefined;
    const sign = () =>
        userContext(current, spaceId, {
            environment: world,
            assurance: { level: 1, authenticatedAt: world.clock.now() },
            ...(agent === undefined || granted === undefined
                ? {}
                : {
                      actors: [agent],
                      grants: [granted],
                  }),
        });
    let context = sign();

    // serve the objects at a fixed time, recording each audited change in the outbox
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([handled, remark, taskVersion, handleDraw(), invitation, relationship]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: {
            package: task.package,
        },
    });

    return {
        store,
        database,
        clock,
        environment: world,
        /** Read the callers' audited actions. */
        events: () => auditedActions(database, "caller"),
        /** Read the system's audited actions. */
        purges: () => auditedActions(database, "component"),
        /** Read the watermarks the current caller's requests arrived at. */
        observed: () => context.observed,
        /** Execute a task method as the current caller. */
        execute: <Name extends CallableName<typeof handled>>(
            name: Name,
            input: NoInfer<RequestInput<typeof handled, Name>>,
        ) => request(store, handled, name, spaceId, input, context),
        /** Execute an invitation method as the current caller. */
        invite: <Name extends CallableName<typeof invitation>>(
            name: Name,
            input: NoInfer<RequestInput<typeof invitation, Name>>,
        ) => request(store, invitation, name, spaceId, input, context),
        /** Execute a relationship method as the current caller. */
        relate: <Name extends CallableName<typeof relationship>>(
            name: Name,
            input: NoInfer<RequestInput<typeof relationship, Name>>,
        ) => request(store, relationship, name, spaceId, input, context),
        /** Act as a user. */
        act: (user: Identifier<"user">) => {
            current = user;
            context = sign();
        },
        /** Act through a delegate under a stored grant of some permissions, or directly. */
        delegate: async (delegate: Subject | undefined, permissions: GrantPermission[]) => {
            // store the current user's grant to the delegate
            agent = delegate;
            if (delegate !== undefined) {
                const delegator = principal.user.reference("universe", current);
                const access = new TestAccess(database, world);
                granted = await access.replicateGrant(
                    delegator,
                    delegate,
                    permissions,
                    world.clock.now(),
                    grantId,
                );
                await access.approve(delegate);
            }
            context = sign();
        },
    };
}

test("key the call's place", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // copy each version under its call's key, failing the first attempt after the copy
    const keys: string[] = [];
    let isFailing = true;
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => {
                    const key = present(context.idempotencyKey, "the call's key");
                    keys.push(key);
                    if (isFailing) {
                        isFailing = false;
                        throw CallError.http("SERVICE_UNAVAILABLE", { message: "copy failed" });
                    }

                    return key;
                },
                confirm: async () => {},
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const created = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);

    // retry the failed creation under the same request with the same key both times
    const version = {
        spaceId,
        parent: { id: created.id },
        title: "Draft",
    };
    const requestId = RequestId.create(world);
    expect(
        await refusal(
            store
                .mutate(context.access(), {
                    id: requestId,
                    calls: [copies.call("create", version)],
                })
                .then(([written]) => written),
        ),
    ).toEqual(["SERVICE_UNAVAILABLE", "SERVICE_UNAVAILABLE", "copy failed"]);
    await store
        .mutate(context.access(), {
            id: requestId,
            calls: [copies.call("create", version)],
        })
        .then(([written]) => written);
    expect(keys).toEqual([`${requestId}/0`, `${requestId}/0`]);
});

test("settle work once per call", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    // copy under each call's key, confirming each copy
    const confirmed: unknown[] = [];
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => present(context.idempotencyKey, "the call's key"),
                confirm: async (_call, prepared) => {
                    confirmed.push(prepared);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: {
            package: task.package,
        },
    });
    const context = userContext(users.frank, spaceId, { environment: world });
    const created = await store
        .mutate(context.access(), {
            id: RequestId.create(world),
            calls: [task.call("create", { spaceId, title: "Plan" })],
        })
        .then(([written]) => written);

    // create two copies of one title in one mutation, each confirmed under a new key, no settlement
    const copy = { spaceId, parent: { id: created.id }, title: "Draft" };
    const requestId = RequestId.create(world);
    await store.mutate(context.access(), {
        id: requestId,
        calls: [copies.call("create", copy), copies.call("create", copy)],
    });
    expect([confirmed, await storage.database.select().from(settlement)]).toEqual([
        [`${requestId}/0`, `${requestId}/1`],
        [],
    ]);
});

test("read an object while preparing a call", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");
    const database = await openTaskDatabase(world);

    // prepare each copy from the title of its task
    const confirmed: unknown[] = [];
    const copies = taskCopy.implement({
        methods: {
            create: {
                prepare: async (context) => {
                    const { id } = context.input.parent;
                    const read = await context.query(
                        context.caller,
                        task.call("get", { spaceId, id: task.identifier(id) }),
                    );

                    return read.title;
                },
                confirm: async (_call, prepared) => {
                    confirmed.push(prepared);
                },
            },
        },
    });
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([task, remark, taskVersion, copies, folder]),
        callKey: testCallKey,
        events: await testEvents(database, world),
        origin: { package: task.package },
    });

    // copy a task, whose title the copy confirms
    const context = userContext(users.frank, spaceId, { environment: world });
    const [created] = await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [task.call("create", { spaceId, title: "Plan" })],
    });
    await store.mutate(context.access(), {
        id: RequestId.create(world),
        calls: [copies.call("create", { spaceId, parent: { id: created.id }, title: "Draft" })],
    });
    expect(confirmed).toEqual(["Plan"]);
});

/** Wait for nothing, until a test pauses a call in its place. */
async function idle(): Promise<void> {}

/** Open a migrated database with the scenario's space until the test finishes. */
async function openTaskDatabase(world: Environment) {
    const storage = await TestDatabase.create(objectDatabase, {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);

    return storage.database;
}

/** Handle the task's archive method by marking its row archived. */
/** Handle drawing an identifier and two numbers from a call's request. */
function handleDraw() {
    return folder.implement({
        methods: {
            draw: async (call) => ({
                id: await call.deriveId(task.identity),
                draws: [await call.random(), await call.random()],
            }),
        },
    });
}

/** Implement the task's archive method by setting its archived field. */
function handleArchive() {
    return task.implement({
        methods: {
            archive: (call) => call.update({ archived: true }),
            archiveAll: async (call) => {
                // archive every open task of the scope in the call's transaction
                const scope = schema.identifier("space").parse(call.scope);
                const open = await call.read(task).findMany({ where: { scope, archived: false } });
                await call.mutate(
                    call.caller,
                    open.map((row) => task.call("archive", task.target(row))),
                );

                return { archived: open.length };
            },
        },
    });
}

test("refuse unknown phases", () => {
    // pass phases the compiler cannot see, as an untyped caller would
    const phases = { expand: async () => [], handler: async () => ({}) };

    expect(() => {
        // pass the misspelled phase through a variable, as excess keys reach it from code
        const methods = { archive: phases };
        task.implement({ methods }).requireValid();
    }).toThrow(new TypeError("a method's handler has no phase 'handler'"));
});

test("refuse a method that its server does not authorize", () => {
    // declare a scoped query that only its server decides
    const letter = defineObject(
        {
            name: "letter",
            plural: "letters",
            title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
            scope: space,
            fields: { text: field.string() },
            access: { permissions: { read: none() } },
        },
        (declared) => ({
            measure: declared.query({
                title: t.context("action")`Count`,
                permission: "read",
                target: "scope",
                authorization: "server",
                output: schema.number(),
            }),
        }),
        {
            package: PackageVersion.parse({
                id: "package-01996ab0-0000-7000-8000-0000000000f7",
                name: "@example/letters",
                version: "2026.10.0",
            }),
        },
    );

    // refuse a handler without the phase
    expect(() => {
        const measure = { handle: async () => await Promise.resolve(1) };
        letter.implement({ methods: { measure } }).requireValid();
    }).toThrow(new TypeError("a method that its server authorizes needs an authorize phase"));
});

/** Declare a method with an address field as its input, and write how it ends. */
function declare(
    builder: "query" | "mutation" | "stream",
    name: "id" | "revision",
    authorization?: "create",
): string {
    try {
        method[builder]({
            title: t.context("action")`Count`,
            permission: "read",
            target: "scope",
            ...(authorization === undefined ? {} : { authorization }),
            input: schema.object({ [name]: schema.string() }),
            output: schema.null(),
        });

        return "valid";
    } catch (error) {
        return String(error);
    }
}
