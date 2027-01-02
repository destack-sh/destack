import { installation } from "@destack/installation/object";
import { SpaceProjector } from "../space/placement.ts";
import { ApprovalChange, approval, grant, grantRequest, field } from "@destack/object";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { eq, Expression, sql, Table } from "@destack/db";
import { PackageVersion, PackageId, type Sandbox } from "@destack/package";
import { job } from "@destack/workflow";
import { BucketKind } from "@destack/bucket/declare";
import settingPackage from "@destack/setting/package";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { testHost } from "@destack/test/host";
import { MemoryBuild } from "@destack/package/manifest";
import { Plan } from "@destack/resource";
import { Scope, RequestId } from "@destack/sync";
import { expect, refusal, single, test } from "@destack/test";
import { canonicalize, Digest, nth, Identifier, present, schema } from "@destack/schema";
import { Entitlement, subscription } from "@destack/finance/object";
import { TestPlan } from "@destack/finance/test/plan";
import {
    AccessContext,
    accessGrant,
    Grant,
    Caller,
    principal,
    accessRole,
    accessRolePermission,
} from "@destack/access";
import { space, assignment, placement } from "@destack/account/object";
import * as object from "@destack/installation/object";
import * as accountObject from "@destack/account/object";
import {
    readInstalled,
    ids,
    TestRuntime,
    TestSpace,
    fixtureSource,
    causeOf,
} from "../test/index.ts";
import { argument, plural, t } from "@destack/locale";

import {
    applicationRows,
    applications,
    archiveBucket,
    ConnectionKind,
    type Declaration,
    dependencyBuild,
    deployments,
    installations,
    installNotes,
    main,
    notesBuild,
    noteType,
    openSpace,
    readiness,
    recordBuild,
    requesting,
    revisionOf,
    selectBinding,
    VAULT,
    VaultKind,
} from "../test/deployment.ts";

test("retain old columns until a purge", async () => {
    // run the first revision of notes whose notes have a color
    const { fixture, approve } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [
        noteType({ body: field.string().optional(), color: field.string().optional() }),
    ];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // deploy a second revision that drops the color in a new edition next to the first, and plan while the first drains
    declared = [noteType({ body: field.string().optional() }, { convert: { 2: {} } })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // approve the installation's upgrade, which converts callers' inputs to the new edition
    await approve(ids.notes);
    await fixture.simulation.idle();
    const [stored] = await database.select().from(object.database.table);
    const [first] = await deployments(fixture);
    const ready = present(stored, "main");

    // expect main synced with the color
    const color = sql`SELECT count(color) FROM ${sql.relation("example__notes__note")}`;
    const hasColor = () => database.exists(color).catch(() => false);
    expect({
        isAppliedAfterRetirement:
            ready.updatedAt >= present(first?.retiredAt, "the first retirement"),
        retired: [causeOf(object.database, ready).reason, ready.plan],
        hasColor: await hasColor(),
    }).toEqual({
        isAppliedAfterRetirement: true,
        retired: [null, null],
        hasColor: true,
    });

    // drop the color on purge
    const store = await fixture.store();
    await store.mutate(store.as(object.database), {
        id: RequestId.create(store.environment),
        calls: [
            object.database.call("purge", {
                ...object.database.target(ready),
                packageId: ids.package,
            }),
        ],
    });
    await fixture.simulation.idle();
    expect(await hasColor()).toBe(false);
});

test("open spaces with renamed fields", async () => {
    // run notes with a body and a color
    const { fixture, approve } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const first = noteType({ body: field.string().optional(), color: field.string().optional() });
    await installNotes(fixture, ids.notes, await notesBuild([first], crypto));
    await fixture.simulation.idle();

    // deploy a release that renames the body and removes the color
    const convert = { 2: { text: Expression.column("body") } };
    const later = noteType({ text: field.string().optional() }, { convert });
    await recordBuild(fixture, await notesBuild([later], crypto));
    await approve(ids.notes);
    await fixture.simulation.idle();

    // start the space twice
    const starts: unknown[] = [];
    for (let count = 0; count < 2; count += 1) {
        const refused = await TestSpace.refusals(fixture.restart({}));
        await fixture.simulation.idle();
        const columns = await fixture.database.all(
            sql`SELECT name FROM pragma_table_info('example__notes__note') WHERE name IN ('body', 'color', 'text') ORDER BY name`,
        );
        starts.push({ refused, columns: columns.map(({ name }) => name) });
    }

    // expect every column until a purge
    const opened = { refused: [], columns: ["body", "color", "text"] };
    expect(starts).toEqual([opened, opened]);
});

test("wait for approval on a lossy type change", async () => {
    // run notes whose size is text
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [noteType({ size: field.string().optional() })];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // change the size to a number without a conversion
    declared = [noteType({ size: field.integer().optional() }, { version: "2026.10.0" })];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const manager = fixture.as(fixture.owner.subject).client(installationPackage);
    const planned = await manager.installation.plan({ scope: ids.space, id: ids.notes });
    expect(planned?.deletions).toEqual([{ ...NOTES, field: "size", isPartial: true }]);
    const stored = nth(await database.select().from(object.database.table), 0);

    // expect main waiting on the change
    expect({
        cause: causeOf(object.database, stored),
        plan: stored.plan,
    }).toEqual({
        cause: { message: "waiting for approval of 2 steps", reason: "AwaitingApproval" },
        plan: {
            steps: [
                {
                    action: "delete",
                    detail: "stop the consumers needing 1 draining states",
                    risk: "backward-incompatible",
                    target: "consumer/Draining",
                },
                {
                    action: "replace",
                    detail: "rebuild table: change size",
                    fields: {
                        size: {
                            before: {
                                kind: "text",
                                name: "size",
                                nullable: true,
                                type: "text",
                                value: {
                                    $schema: "https://json-schema.org/draft/2020-12/schema",
                                    type: "string",
                                },
                            },
                            after: {
                                kind: "integer",
                                name: "size",
                                nullable: true,
                                type: "integer",
                                value: {
                                    $schema: "https://json-schema.org/draft/2020-12/schema",
                                    maximum: Number.MAX_SAFE_INTEGER,
                                    minimum: -Number.MAX_SAFE_INTEGER,
                                    type: "integer",
                                },
                            },
                        },
                    },
                    risk: "destructive",
                    target: "table/example__notes__note",
                },
            ],
        },
    });
});

/** Read the plan notes waits for, with the sentence its approver reads. */
async function waitingChanges(fixture: TestSpace) {
    const [row] = await fixture.database
        .select({ rollout: installation.table.rollout, changes: installation.table.changes })
        .from(installation.table)
        .where(eq(installation.table.id, ids.notes));
    const { rollout, changes } = present(row, "the installation");

    return {
        rollout,
        line: ApprovalChange.write(
            present(changes, "the changes"),
            Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" }),
        ),
    };
}

test("withdraw a replaced plan's request", async () => {
    // run notes whose size and rank are texts, then wait on changing the size to a number
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [
        noteType({ size: field.string().optional(), rank: field.string().optional() }),
    ];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    declared = [
        noteType(
            { size: field.integer().optional(), rank: field.string().optional() },
            { version: "2026.10.0" },
        ),
    ];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const first = await database
        .select({ state: grantRequest.table.state, permissions: grantRequest.table.permissions })
        .from(grantRequest.table);
    const asked = present(nth(nth(first, 0).permissions, 0).where, "the first rollout")["rollout"];
    const before = await waitingChanges(fixture);

    // replace the waiting plan with one that changes the rank
    declared = [
        noteType(
            { size: field.string().optional(), rank: field.integer().optional() },
            { version: "2026.11.0" },
        ),
    ];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const second = await database
        .select({ state: grantRequest.table.state, permissions: grantRequest.table.permissions })
        .from(grantRequest.table);

    // expect the first request withdrawn and one open for the new plan
    const requests = second
        .map(({ state, permissions }) => ({
            state,
            isFirst: nth(permissions, 0).where?.["rollout"] === asked,
        }))
        .toSorted((left, right) => left.state.localeCompare(right.state));
    const latest = nth(
        present(
            second.find(({ state }) => state === "open"),
            "the request",
        ).permissions,
        0,
    ).where?.["rollout"];
    const after = await waitingChanges(fixture);
    expect({ first: first.map(({ state }) => state), requests, before, after }).toEqual({
        first: ["open"],
        before: { rollout: asked, line: "Deletes some values of size in notes" },
        after: { rollout: latest, line: "Deletes some values of rank in notes" },
        requests: [
            { state: "open", isFirst: false },
            { state: "withdrawn", isFirst: true },
        ],
    });
});

test("convert narrowed values", async () => {
    // run the first revision of notes whose modes include emacs
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const first = noteType({ mode: field.enum(["standard", "vim", "emacs"]) });
    const narrowed = noteType(
        { mode: field.enum(["standard", "vim"]) },
        {
            version: "2026.10.0",
            convert: {
                2: {
                    mode: Expression.case(
                        Expression.column("mode"),
                        [{ when: "emacs", then: Expression.literal("standard") }],
                        Expression.column("mode"),
                    ),
                },
            },
        },
    );
    let declared: readonly Declaration[] = [first];
    await installNotes(fixture, ids.notes, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const original = nth(await deployments(fixture), 0);
    await fixture.simulation.idle();

    // follow the narrowing revision
    await fixture.simulation.sleep(1);
    declared = [narrowed];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();
    const [retired] = await database
        .select({ retiredAt: object.deployment.table.retiredAt })
        .from(object.deployment.table)
        .where(eq(object.deployment.table.id, original.id));
    const stored = nth(await database.select().from(object.database.table), 0);

    // deploy the replacement once main applied its converted tables
    await fixture.simulation.idle();
    const statuses = (await deployments(fixture)).map(({ id, status }) => ({ id, status }));

    // expect the recreation without approval
    expect({
        isStoppedBeforeConverted:
            present(retired?.retiredAt, "the first retirement") <= stored.updatedAt,
        converted: [causeOf(object.database, stored).reason, stored.plan],
        statuses: statuses.map((entry) => entry.status),
    }).toEqual({
        isStoppedBeforeConverted: true,
        converted: [null, null],
        statuses: ["retired", "active"],
    });
});

test("keep a release serving past a failed migration", async () => {
    // run notes with one note
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    let declared: readonly Declaration[] = [noteType({ body: field.string().optional() })];
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild(declared, fixture.environment.crypto),
    );
    await fixture.simulation.idle();
    const note = sql.relation("example__notes__note");
    const pragma = schema.object({
        name: schema.string(),
        type: schema.string(),
        notnull: schema.number(),
        dflt_value: schema.string().nullable(),
    });
    const columns = schema
        .array(pragma)
        .parse(
            await database.all(
                sql`SELECT name, type, "notnull", dflt_value FROM pragma_table_info('example__notes__note')`,
            ),
        );
    const required = columns.filter((column) => column.notnull === 1 && column.dflt_value === null);
    const values = required.map((column) => (column.type === "INTEGER" ? 0 : `${column.name}-1`));
    const names = sql.join(
        required.map((column) => sql.identifier(column.name)),
        sql`, `,
    );
    const row = sql.join(values, sql`, `);
    await database.transaction((transaction) =>
        transaction.run(sql`INSERT INTO ${note} (${names}) VALUES (${row})`),
    );

    // follow a release with an invalid priority
    await fixture.simulation.sleep(1);
    declared = [
        noteType(
            { body: field.string().optional(), priority: field.enum(["low", "high"]) },
            { convert: { 2: { priority: Expression.literal("urgent") } } },
        ),
    ];
    await recordBuild(fixture, await notesBuild(declared, fixture.environment.crypto));
    await fixture.simulation.idle();

    // expect the first release to serve
    const refused = fixture.takeRefusals().map(([code, reason]) => [code, reason]);
    const record = nth(await database.select().from(object.database.table), 0);
    const installed = await installations(fixture).get({ scope: ids.space, id: notes.id });
    expect({
        refused,
        main: [
            causeOf(object.database, record).reason,
            (await database.select().from(object.databaseState.table)).map((state) => state.status),
        ],
        notes: causeOf(installation, installed).reason,
        statuses: (await deployments(fixture)).map((entry) => entry.status),
    }).toEqual({
        refused: [["PRECONDITION_FAILED", "PLAN_BLOCKED"]],
        main: ["Failed", ["applied", "failed"]],
        notes: "PLAN_BLOCKED",
        statuses: ["active"],
    });
});

test("grant requested permissions", async () => {
    // install notes requesting reading the space and reading where people receive notifications
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const contact = accountObject.user.permission("contact");
    const request = requesting({
        space: { space: [space.permission("read")], universe: [contact] },
    });
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );

    // apply it on a bun machine
    await fixture.simulation.idle();

    // read the installation's role in its space with its permissions, and the space's grants
    const installed = principal.installation.reference(ids.space, notes.id);
    const roles = async () =>
        (
            await database
                .select({
                    scope: accessRole.scope,
                    name: accessRole.name,
                    type: accessRolePermission.type,
                    permission: accessRolePermission.name,
                })
                .from(accessRole)
                .innerJoin(accessRolePermission, eq(accessRolePermission.roleId, accessRole.id))
                .where(eq(accessRole.name, `installation/${notes.id}`))
        ).map((row) => Object.values(row));
    const grants = async () =>
        (await database.select().from(accessGrant))
            .map((each) => Table.record(accessGrant, each))
            .map((row) => ({
                delegator: row.delegator,
                delegate: row.delegate,
                permissions: row.permissions,
            }));
    const granted = { roles: await roles(), grants: await grants() };

    // uninstall it
    await installations(fixture).delete({ scope: ids.space, id: notes.id });
    await fixture.simulation.idle();
    expect({
        granted,
        dropped: { roles: await roles(), grants: await grants() },
    }).toEqual({
        granted: {
            roles: [[ids.space, `installation/${notes.id}`, "space", "read"]],
            // grant the universe-scoped request on the space's authority, in every scope
            grants: [
                {
                    delegator: principal.space.reference(Scope.universe.id, ids.space),
                    delegate: installed,
                    permissions: [{ permission: contact }],
                },
            ],
        },
        dropped: { roles: [], grants: [] },
    });
});

/** Run notes with a revision asking to read the space, and read its rollout request. */
async function holdForAccess() {
    // run notes, then hold the next release's revision asking to read the space
    const { fixture, store } = await openSpace(TestRuntime);
    const { database } = fixture;
    const { crypto } = fixture.environment;
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, requesting({})], crypto),
    );
    await fixture.simulation.idle();
    const first = await readInstalled(database, notes.id);
    const request = requesting({ space: { space: [space.permission("read")] } });
    await recordBuild(
        fixture,
        await notesBuild([main, request], crypto, {}, ["main"], {}, "2026.10.0"),
    );
    await fixture.simulation.idle();

    // read the grant request its rollout opened and the one approval it asks
    const [rolled] = await database
        .select()
        .from(object.installation.table)
        .where(eq(object.installation.table.id, notes.id));
    const opened = Table.record(
        grantRequest.table,
        single(
            await database
                .select()
                .from(grantRequest.table)
                .where(eq(grantRequest.table.parentId, present(rolled, "the rollout").id)),
        ),
    );
    const asked = Table.record(
        approval.table,
        single(
            await database
                .select()
                .from(approval.table)
                .where(eq(approval.table.parentId, opened.id)),
        ),
    );

    // decide it as the space's owner
    const decide = async (decision: "approve" | "reject") => {
        const owner = fixture.owner.subject;
        await store.mutate(AccessContext.of(Caller.of(owner), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [approval.call(decision, approval.target(asked))],
        });
        await fixture.simulation.idle();
    };

    return { fixture, database, notes, first, opened, asked, decide };
}

test("grant held access on approval", async () => {
    // hold a revision asking to read the space, and read the plan it waits on
    const { fixture, database, notes, opened, asked, decide } = await holdForAccess();
    const held = await readInstalled(database, notes.id);
    const plan = present(held.plan, "the waiting plan");

    // read the installation's role permissions before the approval
    const roles = async () =>
        (
            await database
                .select({ permission: accessRolePermission.name })
                .from(accessRole)
                .innerJoin(accessRolePermission, eq(accessRolePermission.roleId, accessRole.id))
                .where(eq(accessRole.name, `installation/${notes.id}`))
        ).map((row) => row.permission);
    const before = await roles();

    // approve it as a manager, then deploy the approved plan
    await decide("approve");
    await fixture.simulation.idle();
    const [decided] = await database
        .select()
        .from(grantRequest.table)
        .where(eq(grantRequest.table.id, opened.id));
    const applied = await readInstalled(database, notes.id);

    // expect the plan to wait, the managers asked for it, and the plan applied once granted
    const joined = {
        steps: plan.steps.map((step) => ({
            ...step,
            target: step.target.replace("/release/2026.10.0", ""),
        })),
    };
    const digest = await Plan.digest(joined, fixture.environment.crypto);
    expect({
        held: [causeOf(installation, held).reason, plan],
        before,
        asked: asked.approver,
        request: [opened.delegate, opened.permissions, held.rollout],
        state: decided?.state,
        applied: [object.Installation.revision(applied)?.id === applied.desired?.id, await roles()],
    }).toEqual({
        held: [
            "AwaitingApproval",
            {
                steps: [
                    {
                        action: "grant",
                        target: `installation/notes/release/2026.10.0/access/space/space/${space.permission("read").packageId}/space/read`,
                        risk: "privileged",
                        detail: "request read on space",
                    },
                ],
            },
        ],
        before: [],
        asked: { ...principal.space.reference(Scope.universe.id, ids.space), relation: "manage" },
        request: [
            principal.installation.reference(ids.space, notes.id),
            [
                {
                    permission: installation.permission("apply"),
                    scope: ids.space,
                    objectId: notes.id,
                    where: { rollout: digest, "version-type": "build" },
                },
            ],
            digest,
        ],
        state: "approved",
        applied: [true, ["read"]],
    });
});

/** The access a later release of notes asks for: to read the space. */
const READING = { space: { space: [space.permission("read")] } };

/** Follow the latest release of notes, run at its first one. */
async function followNotes(declared: readonly Declaration[] = [main, requesting({})]) {
    // publish the first release, and install notes from its channel
    const { fixture, approve, store } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const build = async (next: readonly Declaration[], version: string) =>
        await notesBuild(next, crypto, {}, ["main"], {}, version);
    await fixture.publish(await build(declared, "2026.12.2"));
    const { id } = await installations(fixture).create({
        scope: ids.space,
        packageId: ids.package,
        name: "notes",
        source: { kind: "channel", channel: "latest" },
        trust: "untrusted",
    });
    await fixture.simulation.idle();
    const first = await readInstalled(fixture.database, id);

    return { fixture, approve, build, id, first, store };
}

/** Read what an installation waits for, the steps it asks, and the revisions it runs and serves. */
async function readHeld(fixture: TestSpace, id: Identifier<"installation">) {
    await fixture.simulation.idle();
    const held = await readInstalled(fixture.database, id);

    return {
        cause: causeOf(installation, held).reason,
        steps: held.plan?.steps.map((step) => step.detail) ?? [],
        deployed: object.Installation.revision(held)?.id,
        current: held.current?.id,
    };
}

/** Expect an installation to wait for its access while it runs and serves its first revision. */
function waitingAt(first: object.Installation) {
    return {
        cause: "AwaitingApproval",
        steps: ["request read on space"],
        deployed: first.desired?.id,
        current: first.desired?.id,
    };
}

test("wait for approval on access a followed release adds", async () => {
    // publish a release asking to read the space, then approve it
    const { fixture, approve, build, id, first } = await followNotes();
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));
    const held = await readHeld(fixture, id);
    await approve(id);
    const approved = await readHeld(fixture, id);
    const next = await readInstalled(fixture.database, id);

    // run the first release until the approval
    expect({ held, approved }).toEqual({
        held: waitingAt(first),
        approved: { cause: null, steps: [], deployed: next.desired?.id, current: next.desired?.id },
    });
    expect(next.desired?.id).not.toBe(first.desired?.id);
});

test("ask again for a release with the same plan", async () => {
    // publish a release asking to read the space, then a later one asking the same
    const { fixture, approve, build, id, first } = await followNotes();
    const asking = [main, requesting(READING)];
    await fixture.publish(await build(asking, "2026.12.3"));
    await fixture.simulation.idle();
    const earlier = await readInstalled(fixture.database, id);
    await fixture.publish(await build(asking, "2026.12.4"));
    const held = await readHeld(fixture, id);
    const later = await readInstalled(fixture.database, id);
    const requests = await fixture.database.select().from(grantRequest.table);

    // approve the later one
    await approve(id);
    const approved = await readHeld(fixture, id);
    const asked = requests.map(({ state, permissions }) => ({
        state,
        where: permissions.map((each) => each.where),
    }));

    // expect one plan asked for each version, and only the later one open
    const rollout = present(asked[0]?.where[0], "the condition")["rollout"];
    expect({
        held,
        approved: approved.cause,
        asked: asked.toSorted((left, right) => left.state.localeCompare(right.state)),
    }).toEqual({
        held: waitingAt(first),
        approved: null,
        asked: [
            {
                state: "open",
                where: [{ rollout, "version-type": "release", "version-id": later.version?.id }],
            },
            {
                state: "withdrawn",
                where: [{ rollout, "version-type": "release", "version-id": earlier.version?.id }],
            },
        ],
    });
});

test("ask again for a release after an earlier one", async () => {
    // approve a release asking to read the space
    const { fixture, approve, build, id, first } = await followNotes();
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));
    await fixture.simulation.idle();
    await approve(id);
    const approved = await readHeld(fixture, id);

    // run the first release again, then follow the channel back
    const select = async (source: object.Installation["source"]) => {
        await installations(fixture).update({ scope: ids.space, id, source });

        return await readHeld(fixture, id);
    };
    const earlier = await select({ kind: "release", version: "2026.12.2" });
    const held = await select({ kind: "channel", channel: "latest" });
    const requests = await fixture.database.select().from(grantRequest.table);

    // approve it a second time
    await approve(id);
    const again = await readHeld(fixture, id);

    // expect a second question, as the earlier release gave the access back
    expect({
        causes: [approved.cause, earlier.cause, again.cause],
        held,
        states: requests.map((each) => each.state).toSorted(),
    }).toEqual({
        causes: [null, null, null],
        held: waitingAt(first),
        states: ["approved", "open"],
    });
});

test("ask again over the question of an earlier engine", async () => {
    // wait on a release, its question bound to the plan alone as an earlier engine wrote it
    const { fixture, build, id, first } = await followNotes();
    const { database } = fixture;
    const asking = [main, requesting(READING)];
    await fixture.publish(await build(asking, "2026.12.3"));
    await fixture.simulation.idle();
    const [asked] = await database.select().from(grantRequest.table);
    const { rollout } = present(
        nth(present(asked, "the question").permissions, 0).where,
        "its plan",
    );
    const permissions = present(asked, "the question").permissions.map((each) => ({
        ...each,
        where: { rollout: Digest.parse(rollout) },
    }));
    await database.transaction(async (transaction) => {
        await transaction.update(grantRequest.table).set({ permissions });
    });

    // publish a later release
    await fixture.publish(await build(asking, "2026.12.4"));
    const held = await readHeld(fixture, id);
    const requests = await database.select().from(grantRequest.table);

    // expect the first question withdrawn, and the later release waiting on its own
    expect({ held, states: requests.map((each) => each.state).toSorted() }).toEqual({
        held: waitingAt(first),
        states: ["open", "withdrawn"],
    });
});

test("withdraw a question while the source names no release", async () => {
    // wait on a release, then select one that nobody has published
    const { fixture, build, id } = await followNotes();
    const asking = [main, requesting(READING)];
    await fixture.publish(await build(asking, "2026.12.3"));
    await fixture.simulation.idle();
    const states = async () => {
        await fixture.simulation.idle();
        const requests = await fixture.database.select().from(grantRequest.table);

        return requests.map((each) => each.state).toSorted();
    };
    const waiting = await states();
    const source = { kind: "release", version: "2026.12.4" } as const;
    await installations(fixture).update({ scope: ids.space, id, source });
    const unpublished = await states();

    // follow the channel again, which asks anew
    const followed = { kind: "channel", channel: "latest" } as const;
    await installations(fixture).update({ scope: ids.space, id, source: followed });
    const again = await states();

    expect({ waiting, unpublished, again }).toEqual({
        waiting: ["open"],
        unpublished: ["withdrawn"],
        again: ["open", "withdrawn"],
    });
});

test("refuse the grant of a build's plan for a release", async () => {
    // approve a build asking to read the space, then return to the channel
    const { fixture, approve, build, id, store } = await followNotes();
    const { database } = fixture;
    const asking = await build([main, requesting(READING)], "2026.12.3");
    await recordBuild(fixture, asking);
    await approve(id);
    const built = await readHeld(fixture, id);
    const source = { kind: "channel", channel: "latest" } as const;
    await installations(fixture).update({ scope: ids.space, id, source });
    await fixture.simulation.idle();

    // publish a release with the same plan
    await fixture.publish(asking);
    const held = await readHeld(fixture, id);
    const requests = await database.select().from(grantRequest.table);
    const rollouts = requests.map(({ permissions }) => permissions[0]?.where?.["rollout"]);
    const plan = Digest.parse(rollouts[0]);

    // grant the build's permission again, and apply by it as the installation acting for the space
    const approved = single(requests.filter((each) => each.state === "approved"));
    const delegator = principal.space.reference(Scope.universe.id, ids.space);
    const delegate = principal.installation.reference(ids.space, id);
    await store.mutate(AccessContext.of(Caller.of(delegator), store.clock.now()), {
        id: RequestId.create(store.environment),
        calls: [
            grant.call("merge", {
                ...grant.in(ids.space),
                delegate,
                permissions: approved.permissions,
            }),
        ],
    });
    const chain = { subject: delegator, actors: [delegate] };
    const caller = await Grant.chain(database.snapshot(), chain, store.clock.now());
    const refused = await refusal(
        store.mutate(AccessContext.of(caller, store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [
                installation.call("apply", {
                    ...installation.target({ scope: ids.space, id }),
                    plan,
                }),
            ],
        }),
    );

    // expect the release to wait on the same plan under a question of its own
    expect({
        built: built.cause,
        held: [held.cause, held.steps],
        states: requests.map((each) => each.state).toSorted(),
        isSamePlan: new Set(rollouts).size === 1,
        refused: refused.slice(0, 2),
    }).toEqual({
        built: null,
        held: ["AwaitingApproval", ["request read on space"]],
        states: ["approved", "open"],
        isSamePlan: true,
        refused: ["FORBIDDEN", "GRANT_DENIED"],
    });
});

test("rebind a running release while its update waits and once rejected", async () => {
    // hold a release asking to read the space
    const files: Declaration = {
        resource: BucketKind,
        name: "files",
        description: { name: "files", spec: {} },
    };
    const { fixture, build, id, first } = await followNotes([main, files, requesting({})]);
    const { database } = fixture;
    const before = await revisionOf(database, present(first.desired, "the first revision").id);
    await fixture.publish(await build([main, files, requesting(READING)], "2026.12.3"));
    await fixture.simulation.idle();

    // bind its files to a bucket, and read the build and the bucket it runs with
    const rebind = async (bucket: Identifier<"bucket">) => {
        await selectBinding(fixture, id, "files", { type: "bucket", id: bucket });
        const held = await readHeld(fixture, id);
        const running = await revisionOf(database, present(held.current, "the running revision"));

        return {
            cause: held.cause,
            isDeployed: held.deployed === held.current,
            build: running.buildId,
            files: running.bindings.flatMap((each) => (each.name === "files" ? [each.target] : [])),
        };
    };

    // bind another bucket while the update waits, then the first one after a rejection
    const { owned, archived } = await archiveBucket(fixture);
    const waiting = await rebind(archived);
    const [asked] = await database.select().from(approval.table);
    const owner = fixture.as(fixture.owner.subject).client(objectPackage);
    await owner.approval.reject({ scope: ids.space, id: present(asked, "the approval").id });
    await fixture.simulation.idle();
    const rejected = await rebind(owned);

    // expect the first build to run with each bucket
    const running = { isDeployed: true, build: before.buildId };
    expect([waiting, rejected]).toEqual([
        { ...running, cause: "AwaitingApproval", files: [archived] },
        { ...running, cause: "PLAN_BLOCKED", files: [owned] },
    ]);
});

test("wait for approval on access added to an unserved release", async () => {
    // deploy the first release without serving it
    const { fixture, build, id, first } = await followNotes();
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ currentId: null })
            .where(eq(installation.table.id, id));
    });

    // publish a release asking to read the space
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));

    expect(await readHeld(fixture, id)).toEqual(waitingAt(first));
});

test("wait for approval on access added to a release an earlier engine deployed", async () => {
    // read the first release's row as an earlier engine wrote it
    const { fixture, build, id, first } = await followNotes();
    await fixture.database.transaction(async (transaction) => {
        await transaction
            .update(installation.table)
            .set({ deployedId: null })
            .where(eq(installation.table.id, id));
    });

    // publish a release asking to read the space
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));

    expect(await readHeld(fixture, id)).toEqual(waitingAt(first));
});

test("wait for approval on access of a revision an earlier engine targeted", async () => {
    // hold a release asking to read the space
    const { fixture, build, id, first } = await followNotes();
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));
    await fixture.simulation.idle();
    const { generation } = await readInstalled(fixture.database, id);

    // write its row as an earlier engine left it, before and after a change of its settings
    const held: unknown[] = [];
    for (const next of [generation, generation + 1]) {
        await fixture.database.transaction(async (transaction) => {
            await transaction
                .update(installation.table)
                .set({
                    deployedId: null,
                    plan: null,
                    generation: next,
                    conditions: first.conditions,
                })
                .where(eq(installation.table.id, id));
        });
        held.push(await readHeld(fixture, id));
    }

    expect(held).toEqual([waitingAt(first), waitingAt(first)]);
});

test("wait for approval on access an earlier release adds", async () => {
    // select a build of an earlier version asking to read the space
    const { fixture, build, id, first } = await followNotes();
    await recordBuild(fixture, await build([main, requesting(READING)], "2026.12.1"));

    expect(await readHeld(fixture, id)).toEqual(waitingAt(first));
});

test("deploy an earlier release asking for less access", async () => {
    // run a release asking to read the space, then select an earlier version asking for nothing
    const { fixture, build, id, first } = await followNotes([main, requesting(READING)]);
    await recordBuild(fixture, await build([main, requesting({})], "2026.12.1"));
    const held = await readHeld(fixture, id);
    const { desired } = await readInstalled(fixture.database, id);

    expect(held).toEqual({ cause: null, steps: [], deployed: desired?.id, current: desired?.id });
    expect(desired?.id).not.toBe(first.desired?.id);
});

test("wait for approval on access of a release's first package declaration", async () => {
    // run a release without a package declaration, then publish one asking to read the space
    const { fixture, build, id, first } = await followNotes([main]);
    await fixture.publish(await build([main, requesting(READING)], "2026.12.3"));

    expect(await readHeld(fixture, id)).toEqual({
        ...waitingAt(first),
        steps: ["add package 'notes'", "request read on space"],
    });
});

test("wait for approval on a sandbox that a release widens", async () => {
    // publish a release that runs a command and uses the camera
    const { fixture, approve, build, id, first } = await followNotes();
    const widened: Sandbox = { run: { commands: ["git"] }, camera: {} };
    await fixture.publish(await build([main, requesting({}, widened)], "2026.12.3"));
    const held = await readHeld(fixture, id);
    await approve(id);
    const approved = await readHeld(fixture, id);
    const second = await readInstalled(fixture.database, id);

    // build the same release anew with one more command
    const run = { commands: ["git", "ssh"] };
    await recordBuild(
        fixture,
        await build([main, requesting({}, { ...widened, run })], "2026.12.3"),
    );
    const rebuilt = await readHeld(fixture, id);

    // expect each to wait at the revision before
    const running = second.desired?.id;
    expect({ held, approved, rebuilt }).toEqual({
        held: { ...waitingAt(first), steps: ["request command git", "request camera"] },
        approved: { cause: null, steps: [], deployed: running, current: running },
        rebuilt: { ...waitingAt(second), steps: ["request command ssh"] },
    });
});

test("deploy a release with a narrower sandbox", async () => {
    // run a release with two commands, then publish one with one of them
    const wide = requesting({}, { run: { commands: ["git", "ssh"] } });
    const narrow = requesting({}, { run: { commands: ["git"] } });
    const { fixture, build, id, first } = await followNotes([main, wide]);
    await fixture.publish(await build([main, narrow], "2026.12.3"));
    const held = await readHeld(fixture, id);
    const { desired } = await readInstalled(fixture.database, id);

    expect(held).toEqual({ cause: null, steps: [], deployed: desired?.id, current: desired?.id });
    expect(desired?.id).not.toBe(first.desired?.id);
});

test("run a release until the next one deploys", async () => {
    // publish a release declaring a mount, built without any workload
    const { fixture, id, first } = await followNotes();
    const { crypto } = fixture.environment;
    const mounts = { inbox: { path: "/inbox" } };
    const asked = requesting({});
    const mounted = { ...asked, description: { ...asked.description, mounts } };
    await fixture.publish(await notesBuild([main, mounted], crypto, {}, [], {}, "2026.12.3"));
    const held = await readHeld(fixture, id);

    expect({ held, refused: fixture.takeRefusals().length }).toEqual({
        held: { ...waitingAt(first), cause: "MOUNT_BLOCKED", steps: [] },
        refused: 1,
    });
});

test("fail a rejected plan", async () => {
    // hold a revision asking to read the space, then reject its plan as a manager
    const { fixture, database, notes, first, opened, decide } = await holdForAccess();
    await decide("reject");
    await fixture.simulation.idle();
    const held = await readInstalled(database, notes.id);
    const digest = Digest.parse(nth(opened.permissions, 0).where?.["rollout"]);

    // fail the installation with the rejection, still running the revision applied before
    expect({
        progress: [installation.progress(held), causeOf(installation, held).message],
        targeted: [held.desired?.id, held.deployed?.id],
    }).toEqual({
        progress: [
            "failed",
            `@destack/installation PLAN_BLOCKED: cannot approve plan '${digest}': was rejected, so change the installation for another plan`,
        ],
        targeted: [first.desired?.id, first.desired?.id],
    });
});

/** The first release of notes, whose modes include emacs. */
const MODES = noteType({ mode: field.enum(["standard", "vim", "emacs"]) });

/** A release of notes that converts its emacs notes. */
const NARROWED = noteType(
    { mode: field.enum(["standard", "vim"]) },
    {
        version: "2026.10.0",
        convert: {
            2: {
                mode: Expression.case(
                    Expression.column("mode"),
                    [{ when: "emacs", then: Expression.literal("standard") }],
                    Expression.column("mode"),
                ),
            },
        },
    },
);

/** A release of notes that adds a column. */
const EXTENDED = noteType(
    { mode: field.enum(["standard", "vim", "emacs"]), color: field.string().optional() },
    { version: "2026.10.0" },
);

/** The notes a plan is about, as an approver reads them. */
const NOTES = {
    title: {
        ...t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        values: { count: 2 },
    },
};

/** Update notes to a release that also asks to read the space, and read what runs around it. */
async function updateNotes(update: Declaration, workloads: readonly string[] = ["main"]) {
    // run the first release
    const { fixture, approve } = await openSpace(TestRuntime);
    const { crypto } = fixture.environment;
    const first = await notesBuild([MODES, requesting({})], crypto, {}, workloads);
    const { id } = await installNotes(fixture, ids.notes, first);
    await fixture.simulation.idle();

    // read the image, the servers, the database states and the columns it runs with
    const read = async () => {
        await fixture.simulation.idle();
        const { database } = fixture;
        const served = await fixture.space;
        const states = await database.select().from(object.databaseState.table);

        return {
            image: await served.running(
                database.snapshot(),
                ids.package,
                await readInstalled(database, id),
            ),
            servers: (await deployments(fixture)).map((entry) => [entry.id, entry.status]),
            states: states.map(({ state, phase, status }) => ({ state, phase, status })),
            columns: await database.all(
                sql`SELECT name FROM pragma_table_info('example__notes__note')`,
            ),
        };
    };
    const before = await read();

    // move it to the release that asks for more
    const next = await notesBuild(
        [update, requesting(READING)],
        crypto,
        {},
        workloads,
        {},
        "2026.10.0",
    );
    await recordBuild(fixture, next);
    const waiting = causeOf(installation, await readInstalled(fixture.database, id)).reason;

    // decide the update, or ask for it again, as the space's owner
    const decide = async (decision: "reject" | "request" | "approve") => {
        const [asked] = await fixture.database.select().from(approval.table);
        const owner = fixture.as(fixture.owner.subject).client(objectPackage);
        await owner.approval[decision]({
            scope: ids.space,
            id: present(asked, "the approval").id,
        });
        await fixture.simulation.idle();
        fixture.takeRefusals();
    };

    return { fixture, read, before, first, waiting, approve: () => approve(id), decide };
}

test("keep a release until its update is approved", async () => {
    // hold an update that converts the notes, and restart the machine while it waits
    const { fixture, read, before, waiting, approve } = await updateNotes(NARROWED);
    const held = await read();
    const manager = fixture.as(fixture.owner.subject).client(installationPackage);
    const planned = await manager.installation.plan({ scope: ids.space, id: ids.notes });
    await fixture.restart({});
    const restarted = await read();

    // approve it
    await approve();
    const approved = await read();

    // expect the first release untouched until the approval, then the second
    expect({ waiting, held, restarted }).toEqual({
        waiting: "AwaitingApproval",
        held: before,
        restarted: before,
    });
    expect({
        current: planned?.current,
        version: planned?.version,
        access: planned?.access,
        deletions: planned?.deletions,
    }).toEqual({
        current: "2026.9.0",
        version: undefined,
        access: [
            {
                title: { ...space.title, values: { count: 2 } },
                actions: ["read"],
                asks: [],
                limits: [],
            },
        ],
        deletions: [],
    });
    expect({
        isImageKept: approved.image === before.image,
        isStateKept: approved.states[0]?.state === before.states[0]?.state,
        servers: approved.servers.map(([, status]) => status),
    }).toEqual({ isImageKept: false, isStateKept: false, servers: ["retired", "active"] });
});

test("keep a release whose update is rejected", async () => {
    const { read, before, decide } = await updateNotes(NARROWED);
    await decide("reject");
    expect(await read()).toEqual(before);
});

test("keep a rejection for a release that asks the same", async () => {
    // reject the update, then publish a release with the same plan
    const { fixture, read, before, decide } = await updateNotes(NARROWED);
    await decide("reject");
    const { crypto } = fixture.environment;
    const third = await notesBuild(
        [NARROWED, requesting(READING)],
        crypto,
        {},
        ["main"],
        {},
        "2026.11.0",
    );
    await recordBuild(fixture, third);
    const kept = await read();
    const asked = await fixture.database.select().from(grantRequest.table);

    // expect the first release to run, and no second question
    expect({ kept, requests: asked.map((each) => each.state) }).toEqual({
        kept: before,
        requests: ["rejected"],
    });
});

test("run a rejected update once asked again and approved", async () => {
    // reject the update, then ask for it again
    const { read, before, decide } = await updateNotes(NARROWED);
    await decide("reject");
    await decide("request");
    const asked = await read();

    // approve it, which runs the second release
    await decide("approve");
    const approved = await read();
    expect({
        asked,
        isImageKept: approved.image === before.image,
        servers: approved.servers.map(([, status]) => status),
    }).toEqual({ asked: before, isImageKept: false, servers: ["retired", "active"] });
});

test("withdraw the question of an update that a release replaces", async () => {
    // go back to the running release while the update waits
    const { fixture, read, before, first } = await updateNotes(NARROWED);
    await recordBuild(fixture, first);
    const asked = await fixture.database.select().from(approval.table);

    // expect nothing asked, and nothing waiting
    expect({
        kept: await read(),
        asked: asked.map(({ state }) => state),
        cause: causeOf(installation, await readInstalled(fixture.database, ids.notes)).reason,
    }).toEqual({ kept: before, asked: ["withdrawn"], cause: null });
});

test("keep a release without a server until its update is approved", async () => {
    const { read, before, decide } = await updateNotes(NARROWED, []);
    const held = await read();
    await decide("reject");
    expect({ held, rejected: await read() }).toEqual({ held: before, rejected: before });
});

test("ask again for a release that replaces a waiting one", async () => {
    // publish a third release while the second waits
    const { fixture, read, before, approve } = await updateNotes(NARROWED);
    const { crypto } = fixture.environment;
    const third = await notesBuild(
        [EXTENDED, requesting(READING)],
        crypto,
        {},
        ["main"],
        {},
        "2026.11.0",
    );
    await recordBuild(fixture, third);
    const held = await read();
    const asked = await fixture.database.select().from(grantRequest.table);

    // approve the third
    await approve();
    const approved = await read();

    // expect one open request, and the third release beside the notes as the first left them
    expect({ held, requests: asked.map((each) => each.state).toSorted() }).toEqual({
        held: before,
        requests: ["open", "withdrawn"],
    });
    expect({
        columns: approved.columns.length - before.columns.length,
        servers: approved.servers.map(([, status]) => status),
    }).toEqual({ columns: 1, servers: ["retired", "active"] });
});

test("deploy the running release while its update waits", async () => {
    // trust the installation while the update waits
    const { fixture, read, before } = await updateNotes(NARROWED);
    await installations(fixture).update({ scope: ids.space, id: ids.notes, trust: "trusted" });
    const held = await read();
    const changed = await readInstalled(fixture.database, ids.notes);

    // expect the first release deployed at the change, and the update still waiting
    expect({
        held,
        deployed: changed.conditions["deployed"]?.observedGeneration === changed.generation,
        waiting: causeOf(installation, changed).reason,
    }).toEqual({ held: before, deployed: true, waiting: "AwaitingApproval" });
});

test("refuse an update that cannot run before asking", async () => {
    // publish a release that asks to read the space and declares a mount, built without any workload
    const { fixture, id, first } = await followNotes();
    const { crypto } = fixture.environment;
    const asked = requesting(READING);
    const mounts = { inbox: { path: "/inbox" } };
    const mounted = { ...asked, description: { ...asked.description, mounts } };
    await fixture.publish(await notesBuild([main, mounted], crypto, {}, [], {}, "2026.12.3"));
    const held = await readHeld(fixture, id);
    const { desired } = await readInstalled(fixture.database, id);

    // expect the first release untouched, and nobody asked
    expect({
        cause: held.cause,
        desired,
        deployed: held.deployed,
        requests: await fixture.database.select().from(grantRequest.table),
    }).toEqual({
        cause: "MOUNT_BLOCKED",
        desired: first.desired,
        deployed: first.desired?.id,
        requests: [],
    });
});

test("add no column until an update is approved", async () => {
    const { read, before, decide } = await updateNotes(EXTENDED);
    const held = await read();
    await decide("reject");
    expect({ held, rejected: await read() }).toEqual({ held: before, rejected: before });
});

test("grant the permissions asked on install", async () => {
    // install notes asking to unsubscribe people's browsers on install, and to rotate their clients on use
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const unsubscribe = accountObject.client.permission("unsubscribe");
    const rotate = accountObject.client.permission("rotate");
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                push: {
                    reason: t`Push notifications`,
                    on: "install",
                    grants: { space: { universe: [unsubscribe] } },
                },
                rotation: {
                    reason: t`Rotate your clients`,
                    on: "use",
                    grants: { space: { universe: [rotate] } },
                },
            },
        },
    };
    await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    await fixture.simulation.idle();

    // grant only the permissions asked on install
    const grants = (await database.select().from(accessGrant)).map((row) => row.permissions);
    expect(grants).toEqual([[{ permission: unsubscribe }]]);
});

test("deploy an entitled capability", async () => {
    // install notes requiring a sync capability that needs the plan's sync feature
    const { fixture } = await openSpace(TestRuntime, { isEnforcingEntitlements: true });
    const { database } = fixture;
    const feature = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1"),
        name: "sync",
    };
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                sync: { reason: t`Sync across devices`, on: "install", features: [feature] },
            },
        },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    const deployed = async () => (await deployments(fixture)).map((row) => row.status);

    // deploy with the account replicated without the feature, then once it is entitled to it
    const plan = Entitlement.shape(ids.account, Scope.universe.id);
    const home = Identifier.create("space", fixture.machine.environment);
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: "database",
            value: null,
            kind: "boolean",
            resource: "database",
        },
        plan,
        home,
        fixture.machine.environment,
    );
    await fixture.simulation.idle();
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "CAPABILITY_BLOCKED",
            "cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    ]);
    const refused = {
        ready: await readiness(database, notes.id),
        deployed: await deployed(),
    };
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: feature.name,
            value: null,
            kind: "boolean",
            resource: null,
        },
        plan,
        home,
        fixture.machine.environment,
    );
    await fixture.simulation.idle();

    // refuse naming the missing feature, then run with the capability
    expect({ refused, entitled: await deployed() }).toEqual({
        refused: {
            ready: [
                "failed",
                "@destack/installation CAPABILITY_BLOCKED: cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
            ],
            deployed: [],
        },
        entitled: ["active"],
    });
});

test("refuse a deployed capability once its entitlement ends", async () => {
    // install notes with a sync capability its account's plan grants
    const { fixture } = await openSpace(TestRuntime, { isEnforcingEntitlements: true });
    const { database } = fixture;
    const feature = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f1"),
        name: "sync",
    };
    const declared = requesting({});
    const request: Declaration = {
        ...declared,
        description: {
            ...declared.description,
            capabilities: {
                sync: { reason: t`Sync across devices`, on: "install", features: [feature] },
            },
        },
    };
    await TestPlan.grant(
        database,
        ids.account,
        {
            packageId: feature.packageId,
            feature: feature.name,
            value: null,
            kind: "boolean",
            resource: null,
        },
        Entitlement.shape(ids.account, Scope.universe.id),
        Identifier.create("space", fixture.machine.environment),
        fixture.machine.environment,
    );
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, request], fixture.environment.crypto),
    );
    await fixture.simulation.idle();
    const entitled = await readiness(database, notes.id);

    // end the subscription granting the feature, as its replica arrives
    await database.transaction((transaction) =>
        transaction.log.asReplica(async () => {
            await transaction.update(subscription.table).set({ status: "canceled" });
        }),
    );
    await fixture.simulation.idle();

    // deploy it again on the same machine, refusing the capability
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "CAPABILITY_BLOCKED",
            "cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    ]);
    expect({ entitled, ended: await readiness(database, notes.id) }).toEqual({
        entitled: ["current", ""],
        ended: [
            "failed",
            "@destack/installation CAPABILITY_BLOCKED: cannot use capability 'sync': needs 'sync': no plan of the account grants feature sync",
        ],
    });
});

test("install required packages", async () => {
    // install notes requiring the setting package, one of the space's own packages
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const notes = await installNotes(fixture);
    const { crypto } = fixture.environment;
    const depend = async (dependency: PackageVersion) =>
        await recordBuild(
            fixture,
            await notesBuild([main], crypto, {}, ["main"], { [dependency.name]: "*" }),
            [await dependencyBuild(dependency, crypto)],
        );

    // require the setting package, then the vault the space lacks
    await depend(PackageVersion.of(settingPackage));
    await fixture.simulation.idle();
    const own = await readiness(database, notes.id);
    await depend(VAULT);
    await fixture.simulation.idle();

    // deploy on the space's own package, then install the vault, which no one chose, and deploy again
    expect({
        own,
        installed: await applications(database),
        deployed: await readiness(database, notes.id),
    }).toEqual({
        own: ["current", ""],
        installed: [
            ["notes", "manual"],
            ["vault", "automatic"],
        ],
        deployed: ["current", ""],
    });
});

test("refuse an excluded range", async () => {
    // install notes requiring the vault its space lacks, which installs vault 2026.9.0
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const notes = await installNotes(fixture, ids.notes, await notesBuild([main], crypto), [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();

    // build notes requiring a newer vault than the space runs
    const requiring = await notesBuild([main], crypto, {}, ["main"], {
        [VAULT.name]: ">=2026.10.0",
    });
    await recordBuild(fixture, requiring, [await dependencyBuild(VAULT, crypto)]);
    await fixture.simulation.idle();
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "DEPENDENCY_BLOCKED",
            "cannot deploy installation 'notes': needs '@example/vault' at '>=2026.10.0', but the space runs '2026.9.0'",
        ],
    ]);

    // refuse naming both versions, keeping the vault as it is
    expect({
        ready: await readiness(database, notes.id),
        installed: await applications(database),
    }).toEqual({
        ready: [
            "failed",
            "@destack/installation DEPENDENCY_BLOCKED: cannot deploy installation 'notes': needs '@example/vault' at '>=2026.10.0', but the space runs '2026.9.0'",
        ],
        installed: [
            ["notes", "manual"],
            ["vault", "automatic"],
        ],
    });
});

test("refuse a deployed installation once a package it requires leaves its range", async () => {
    // install notes requiring a vault before 2026.10.0, which installs vault 2026.9.0
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], {
        [VAULT.name]: "<2026.10.0",
    });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();
    const deployed = await readiness(database, notes.id);

    // move the vault to 2026.10.0
    const next = PackageVersion.parse({ ...VAULT, version: "2026.10.0" });
    await fixture.publish(await MemoryBuild.of(next, [], testHost().crypto));
    const [, vault] = await applicationRows(database);
    await installations(fixture).update({
        scope: ids.space,
        id: present(vault, "the vault").id,
        source: { kind: "release", version: next.version },
    });
    await fixture.simulation.idle();

    // deploy notes again, refusing the vault's new release
    fixture.expectRefusals([
        [
            "PRECONDITION_FAILED",
            "DEPENDENCY_BLOCKED",
            "cannot deploy installation 'notes': needs '@example/vault' at '<2026.10.0', but the space runs '2026.10.0'",
        ],
    ]);
    expect({ deployed, moved: await readiness(database, notes.id) }).toEqual({
        deployed: ["current", ""],
        moved: [
            "failed",
            "@destack/installation DEPENDENCY_BLOCKED: cannot deploy installation 'notes': needs '@example/vault' at '<2026.10.0', but the space runs '2026.10.0'",
        ],
    });
});

test("refuse uninstalling a required package", async () => {
    // install notes requiring a vault package its space lacks, published at the registry
    const { fixture, uninstall } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], { [VAULT.name]: "*" });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();
    const [, vault] = await applicationRows(database);

    // uninstall the vault while notes requires it, then notes
    const refused = await refusal(uninstall(present(vault, "the vault").id));
    await uninstall(notes.id);
    await fixture.simulation.idle();

    // refuse naming notes, then remove the vault with notes
    expect({ refused, left: await applications(database) }).toEqual({
        refused: [
            "PRECONDITION_FAILED",
            "DEPENDENT_BLOCKED",
            "cannot uninstall 'vault': needed by 'notes'",
        ],
        left: [],
    });
});

test("remove an uninstall once plan and deploy released it", async () => {
    // install notes with the vault package it requires
    const { fixture, uninstall } = await openSpace(TestRuntime);
    const { database } = fixture;
    await fixture.publish(await MemoryBuild.of(VAULT, [], testHost().crypto));
    const { crypto } = fixture.environment;
    const requiring = await notesBuild([main], crypto, {}, ["main"], { [VAULT.name]: "*" });
    const notes = await installNotes(fixture, ids.notes, requiring, [
        await dependencyBuild(VAULT, crypto),
    ]);
    await fixture.simulation.idle();

    // uninstall notes, which removes the vault with it
    const { sequence } = await database.log.position();
    await uninstall(notes.id);
    await fixture.simulation.idle();

    // read an installation's writes as their operations and releases, repeats left out
    const { changes } = await database.log.read({ tables: [installation.table], after: sequence });
    const trailOf = (name: string) =>
        changes
            .map((change) => {
                const image = change.operation === "delete" ? change.before : change.after;

                return { name: image["name"], step: [change.operation, image["released"]] };
            })
            .filter((entry) => entry.name === name)
            .map((entry) => entry.step)
            .filter(
                (step, index, all) =>
                    index === 0 || canonicalize(step) !== canonicalize(all[index - 1]),
            );

    // release each by its plan, then remove it at deploy's release
    expect({ notes: trailOf("notes"), vault: trailOf("vault") }).toEqual({
        notes: [
            ["update", []],
            ["update", ["plan"]],
            ["delete", ["plan"]],
        ],
        vault: [
            ["update", []],
            ["update", ["plan"]],
            ["delete", ["plan"]],
        ],
    });
});

test("wait for a resource provider", async () => {
    // install notes binding a vault, whose provider no installation here serves yet
    const { fixture } = await openSpace(TestRuntime);
    const credentials: Declaration = {
        resource: VaultKind,
        name: "credentials",
        description: { name: "credentials", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, credentials], fixture.environment.crypto),
    );

    // wait rather than fail, naming the kind
    await fixture.simulation.idle();
    expect(await readiness(fixture.database, notes.id)).toEqual([
        "waiting",
        "waiting for a provider of vault resources",
    ]);
});

test("wait for an object kind's provider", async () => {
    // install notes needing a connection, and select an existing one before any server here serves connections
    const { fixture } = await openSpace(TestRuntime);
    const { database } = fixture;
    const github: Declaration = {
        resource: ConnectionKind,
        name: "github",
        description: { name: "github", spec: {} },
    };
    const notes = await installNotes(
        fixture,
        ids.notes,
        await notesBuild([main, github], fixture.environment.crypto),
    );
    await selectBinding(fixture, notes.id, "github", {
        type: "connection",
        id: Identifier.create("connection", fixture.environment),
    });

    // wait rather than fail the revision, naming the kind
    await fixture.simulation.idle();
    expect(await readiness(database, notes.id)).toEqual([
        "waiting",
        "waiting for a provider of connection resources",
    ]);
});

/** The origin the owner's laptop answers at. */
const LAPTOP_ORIGIN = "https://laptop.test";

test("assign a compile's machine", async () => {
    // place the space on its machine with one compile on the owner's laptop and one on the space's runner
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const { id: laptopId } = await fixture.universe.enroll(
        fixture.owner,
        ids.account,
        LAPTOP_ORIGIN,
    );
    const owner = fixture.as(fixture.owner.subject).client(installationPackage);
    const record = async (runner: Identifier<"machine">, directory: string) => {
        // compile a directory of the fixture's commit, its step placed on the runner
        const created = await owner.build.create({
            spaceId: ids.space,
            source: fixtureSource(directory),
            outputs: ["bun"],
        });
        const placed = await fixture.compileStep(created.id);
        const subject = principal.machine.reference(Scope.universe.id, runner);
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(job.table)
                    .set(Table.values(job.table, { runner: subject }))
                    .where(eq(job.table.id, placed.id)),
        );

        return created.id;
    };
    const laptop = await record(laptopId, "laptop");
    await record(fixture.machine.id, ".");

    // assign only the laptop through the machine's uplink, reading the assignments from the universe's rows
    const spacePartition = await fixture.space;
    const projection = new SpaceProjector({
        spaceId: spacePartition.id,
        machineId: spacePartition.machine.id,
        database: spacePartition.database,
        environment: spacePartition.machine.environment,
    }).assignment(spacePartition.remote());
    const reconciliation = {
        key: "key",
        signal: new AbortController().signal,
        changed: async () => {},
        after: [],
    };
    const assignments = async () => {
        // wait for the space's replica of the universe's assignments, which the fixture follows
        const rows = await fixture.universe.storage.database.select().from(assignment.table);
        const wanted = JSON.stringify(rows.map((row) => row.id).toSorted());
        const isReplicated = async () => {
            const replicated = await database
                .select({ id: assignment.table.id })
                .from(assignment.table);

            return JSON.stringify(replicated.map((row) => row.id).toSorted()) === wanted;
        };
        await database.log.waitUntil(isReplicated, new AbortController().signal);

        return rows.map((row) => [row.placementId, row.machineId]);
    };
    await projection.project(ids.space, reconciliation);
    const placed = await database
        .select({ id: placement.table.id })
        .from(placement.table)
        .where(eq(placement.table.spaceId, ids.space));
    expect(await assignments()).toEqual([[nth(placed, 0).id, laptopId]]);

    // withdraw the laptop once its build is cancelled, which ends its compile
    await owner.build.cancel({
        spaceId: ids.space,
        id: laptop,
    });
    await fixture.finished(laptop);
    await projection.project(ids.space, reconciliation);
    expect(await assignments()).toEqual([]);
});
