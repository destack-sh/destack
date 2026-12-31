import { EVERY_SCOPE } from "../../src/method/kind.ts";
import { TestAccess } from "@destack/access/test";
import {
    AccessContext,
    Grant,
    type GrantPermission,
    principal,
    none,
    relation,
    union,
    universe,
    through,
    WILDCARD,
} from "@destack/access";
import type { Environment } from "@destack/environment";
import { PackageVersion } from "@destack/package";
import { Identifier, present, schema } from "@destack/schema";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import { onTestFinished } from "@destack/test";
import {
    approval,
    type Approval,
    defineObject,
    field,
    grant,
    grantRequest,
    Package,
} from "../../src/index.ts";
import objectPackage from "../../src/package.ts";
import { defineServer, serveObject } from "../../src/server/index.ts";
import {
    TestObjectStore,
    type TestObjectStoreOptions,
    testSimulation,
} from "../../src/test/index.ts";
import { presentable, role, shareable } from "../../src/index.ts";
import { argument, plural, t } from "@destack/locale";

/** The longest a grant takes to reach the space's replica, in milliseconds. */
const REPLICA_MILLISECONDS = 2000;

/** The longest a fixture runs its world toward a condition: an hour, past any change's settling. */
const UNTIL_MILLISECONDS = 60 * 60 * 1000;

/** How recently an owner signs in to archive a note: fifteen minutes, a sudo window. */
const ARCHIVE_AGE = 15 * 60_000;

/** The module of the notes application whose calls the changes make. */
const NOTES = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000f1",
        name: "@example/notes",
        version: "2026.10.0",
    }),
};

/** The person who owns the space. */
export const alice = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000100"),
);

/** A member of alice's space. */
export const bob = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000101"),
);

/** A member of alice's space who approves notes, never asked by default. */
export const carol = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000102"),
);

/** An agent installed in the space, which people let act for them. */
export function agentOf(spaceId: string): Subject {
    return principal.installation.reference(spaceId, "installation-agent");
}

/** Notes their owners write, publish, and archive after signing in again recently. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { owner: field.subject().caller(), title: field.string() },
        attachments: [approval.attach({ by: "approve" }), grantRequest.attach({ by: "approve" })],
        access: {
            relations: { reviewer: { subjects: [principal.user], grantedBy: "manage" } },
            permissions: {
                read: union(relation("owner"), relation("reviewer")),
                write: union(relation("owner"), through("scope", "manage")),
                approve: union(relation("owner"), relation("reviewer")),
                publish: union(relation("owner"), through("scope", "manage")),
                archive: union(relation("owner"), through("scope", "manage")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
            elevated: { archive: { assurance: 2, maxAge: ARCHIVE_AGE } },
            contributes: [{ object: () => approval, relation: "approver", members: "reviewer" }],
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({
        create: method.create(),
        update: method.update(),
        publish: method.mutation({
            title: t`Publish`,
            isHidden: true,
            permission: "publish",
            input: schema.object({ title: schema.string() }),
        }),
        archive: method.mutation({ title: t`Archive`, isHidden: true, permission: "archive" }),
    }),
    NOTES,
);

/** The space as its managers approve for it, as the account package declares it. */
const space = defineObject(
    {
        name: "space",
        plural: "spaces",
        title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
        scope: "universe",
        fields: {},
        container: "scope",
        access: {
            represents: principal.space,
            contributes: [{ object: () => approval, relation: "approver", members: "manage" }],
            permissions: { manage: none() },
        },
    },
    () => ({}),
    NOTES,
);

/** People by name, as the account package declares them. */
const user = defineObject(
    {
        name: "user",
        plural: "users",
        title: t`${plural(argument("count"), { one: "user", other: "users" })}`,
        scope: "universe",
        fields: { name: field.string().labeled(t.context("label")`name`) },
        access: { represents: principal.user, permissions: [] },
        traits: [presentable({ title: "name" })],
    },
    () => ({}),
    NOTES,
);

/** The notes application's package, which clients call for notes. */
export const notesPackage = Package.of(note.package, { objects: [note, space, user] });

/** A space serving notes and its universe, on a simulated clock. */
export interface TestApproval {
    /** The store serving the space, called as its users. */
    readonly served: TestObjectStore;
    /** The store serving the universe. */
    readonly universal: TestObjectStore;
    /** The world the space's store runs in. */
    readonly environment: Environment;
    /** Let a delegate act for a person, granted at the universe, answering the space's grant. */
    readonly grant: (
        delegator: Subject,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ) => Promise<Grant>;
    /** Run the world until a condition holds, failing on the controllers' errors. */
    readonly when: (isMet: () => Promise<boolean>) => Promise<void>;
    /** Write a note as alice, which bob and carol approve as members, answering its identifier. */
    readonly write: () => Promise<string>;
    /** Bind a role of the space on a note to a subject, as alice. */
    readonly bind: (id: string, role: ObjectReference, subject: Subject) => Promise<void>;
    /** Bind a role across the space to a subject, as the space's declarations do. */
    readonly assign: (role: string, subject: Subject) => Promise<void>;
    /** Read the live grant chain from a delegator to a delegate. */
    readonly acting: (delegator: Subject, delegate: Subject) => Promise<AccessContext>;
    /** Decide an approval as its approver. */
    readonly decide: (
        approver: Subject,
        ask: Approval,
        decision: "approve" | "reject",
    ) => Promise<void>;
}

/** Serve notes in alice's space, where bob and carol approve alice's notes. */
export async function openApprovals(
    options: Pick<TestObjectStoreOptions, "canApprove"> = {},
): Promise<TestApproval> {
    // serve the universe where people grant, in the simulated world
    const simulation = testSimulation();
    const { clock } = simulation;
    const universal = await TestObjectStore.open({
        packages: [objectPackage],
        scope: universe.reference(Scope.universe.id, Scope.universe.id),
        scopes: [alice, bob, carol],
        simulation,
        node: "universe",
    });
    onTestFinished(() => universal[Symbol.asyncDispose]());

    // follow the grants of the space and its agent
    const spaceId = Identifier.create("space", universal.environment);
    const scope = principal.space.reference(Scope.universe.id, spaceId);
    const grants = {
        scope: Scope.universe.id,
        queries: [scope, agentOf(spaceId)].map((delegate) =>
            grant.query({ scope: EVERY_SCOPE, where: { delegate } }),
        ),
    };
    const publisher = universal.as(scope).connect(objectPackage, { scope: scope.id });

    // serve the space's notes beside its access in the space alice owns
    const served = await TestObjectStore.open({
        scope,
        publisher: () => publisher,
        packages: [
            serveObject({ shapes: [grants] }),
            defineServer(notesPackage, {
                objects: {
                    note: {
                        methods: {
                            publish: (call) => call.update(call.input),
                            archive: (call) => call.update({ title: "Archived" }),
                        },
                    },
                },
                types: [space, user],
            }),
        ],
        simulation,
        node: "space",
        owners: [alice],
        ...options,
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    // name alice and carol
    const named = [
        { ...alice, name: "Alice" },
        { ...carol, name: "Carol" },
    ].map(({ id, name }) => ({
        id: user.identifier(id),
        scope: Scope.universe.id,
        name,
        createdAt: clock.now(),
        updatedAt: clock.now(),
    }));
    await served.database.transaction(
        async (transaction) => await transaction.insert(user.table).values(named),
    );

    // approve the agent in the space for everything there, as installing it does
    await served
        .as(scope)
        .client(objectPackage)
        .grant.create({
            scope: spaceId,
            delegate: agentOf(spaceId),
            permissions: [{ permission: WILDCARD, scope: spaceId }],
            delegation: "actors",
        });

    // define the members' role approving notes, which alice binds on each note she writes
    const access = served.as(alice).client(objectPackage);
    const member = await access.role.create({
        scope: served.scope,
        name: "member",
        description: "Reads and approves notes",
        permissions: [note.permission("read"), note.permission("approve")],
    });
    const bind = async (id: string, bound: ObjectReference, subject: Subject) => {
        await access.relationship.create({
            object: note.reference(served.scope, id),
            role: bound,
            subject,
        });
    };
    const assign = async (bound: string, subject: Subject) => {
        await new TestAccess(served.database, served.environment).relate({
            object: scope,
            role: bound,
            subject,
            id: Identifier.create("relationship", served.environment),
            createdAt: served.environment.clock.now(),
            expiresAt: null,
        });
    };
    const write = async () => {
        const { id } = await served.as(alice).client(notesPackage).note.create({
            scope: served.scope,
            title: "Plan",
        });
        for (const subject of [bob, carol]) {
            await bind(id, role.reference(member.scope, member.id), subject);
        }

        return id;
    };

    // grant at the universe as the delegator, and wait until the space follows the grant
    const delegateTo = async (
        delegator: Subject,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ) => {
        const created = await universal
            .as(delegator)
            .client(objectPackage)
            .grant.create({
                scope: delegator.id,
                delegate,
                permissions: [...permissions],
            });
        const signal = clock.timeout(REPLICA_MILLISECONDS);
        const isFollowed = async () =>
            (await Grant.read(served.database.snapshot(), created.id)) !== undefined;
        await served.database.log.waitUntil(isFollowed, signal);

        return present(
            await Grant.read(served.database.snapshot(), created.id),
            "the replicated grant",
        );
    };

    // run the world idle, then until the condition holds, the controllers' reports failing it
    const when = async (isMet: () => Promise<boolean>) => {
        await simulation.idle();
        await simulation.until(isMet, UNTIL_MILLISECONDS);
    };

    // read the chain from the space's grants
    const acting = async (delegator: Subject, delegate: Subject) => {
        const now = clock.now();
        const chain = { subject: delegator, actors: [delegate] };

        return AccessContext.of(await Grant.chain(served.database.snapshot(), chain, now), now);
    };

    // decide at the store serving the approval's scope
    const decide = async (approver: Subject, ask: Approval, decision: "approve" | "reject") => {
        const store = ask.scope === served.scope ? served : universal;
        const approvals = store.as(approver).client(objectPackage).approval;
        await approvals[decision]({ ...approval.target(ask) });
    };

    return {
        served,
        universal,
        environment: served.environment,
        grant: delegateTo,
        acting,
        when,
        write,
        bind,
        assign,
        decide,
    };
}
