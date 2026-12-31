import { expect, onTestFinished, refusal, test } from "@destack/test";
import { Scope, type Subject } from "@destack/sync";
import {
    and,
    asc,
    type Condition,
    defineTable,
    eq,
    type LogPosition,
    ne,
    Table,
    TABLE,
    text,
    textEnum,
} from "@destack/db";
import { ReadSet, type Snapshot, Transaction } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { Identifier, nth, present, schema } from "@destack/schema";
import {
    AccessContext,
    Caller,
    principal,
    role,
    accessRelationship,
    accessRole,
    accessRolePermission,
    Authorization,
    Invitation,
    Manager,
    Relationship,
    type RelationshipRequest,
    type GrantPermission,
    Policy,
    intersection,
    none,
    relation,
    resource,
    through,
    union,
    Role,
    type RoleDeclaration,
    RolePermission,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import {
    account,
    accountTable,
    cell,
    group,
    homeMappings,
    item,
    mappings,
    module2,
    node,
    policies,
    space,
    spaceTable,
    team,
    teamTable,
} from "../test/fixture.ts";
import { AuthorizerCache } from "../authorizer/cache.ts";
import { openFixture } from "../test/database.ts";
import { TestAccess } from "../test/access.ts";
import { listRows } from "../test/listing.ts";

/** The members of carol's account as a subject set. */
const carolMembership = { ...account.reference("universe", "account-1"), relation: "member" };

/** A member of an account who has roles through the membership. */
const carol: AccessContext = {
    grants: [],
    permissions: [],
    subject: principal.user.reference("universe", "carol"),
    groups: [carolMembership],
    now: 1000,
    attributes: {},
    actors: [],
    contacts: [],
    linkSecrets: [],
};

/** Open the fixture with role grants covering ancestors. */
async function openRoleFixture() {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database } = fixture;
    const query = new Authorizer(
        policies,
        mappings.map((mapping) =>
            mapping.policy === node ? { ...mapping, parent: "parent" } : mapping,
        ),
    );

    // select readable nodes
    const readable = async (context: AccessContext) => {
        const ids = (
            await listRows(
                query,
                database.snapshot(),
                node.permission("read"),
                await query.resolve(database.snapshot(), "personal", context),
                item,
            )
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);

        return ids;
    };

    // define roles granting permissions of the fixture's types
    const defineRole = async (
        number: number,
        permissions: readonly RolePermission[],
        scope = "personal",
    ) => {
        const id = schema
            .identifier("role")
            .parse(`role-01996ab0-0000-7000-8000-00000000010${number}`);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(accessRole).values({
                    id,
                    createdAt: 1,
                    updatedAt: 1,
                    scope,
                    name: `role-${number}`,
                    description: "A test role",
                }),
        );
        for (const [position, permission] of permissions.entries()) {
            await database.transaction(
                async (transaction) =>
                    await transaction.insert(accessRolePermission).values({
                        id: schema
                            .identifier("role-permission")
                            .parse(
                                `role-permission-01996ab0-0000-7000-8000-0000000002${number}${position}`,
                            ),
                        roleId: id,
                        scope,
                        ...permission,
                    }),
            );
        }

        return id;
    };

    // relate objects and subjects directly, as declarations and replication do
    let next = 0;
    const relate = async (relationship: RelationshipRequest) => {
        const id = `relationship-01996ab0-0000-7000-8000-0000000003${String(next++).padStart(2, "0")}`;
        await new TestAccess(database, fixture.environment).relate({
            ...relationship,
            id,
            createdAt: 1,
            expiresAt: relationship.expiresAt ?? null,
        });

        return id;
    };

    return { ...fixture, query, readable, defineRole, relate };
}

/** Open carol's role without permissions, with ways to let it read and to decide a read. */
async function openReadingRole() {
    const { database, query, defineRole, relate } = await openRoleFixture();
    const reader = await defineRole(1, []);
    const personal = space.reference(Scope.universe.id, "personal");
    await relate({ object: personal, role: reader, subject: carol.subject });

    // let the role read
    const permit = async () =>
        await database.transaction(
            async (transaction) =>
                await transaction.insert(accessRolePermission).values({
                    id: schema
                        .identifier("role-permission")
                        .parse("role-permission-01996ab0-0000-7000-8000-000000000210"),
                    roleId: reader,
                    scope: "personal",
                    ...node.permission("read"),
                }),
        );

    // decide whether carol reads a node
    const decide = async (snapshot: Snapshot) => {
        const access = await query.resolve(snapshot, "personal", carol);
        const target = node.reference("personal", "a");

        return (await query.check(snapshot, node.permission("read"), target, access)).isAllowed;
    };

    return { database, permit, decide };
}

test("reuse cached roles at later positions until one changes", async () => {
    // take a position, which a relationship passes
    const { database, defineRole, relate } = await openRoleFixture();
    const cache = new AuthorizerCache();
    const at = async () => database.log.at(await database.log.position());
    const personal = space.reference(Scope.universe.id, "personal");
    const join = async (name: string) => {
        const subject = principal.user.reference("universe", name);
        await relate({ object: personal, relation: "member", subject });
    };
    await defineRole(1, []);
    const snapshot = await at();
    await join("dave");

    // cache the space's roles as a read at the position records them
    const tables = new Set<string>();
    const reads = new ReadSet();
    const recorded = snapshot.tracking(tables).recording(reads);
    const rows = await recorded.read(accessRole).findMany({ where: { scope: "personal" } });
    const roles = { rows, permissions: [], relationships: [] };
    const skip = await cache.putRoles("personal", roles, [...tables], reads, snapshot);

    // read them after a commit that leaves the roles alone, and after another role
    await join("erin");
    const later = await cache.getRoles("personal", await at());
    await defineRole(2, []);
    const changed = await cache.getRoles("personal", await at());
    expect([skip, later, changed]).toEqual([undefined, roles, undefined]);
});

test("cache no roles without a head or past a change", async () => {
    // read the space's roles at a position, before another role
    const { database, defineRole } = await openRoleFixture();
    await defineRole(1, []);
    const snapshot = database.log.at(await database.log.position());
    const reads = new ReadSet();
    const recorded = snapshot.recording(reads);
    const rows = await recorded.read(accessRole).findMany({ where: { scope: "personal" } });
    await defineRole(2, []);

    // cache them while the watch has no head, then at the head
    const cache = new AuthorizerCache();
    const put = async () => {
        const roles = { rows, permissions: [], relationships: [] };

        return await cache.putRoles("personal", roles, [], reads, snapshot);
    };
    const { commits } = database.state;
    Object.defineProperty(commits, "position", { configurable: true, get: () => undefined });
    const headless = await put();
    Reflect.deleteProperty(commits, "position");
    const table = accessRole[TABLE].sqlName;
    expect([headless, await put()]).toEqual([{ kind: "head" }, { kind: "changed", table }]);
});

test("decide at a position before its commit wakes the watch", async () => {
    // decide twice at the head, which caches the role
    const { database, permit, decide } = await openReadingRole();
    const atHead = async () => await decide(database.log.at(await database.log.position()));
    const before = [await atHead(), await atHead()];

    // keep the versions of the tables from before the next commit
    const { commits, tables } = database.state;
    const names = tables.map((table) => table[TABLE].sqlName);
    const versions = new Map(names.map((name) => [name, nth(commits.versions([name]), 0)]));
    const read = commits.versions.bind(commits);
    commits.versions = (asked) => asked.map((name) => versions.get(name) ?? nth(read([name]), 0));

    // let the role read, and decide at the new head
    await permit();
    expect([before, await atHead()]).toEqual([[false, false], true]);
});

test.each(["now", "in a transaction"])(
    "decide at a position after a read %s saw a later commit",
    async (moment) => {
        // let the role read after a position
        const { database, permit, decide } = await openReadingRole();
        const position = await database.log.position();
        await permit();

        // read the role while the watch still has the position
        const { commits } = database.state;
        Object.defineProperty(commits, "position", { configurable: true, get: () => position });
        const live =
            moment === "now" ? database.snapshot() : new Transaction(database, position).view();
        const later = await decide(live);
        Reflect.deleteProperty(commits, "position");

        // refuse at the position
        const earlier = await decide(database.log.at(position));
        expect([later, earlier]).toEqual([true, false]);
    },
);

test("decide as of a snapshot", async () => {
    // give carol a role reading the whole space
    const { database, query, defineRole, relate, environment } = await openRoleFixture();
    const reader = await defineRole(1, [node.permission("read")]);
    const personal = space.reference(Scope.universe.id, "personal");
    await relate({ object: personal, role: reader, subject: carol.subject });

    // decide one node and its row at a position, or now
    const decide = async (position?: LogPosition) =>
        await Authorization.run(
            query,
            database,
            () => carol,
            environment,
            async (authorization) => {
                const snapshot =
                    position === undefined ? authorization.snapshot : database.log.at(position);
                const reading = node.permission("read");
                const target = node.reference("personal", "a");
                const rows = await snapshot.read(item).findMany({ where: { id: "a" } });
                const { isAllowed } = await authorization.check(reading, target, snapshot);
                const checked = await authorization.checkRows(reading, "personal", rows, snapshot);

                return [isAllowed, checked.permitted.size];
            },
        );
    const given = await database.log.position();
    const before = await decide();

    // take the role away, and decide at both positions in turn
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.roleId, reader)),
    );
    const taken = [await decide(given), await decide(), await decide(given), await decide()];
    expect([before, taken]).toEqual([
        [true, 1],
        [
            [true, 1],
            [false, 0],
            [true, 1],
            [false, 0],
        ],
    ]);
});

test("bind roles on ancestors", async () => {
    const { database, readable, defineRole, relate } = await openRoleFixture();
    expect(await readable(carol)).toEqual([]);

    // bind a role reading the subtree under "a" to carol's membership
    const reader = await defineRole(1, [node.permission("read")]);
    await relate({
        object: node.reference("personal", "a"),
        role: reader,
        subject: carolMembership,
        expiresAt: 2000,
    });
    expect(await readable(carol)).toEqual(["a", "b", "c"]);
    expect(await readable({ ...carol, now: 2000 })).toEqual([]);

    // grant nothing once the binding is deleted
    await database.transaction(async (transaction) => await transaction.delete(accessRelationship));
    expect(await readable(carol)).toEqual([]);
});

test("decide other types by role", async () => {
    const { database, query, defineRole, relate } = await openRoleFixture();
    const decide = async (target: string, context: AccessContext = carol) => {
        const snapshot = database.snapshot();
        const access = await query.resolve(snapshot, "personal", context);
        const decision = await query.check(
            snapshot,
            cell.permission("read"),
            node.reference("personal", target),
            access,
        );

        return decision.isAllowed;
    };

    // bind a role reading cells on "a" until 2000, and a role reading only nodes on "d"
    const cells = await defineRole(1, [cell.permission("read")]);
    const nodes = await defineRole(2, [node.permission("read")]);
    await relate({
        object: node.reference("personal", "a"),
        role: cells,
        subject: carolMembership,
        expiresAt: 2000,
    });
    await relate({
        object: node.reference("personal", "d"),
        role: nodes,
        subject: carolMembership,
    });

    // allow the cells' read on "a" and below it while bound, never on "d" or after the expiry
    expect({
        bound: [await decide("a"), await decide("b"), await decide("c")],
        elsewhere: await decide("d"),
        expired: await decide("b", { ...carol, now: 2000 }),
    }).toEqual({ bound: [true, true, true], elsewhere: false, expired: false });
});

test("grant on approval", async () => {
    const { database, query, defineRole, relate } = await openRoleFixture();
    const reading = node.permission("read");
    const target = node.reference("personal", "b");

    // bind a role reading under "a" on approval
    const reviewed = await defineRole(1, [{ ...reading, mode: "approval" }]);
    await relate({
        object: node.reference("personal", "a"),
        role: reviewed,
        subject: carolMembership,
    });

    // refuse the read, which an approval lifts
    const snapshot = database.snapshot();
    const access = await query.resolve(snapshot, "personal", carol);
    const isApprovable = await query.isApprovable(
        snapshot,
        reading,
        access,
        async (approved) => (await query.check(snapshot, reading, target, approved)).isAllowed,
    );
    expect({
        direct: (await query.check(snapshot, reading, target, access)).isAllowed,
        isApprovable,
    }).toEqual({
        direct: false,
        isApprovable: true,
    });
});

test("find roles and relationships", async () => {
    // bind a reader role on note a to carol's membership, and let dave view it
    const { database, defineRole, relate } = await openRoleFixture();
    const reader = await defineRole(1, [node.permission("read")]);
    const object = node.reference("personal", "a");
    const dave = principal.user.reference("universe", "dave");
    const bound = await relate({ object, role: reader, subject: carolMembership });
    const viewing = await relate({ object, relation: "viewer", subject: dave });

    // read each selection of the note's relationships
    const snapshot = database.snapshot();
    const read = async (match: Parameters<typeof Relationship.read>[2]) =>
        (await Relationship.read(snapshot, object, match)).map((row) => row.id).toSorted();
    expect({
        all: await read({}),
        bound: await read({ role: reader }),
        viewing: await read({ relation: "viewer" }),
        held: await read({ subject: dave }),
        unheld: await read({ relation: "viewer", subject: carolMembership }),
    }).toEqual({
        all: [bound, viewing],
        bound: [bound],
        viewing: [viewing],
        held: [viewing],
        unheld: [],
    });
});

test("ignore outside roles", async () => {
    const { readable, defineRole, relate } = await openRoleFixture();

    // bind a reader role another scope defines on a note
    const foreign = await defineRole(4, [node.permission("read")], "elsewhere");
    await relate({
        object: node.reference("personal", "a"),
        role: foreign,
        subject: carolMembership,
    });
    expect(await readable(carol)).toEqual([]);
});

test("compose roles through includes", async () => {
    const { database, readable, defineRole, relate, environment } = await openRoleFixture();

    // place the personal scope inside the account of its members
    const access = new TestAccess(database, environment, Scope.universe.id);
    await access.replicateScope(account.reference("universe", "account-1"), account);
    await access.bindOwner(account.reference("universe", "account-1"), carolMembership, 1);
    await access.replicateScope(space.reference("account-1", "personal"), space);

    // bind an editor role including the reader role on the account
    const reader = await defineRole(1, [node.permission("read")], "account-1");
    const editor = await defineRole(2, [node.permission("write")], "account-1");
    await relate({
        object: role.reference("account-1", editor),
        relation: "includes",
        subject: role.reference("account-1", reader),
    });
    await relate({
        object: account.reference("universe", "account-1"),
        role: editor,
        subject: carolMembership,
    });
    expect(await readable(carol)).toEqual(["a", "b", "c"]);

    // refuse deleting the included reader role, even for the account's owners
    const home = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const object = account.reference("universe", "account-1");
    await database.insert(accountTable).values({ id: "account-1", scope: "universe" });
    expect(
        await refusal(
            Authorization.run(
                home,
                database,
                () => carol,
                environment,
                (authorization) => Role.delete(object, reader, 1, authorization),
            ),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "ROLE_BLOCKED",
        "cannot delete the role: still bound or included",
    ]);
});

test("bind roles to groups", async () => {
    const { readable, defineRole, relate } = await openRoleFixture();

    // bind a reader role on "b" to the members of the engineering group
    const reader = await defineRole(1, [node.permission("read")]);
    const engineering = { ...group.reference("account-1", "engineering"), relation: "member" };
    await relate({
        object: node.reference("personal", "b"),
        role: reader,
        subject: engineering,
    });
    expect(await readable(carol)).toEqual([]);

    // accept a subject set the authenticating authority verified
    const verified: AccessContext = {
        ...carol,
        groups: [
            ...carol.groups,
            { ...group.reference("account-1", "engineering"), relation: "member" },
        ],
    };
    expect(await readable(verified)).toEqual(["b", "c"]);

    // expand membership through a nested group
    await relate({
        object: group.reference("account-1", "engineering"),
        relation: "member",
        subject: { ...group.reference("account-1", "platform"), relation: "member" },
    });
    await relate({
        object: group.reference("account-1", "platform"),
        relation: "member",
        subject: carolMembership,
    });
    expect(await readable(carol)).toEqual(["b", "c"]);
});

test("relate set members in a field", async () => {
    const { database, readable, relate } = await openRoleFixture();

    // relate the members of a team to "c" and store carol as its member in a column
    await relate({
        object: node.reference("personal", "c"),
        relation: "viewer",
        subject: { ...team.reference("personal", "team-1"), relation: "member" },
    });
    expect(await readable(carol)).toEqual([]);
    await database.insert(teamTable).values({ id: "team-1", scope: "personal", member: "carol" });
    expect(await readable(carol)).toEqual(["c"]);
});

test("redecide after membership changes", async () => {
    const { database, query, defineRole, relate, environment } = await openRoleFixture();

    // bind a reader on "a" to a group's members, and share "c" with a team's
    const reader = await defineRole(1, [node.permission("read")]);
    const engineering = group.reference("account-1", "engineering");
    await relate({
        object: node.reference("personal", "a"),
        role: reader,
        subject: { ...engineering, relation: "member" },
    });
    await relate({
        object: node.reference("personal", "c"),
        relation: "viewer",
        subject: { ...team.reference("personal", "team-1"), relation: "member" },
    });

    // decide carol's reads before and after joining each set in one transaction
    const decisions = await Authorization.run(
        query,
        database,
        () => carol,
        environment,
        async (authorization) => {
            const read = async (target: string) =>
                (
                    await authorization.check(
                        node.permission("read"),
                        node.reference("personal", target),
                    )
                ).isAllowed;
            const before = [await read("a"), await read("c")];
            await Relationship.create(
                { object: engineering, relation: "member", subject: carol.subject },
                engineering.scope,
                authorization,
            );
            const joined = await read("a");
            await authorization.transaction.write({
                table: teamTable,
                before: null,
                after: { id: "team-1", scope: "personal", member: "carol" },
            });

            return [...before, joined, await read("c")];
        },
    );
    expect(decisions).toEqual([false, false, true, true]);
});

test("bind only held permissions", async () => {
    const { database, query, alice, defineRole, environment } = await openRoleFixture();

    // refuse binding a role that does not exist
    expect(
        await refusal(
            Authorization.run(
                query,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "a"),
                            role: "role-01996ab0-0000-7000-8000-000000000999",
                            subject: carolMembership,
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual(["NOT_FOUND", "ROLE_NOT_FOUND", "role not found"]);

    // let the owner bind a role reading her note
    const reader = await defineRole(1, [node.permission("read")]);
    await Authorization.run(
        query,
        database,
        () => alice,
        environment,
        (authorization) =>
            Relationship.grant(
                {
                    object: node.reference("personal", "a"),
                    role: reader,
                    subject: carolMembership,
                },
                authorization,
            ),
    );

    // reject binding a role granting a permission she does not have there
    const escalating = await defineRole(2, [node.permission("read"), cell.permission("write")]);
    expect(
        await refusal(
            Authorization.run(
                query,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "a"),
                            role: escalating,
                            subject: carolMembership,
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'cell.write' is forbidden: user 'universe/alice' cannot write node 'personal/a'",
    ]);

    // reject binding a role granting that permission on approval too
    const gated = await defineRole(3, [{ ...cell.permission("write"), mode: "approval" }]);
    expect(
        await refusal(
            Authorization.run(
                query,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "a"),
                            role: gated,
                            subject: carolMembership,
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'cell.write' is forbidden: user 'universe/alice' cannot write node 'personal/a'",
    ]);

    // refuse binding a role to a subject set that resolving never expands
    expect(
        await refusal(
            Authorization.run(
                query,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "a"),
                            role: reader,
                            subject: { ...node.reference("personal", "b"), relation: "viewer" },
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "ROLE_SUBJECT_DENIED",
        "subject 'node#viewer' is forbidden: roles bind to subject sets and scope relations",
    ]);
});

test("protect the last owner", async () => {
    const { database, readable, alice, environment } = await openRoleFixture();

    // make carol the owner of the personal space, so carol reads every note in it
    const universe = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const home = new Authorizer(policies, homeMappings, { partition: "personal" });
    const place = space.reference("account-1", "personal");
    await database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await new TestAccess(database, environment, Scope.universe.id).bindOwner(
        place,
        carol.subject,
        carol.now,
    );
    expect(await readable(carol)).toEqual(["a", "b", "c"]);

    // let an owner make another owner, and refuse anyone else
    const owner = { id: Role.OWNER.id };
    expect(
        await refusal(
            Authorization.run(
                universe,
                database,
                () => alice,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: place,
                            role: owner.id,
                            subject: principal.user.reference("universe", "bob"),
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'space.manage' is forbidden: user 'universe/alice' cannot manage space 'account-1/personal'",
    ]);
    const second = await Authorization.run(
        universe,
        database,
        () => carol,
        environment,
        (authorization) =>
            Relationship.grant(
                {
                    object: place,
                    role: owner.id,
                    subject: alice.subject,
                },
                authorization,
            ),
    );

    // refuse a node's owner who is not an owner of the space binding the role granting everything on it
    const dave = AccessContext.of(Caller.of(principal.user.reference("universe", "dave")), 1000);
    await database.update(item).set({ owner: "dave" }).where(eq(item.id, "a"));
    expect(
        await refusal(
            Authorization.run(
                home,
                database,
                () => dave,
                environment,
                (authorization) =>
                    Relationship.grant(
                        {
                            object: node.reference("personal", "a"),
                            role: owner.id,
                            subject: principal.user.reference("universe", "bob"),
                        },
                        authorization,
                    ),
            ),
        ),
    ).toEqual(["FORBIDDEN", "OWNER_DENIED", "role granting everything is forbidden: owners only"]);

    // leave at least one owner
    const [first] = await database
        .select({ id: accessRelationship.id })
        .from(accessRelationship)
        .where(
            and(
                eq(accessRelationship.roleId, owner.id),
                ne(accessRelationship.id, schema.identifier("relationship").parse(second.id)),
            ),
        );
    if (first === undefined) {
        throw new Error("the space has no first owner");
    }
    await Authorization.run(
        universe,
        database,
        () => carol,
        environment,
        (authorization) => Relationship.revoke(place, second.id, authorization),
    );
    expect(
        await refusal(
            Authorization.run(
                universe,
                database,
                () => carol,
                environment,
                (authorization) => Relationship.revoke(place, first.id, authorization),
            ),
        ),
    ).toEqual([
        "PRECONDITION_FAILED",
        "RELATIONSHIP_BLOCKED",
        "cannot remove 'owner' of space 'personal': the last one",
    ]);
});

test("inherit account owners", async () => {
    const { database, environment } = await openRoleFixture();

    // create carol's account and a space in it without a separate owner
    const universe = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const home = new Authorizer(policies, homeMappings, { partition: "shared" });
    const asCarol = <Value>(
        authorizer: Authorizer,
        call: (authorization: Authorization) => Promise<Value>,
    ) => Authorization.run(authorizer, database, () => carol, environment, call);
    const created = account.reference("universe", "account-carol");
    const place = space.reference("account-carol", "shared");
    await database.insert(accountTable).values({ id: "account-carol", scope: "universe" });
    await database.insert(spaceTable).values({ id: "shared", account: "account-carol" });
    await asCarol(universe, (authorization) =>
        authorization.create(created, { owner: carol.subject }),
    );
    await asCarol(universe, (authorization) => authorization.create(place, {}));

    // let carol have everything in the space through her account
    const access = await home.resolve(database.snapshot(), "shared", carol);
    const decision = await home.check(
        database.snapshot(),
        space.permission("write"),
        place,
        access,
    );
    expect(
        await refusal(
            asCarol(home, (authorization) =>
                authorization.create(node.reference("shared", "a"), {
                    owner: carol.subject,
                }),
            ),
        ),
    ).toEqual(["BAD_REQUEST", "SCOPE_REQUIRED", "scope is required: only a scope can have owners"]);
    expect(decision.isAllowed).toBe(true);
});

test("list an account's spaces", async () => {
    const { database, alice, environment } = await openRoleFixture();
    const query = new Authorizer(policies, [
        ...mappings,
        {
            policy: space,
            table: spaceTable,
            id: "id",
            scope: "account",
            attributes: {},
            relations: {},
        },
    ]);

    // record two accounts, their spaces, and carol as the first account's owner
    const access = new TestAccess(database, environment, Scope.universe.id);
    await access.replicateScope(account.reference("universe", "account-1"), account);
    await access.bindOwner(account.reference("universe", "account-1"), carol.subject, 1);
    await access.replicateScope(account.reference("universe", "account-2"), account);
    for (const [id, owner] of [
        ["space-1", "account-1"],
        ["space-2", "account-1"],
        ["space-3", "account-2"],
    ] as const) {
        await new TestAccess(database, environment).replicateScope(
            space.reference(owner, id),
            space,
        );
        await database.insert(spaceTable).values({ id, account: owner });
    }

    // list by container: the owner sees the account's spaces, and a stranger sees none
    const listed = async (context: AccessContext) =>
        (
            await listRows(
                query,
                database.snapshot(),
                space.permission("read"),
                await query.resolve(database.snapshot(), "account-1", context),
                spaceTable,
            )
        )
            .map((row) => ({ id: row["id"] }))
            .map((row) => row.id);
    expect(await listed(carol)).toEqual(["space-1", "space-2"]);
    expect(await listed(alice)).toEqual([]);

    // list the same spaces from the scope records of every database
    await new TestAccess(database, environment).replicateScope(
        account.reference("account-1", "account-3"),
        account,
    );
    const scopes = new Authorizer(policies, mappings);
    const recorded = await listRows(
        scopes,
        database.snapshot(),
        space.permission("read"),
        await scopes.resolve(database.snapshot(), "account-1", carol),
        Scope.table,
    );
    expect(recorded.map((row) => row["scope"])).toEqual(["personal", "space-1", "space-2", "work"]);
});

test("refuse stale offers", async () => {
    const { database, query, defineRole, relate, environment } = await openRoleFixture();
    const bob = principal.user.reference("universe", "bob");
    const dave = AccessContext.of(Caller.of(principal.user.reference("universe", "dave")), 1000);

    // let bob share note a through a role, and offer dave a view of it
    const sharer = await defineRole(5, [node.permission("manage"), node.permission("read")]);
    const binding = await relate({
        object: node.reference("personal", "a"),
        role: sharer,
        subject: bob,
    });
    const offer = await Authorization.run(
        query,
        database,
        () => AccessContext.of(Caller.of(bob), 1000),
        environment,
        (authorization) =>
            Invitation.create(
                {
                    title: "Plans",
                    relationship: {
                        object: node.reference("personal", "a"),
                        relation: "viewer",
                        subject: dave.subject,
                    },
                },
                authorization,
            ),
    );

    // refuse acceptance once bob no longer has the role
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(accessRelationship)
                .where(eq(accessRelationship.id, schema.identifier("relationship").parse(binding))),
    );
    expect(
        await refusal(
            Authorization.run(
                query,
                database,
                () => dave,
                environment,
                (authorization) => Invitation.accept(offer.id, authorization),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'node.manage' is forbidden: user 'universe/bob' cannot manage node 'personal/a'",
    ]);
});

/** Open the role fixture with carol as owner of the personal space. */
async function openSpaceWithOwner() {
    const fixture = await openRoleFixture();
    const universe = new Authorizer(policies, homeMappings, { partition: Scope.universe.id });
    const home = new Authorizer(policies, homeMappings, { partition: "personal" });
    const place = space.reference("account-1", "personal");
    await fixture.database.insert(spaceTable).values({ id: "personal", account: "account-1" });
    await new TestAccess(fixture.database, fixture.environment, Scope.universe.id).bindOwner(
        place,
        carol.subject,
        carol.now,
    );

    // authorize carol at a time
    const owner = <Value>(now: number, call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(
            home,
            fixture.database,
            () => ({ ...carol, now }),
            fixture.environment,
            call,
        );

    return { ...fixture, universe, home, place, owner };
}

test("declare roles idempotently", async () => {
    const { database, place, owner } = await openSpaceWithOwner();
    const read = { packageId: node.definition.packageId, type: node.name, name: "read" };
    const write = { ...read, name: "write" };
    const declare = (declaration: RoleDeclaration, now: number) =>
        owner(now, async (authorization) =>
            present(await Role.declare(place, declaration, authorization), "the declared role"),
        );

    // declare the role, again under the same name with other permissions, and once more alike
    const subjects = [carol.subject];
    const created = await declare(
        { name: "editor", description: "Read nodes", permissions: [read], subjects },
        1000,
    );
    const changed = {
        name: "editor",
        description: "Update nodes",
        permissions: [write],
        subjects,
    };
    await declare(changed, 2000);
    const upserted = await declare(changed, 3000);

    // expect one role at its second revision, last written at the change, granting only the changed permissions
    const reading = await Transaction.open(database);
    const record = await Role.read(reading, "personal", upserted.id);
    const expected = {
        ...created,
        description: "Update nodes",
        permissions: [write],
        revision: 2,
    };
    expect([
        upserted,
        Role.describe(record, await Role.permissions(reading, upserted.id)),
        record.updatedAt,
    ]).toEqual([expected, expected, 2000]);
});

test("grant space roles inside only", async () => {
    const { database, home, place, owner, bob, readable } = await openSpaceWithOwner();

    // define a role in the space reading its nodes and the space, and bind it on the space to bob
    const reader = await owner(1000, (authorization) =>
        Role.create(
            place,
            {
                name: "reader",
                description: "Read the space and its nodes",
                permissions: [node.permission("read"), space.permission("read")],
            },
            authorization,
        ),
    );
    await owner(1000, (authorization) =>
        Relationship.grant({ object: place, role: reader.id, subject: bob.subject }, authorization),
    );

    // decide the space's row for bob and its owner, in memory and in SQL
    const snapshot = database.snapshot();
    const decide = async (context: AccessContext) => {
        const access = await home.resolve(snapshot, "personal", context);
        const listed = (
            await listRows(home, database.snapshot(), space.permission("read"), access, spaceTable)
        ).map((row) => ({ id: row["id"] }));

        return [
            (await home.check(snapshot, space.permission("read"), place, access)).isAllowed,
            listed.map((row) => row.id),
        ];
    };

    // store the binding inside the space, granting bob its nodes but not the space itself
    const [binding] = await database
        .select({ scope: accessRelationship.scope })
        .from(accessRelationship)
        .where(eq(accessRelationship.roleId, reader.id));
    expect({
        binding,
        nodes: await readable(bob),
        bob: await decide(bob),
        carol: await decide(carol),
    }).toEqual({
        binding: { scope: "personal" },
        nodes: ["a", "b", "c"],
        bob: [false, []],
        carol: [true, ["personal"]],
    });
});

test("manage declared roles", async () => {
    const { database, place, owner } = await openSpaceWithOwner();
    const read = { packageId: node.definition.packageId, type: node.name, name: "read" };
    const manager = Manager.schema.parse({
        installationId: "installation-01996ab0-0000-7000-8000-000000000001",
        packageId: "package-01996ab0-0000-7000-8000-000000000002",
        name: "roles/editor",
    });
    const request = {
        name: "editor",
        description: "Read nodes",
        permissions: [read],
        subjects: [],
    };
    const declaring = (description: string) =>
        refusal(
            owner(1000, (authorization) =>
                Role.declare(place, { ...request, description }, authorization.applying(manager)),
            ),
        );
    const direct = (description: string) =>
        refusal(
            owner(1000, (authorization) =>
                Role.declare(place, { ...request, description }, authorization),
            ),
        );

    // upsert the role as its declaration, and refuse carol changing it directly
    const declared = await declaring("Read nodes");
    const refused = await direct("Edit nodes");

    // release it as its stack does, then let carol change it and refuse the declaration taking it back
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(accessRole)
                .set({ detachedAt: 1 })
                .where(and(eq(accessRole.scope, place.id), eq(accessRole.name, "editor"))),
    );
    const changed = await direct("Edit nodes");
    const retaken = await declaring("Read nodes");

    expect({ declared, refused, changed, retaken }).toEqual({
        declared: "done",
        refused: [
            "PRECONDITION_FAILED",
            "DECLARATION_BLOCKED",
            "cannot change 'role': managed by its declaration, so detach it first",
        ],
        changed: "done",
        retaken: ["CONFLICT", "ROLE_NAME_EXISTS", "role name already exists"],
    });
});

test("refuse a role giving a permission in every package", async () => {
    // allow every type of one package, and refuse every package
    const read = { packageId: node.definition.packageId, type: null, name: "read" };
    const everywhere = { ...read, packageId: null };

    expect([
        await refusal(() => RolePermission.requireDistinct([read])),
        await refusal(() => RolePermission.requireDistinct([everywhere])),
    ]).toEqual([
        "done",
        [
            "BAD_REQUEST",
            "PERMISSION_INVALID",
            "role permission '*.read' is invalid: name the package it gives it in",
        ],
    ]);
});

test("replace declared permissions", async () => {
    const { database, place, owner } = await openSpaceWithOwner();
    const read = { packageId: node.definition.packageId, type: node.name, name: "read" };
    const write = { ...read, name: "write" };
    const remove = { ...read, name: "delete" };
    const dave = principal.user.reference("universe", "dave");
    const declare = (permissions: (typeof read)[], now: number) =>
        owner(now, (authorization) =>
            Role.declare(
                place,
                {
                    name: "maintainer",
                    description: "Maintain nodes",
                    permissions,
                    subjects: [dave],
                },
                authorization,
            ),
        );
    const rows = async (id: string) =>
        database
            .select({ id: accessRolePermission.id, name: accessRolePermission.name })
            .from(accessRolePermission)
            .where(eq(accessRolePermission.roleId, schema.identifier("role").parse(id)))
            .orderBy(asc(accessRolePermission.name));

    // declare the role, then declare it with one permission swapped, then with none
    await declare([read, write], 1000);
    const [maintainer] = await database
        .select({ id: accessRole.id })
        .from(accessRole)
        .where(eq(accessRole.name, "maintainer"));
    const declared = present(maintainer, "the maintainer role").id;
    const first = await rows(declared);
    await declare([write, remove], 2000);
    const second = await rows(declared);
    await declare([], 3000);
    const dropped = {
        roles: await database
            .select({ id: accessRole.id })
            .from(accessRole)
            .where(eq(accessRole.id, declared)),
        permissions: await rows(declared),
        bindings: await database
            .select({ id: accessRelationship.id })
            .from(accessRelationship)
            .where(eq(accessRelationship.roleId, declared)),
    };

    // leave the write permission's row and replace the read one with a new delete row
    const [readRow, writeRow] = first;
    const [added] = second;
    const ids = [...first, ...second].map((row) => row.id);
    expect({ first, second, distinct: new Set(ids).size, dropped }).toEqual({
        first: [
            { id: readRow?.id, name: "read" },
            { id: writeRow?.id, name: "write" },
        ],
        second: [{ id: added?.id, name: "delete" }, writeRow],
        distinct: 3,
        // remove the role with its permissions and binding once it grants nothing
        dropped: { roles: [], permissions: [], bindings: [] },
    });
});

test("assign a role to one subject", async () => {
    const { database, place, owner } = await openSpaceWithOwner();
    const reader = await owner(1000, (authorization) =>
        Role.create(
            place,
            { name: "reader", description: "Read nodes", permissions: [] },
            authorization,
        ),
    );

    // assign the role to carol, to dave and to dave again
    const dave = principal.user.reference("universe", "dave");
    await owner(1000, (authorization) =>
        Role.assign(place, reader.id, [carol.subject], authorization),
    );
    const [assigned] = await owner(2000, (authorization) =>
        Role.assign(place, reader.id, [dave], authorization),
    );
    const again = await owner(3000, (authorization) =>
        Role.assign(place, reader.id, [dave], authorization),
    );

    // expect only dave's first binding on the scope's object
    const rows = await database
        .select()
        .from(accessRelationship)
        .where(eq(accessRelationship.roleId, schema.identifier("role").parse(reader.id)));
    const binding = {
        id: present(assigned, "dave's binding").id,
        object: place,
        role: reader.id,
        subject: dave,
        createdAt: 2000,
        expiresAt: null,
    };
    expect([
        again,
        rows.map((row) => Relationship.decode(Table.record(accessRelationship, row))),
    ]).toEqual([[binding], [binding]]);
});

test("refuse unauthorized role changes", async () => {
    const { place, home, database, alice, owner, environment } = await openSpaceWithOwner();
    const read = [space.permission("read")];
    const reader = await owner(1000, (authorization) =>
        Role.create(
            place,
            { name: "reader", description: "Read the space", permissions: read },
            authorization,
        ),
    );

    // refuse alice defining, changing and assigning a role in carol's space
    const outsider = <Value>(call: (authorization: Authorization) => Promise<Value>) =>
        Authorization.run(home, database, () => alice, environment, call);
    expect(
        await refusal(
            outsider((authorization) =>
                Role.declare(
                    place,
                    { name: "sharer", description: "Share", permissions: read, subjects: [] },
                    authorization,
                ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'role.create' is forbidden: user 'universe/alice' cannot create space 'account-1/personal'",
    ]);
    expect(
        await refusal(
            outsider((authorization) =>
                Role.declare(
                    place,
                    { name: "reader", description: "Read", permissions: read, subjects: [] },
                    authorization,
                ),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'role.write' is forbidden: user 'universe/alice' cannot write space 'account-1/personal'",
    ]);
    expect(
        await refusal(
            outsider((authorization) =>
                Role.assign(place, reader.id, [alice.subject], authorization),
            ),
        ),
    ).toEqual([
        "FORBIDDEN",
        "PERMISSION_DENIED",
        "permission 'space.manage' is forbidden: user 'universe/alice' cannot manage space 'account-1/personal'",
    ]);
});

test("bind owners at the scope's home", async () => {
    const { universe, database, environment, place, owner } = await openSpaceWithOwner();
    const dave = principal.user.reference("universe", "dave");
    const bind = (authorizer: Authorizer) =>
        Authorization.run(
            authorizer,
            database,
            () => carol,
            environment,
            (authorization) => Role.bind(place, Role.OWNER.id, dave, authorization),
        );

    // bind dave as an owner where the universe homes the binding, and refuse it in the space's database
    expect([
        await refusal(
            owner(0, (authorization) => Role.bind(place, Role.OWNER.id, dave, authorization)),
        ),
        await bind(universe),
    ]).toEqual([
        [
            "FORBIDDEN",
            "ACCESS_DENIED",
            "access of space 'personal' is forbidden: scope 'account-1' has its home in another database",
        ],
        undefined,
    ]);
});

test("define approval roles", async () => {
    const { database, home, place, bob, defineRole, relate, environment } =
        await openSpaceWithOwner();

    // let bob define roles anywhere in the universe, and read nodes on approval
    const reviewed = await defineRole(
        3,
        [role.permission("create"), { ...node.permission("read"), mode: "approval" }],
        Scope.universe.id,
    );
    await relate({
        object: Scope.universe,
        role: reviewed,
        subject: bob.subject,
    });

    // define roles reading nodes as bob, on approval and at once
    const define = (name: string, mode: "allowed" | "approval") =>
        Authorization.run(
            home,
            database,
            () => bob,
            environment,
            async (authorization) =>
                (
                    await Role.create(
                        place,
                        {
                            name,
                            description: "Reads nodes",
                            permissions: [{ ...node.permission("read"), mode }],
                        },
                        authorization,
                    )
                ).name,
        );
    expect([
        await define("reviewed", "approval"),
        await refusal(define("direct", "allowed")),
        await refusal(
            Authorization.run(
                home,
                database,
                () => bob,
                environment,
                (authorization) =>
                    Role.create(
                        place,
                        {
                            name: "twice",
                            description: "Reads nodes twice",
                            permissions: [
                                { ...node.permission("read"), mode: "approval" },
                                { ...node.permission("read"), mode: "approval" },
                            ],
                        },
                        authorization,
                    ),
            ),
        ),
    ]).toEqual([
        "reviewed",
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            "permission 'node.read' is forbidden: user 'universe/bob' cannot read space 'account-1/personal'",
        ],
        [
            "BAD_REQUEST",
            "PERMISSION_INVALID",
            "role permission 'node.read' is invalid: a role grants it once",
        ],
    ]);
});

/** A package the fixture's schema lacks. */
const UNKNOWN = PackageId.parse("package-01996ab0-0000-7000-8000-000000000099");

test("give permissions of an unknown package", async () => {
    // let every giver define, change and give roles, each with another right on the package
    const { database, home, place, defineRole, relate, environment } = await openSpaceWithOwner();
    const administer = [
        role.permission("create"),
        role.permission("write"),
        node.permission("manage"),
    ];
    const whole = { packageId: UNKNOWN, type: null, name: "read" };
    const single = { packageId: UNKNOWN, type: "letter", name: "read" };
    const rights: Readonly<Record<string, readonly RolePermission[]>> = {
        none: [],
        whole: [whole],
        single: [single],
        approval: [{ ...whole, mode: "approval" }],
        other: [{ ...whole, name: "write" }],
        carol: [],
        limited: [whole],
        full: [whole],
    };
    let number = 0;
    for (const [name, right] of Object.entries(rights)) {
        const administrator = await defineRole(
            number++,
            [...administer, ...right],
            Scope.universe.id,
        );
        const subject = principal.user.reference("universe", name);
        await relate({ object: Scope.universe, role: administrator, subject });
    }

    // limit two of them to some permissions, one without the wildcard
    const callerOf = (name: string): AccessContext => {
        const own = AccessContext.of(Caller.of(principal.user.reference("universe", name)), 1000);
        const agent = principal.agent.reference("universe", "agent-1");
        const limits: Readonly<Record<string, readonly GrantPermission[]>> = {
            limited: [...administer, node.permission("read")].map((permission) => ({ permission })),
            full: [{ permission: "*" }],
        };
        const permissions = limits[name];

        return permissions === undefined
            ? own
            : {
                  ...own,
                  permissions,
                  actors: [agent],
                  grants: [Identifier.create("grant", environment)],
              };
    };

    // give the package's permissions in each way, to a new role and through one there already
    const note = node.reference("personal", "a");
    const dave = principal.user.reference("universe", "dave");
    const roles = { whole: await defineRole(8, [whole]), single: await defineRole(9, [single]) };
    const attempts = async (name: string, permission: RolePermission, bound: string) => {
        const caller = callerOf(name);
        const attempt = async (call: (authorization: Authorization) => Promise<unknown>) => {
            const outcome = await refusal(
                Authorization.run(home, database, () => caller, environment, call),
            );

            return typeof outcome === "string" ? outcome : outcome[1];
        };
        const title = `${name} ${permission.type}`;
        const relationship = { object: note, role: bound, subject: dave };
        const created = await attempt((authorization) =>
            Role.create(
                place,
                { name: title, description: "", permissions: [permission] },
                authorization,
            ),
        );
        const updated = await attempt(async (authorization) => {
            const empty = await Role.create(
                place,
                { name: `${title} later`, description: "", permissions: [] },
                authorization,
            );
            await Role.update(
                place,
                empty.id,
                { permissions: [permission], revision: empty.revision },
                authorization,
            );
        });
        const bind = await attempt((authorization) =>
            Relationship.touch(relationship, authorization),
        );
        const invited = await attempt((authorization) =>
            Invitation.create({ title, relationship }, authorization),
        );

        return [created, updated, bind, invited];
    };
    const outcomes: Record<string, unknown> = {};
    for (const name of Object.keys(rights)) {
        outcomes[name] = {
            whole: await attempts(name, whole, roles.whole),
            single: await attempts(name, single, roles.single),
        };
    }

    // expect the same or a wider right, at once and within the caller's limits
    const given = Array.from({ length: 4 }, () => "done");
    const refused = Array.from({ length: 4 }, () => "AUTHORITY_DENIED");
    expect(outcomes).toEqual({
        none: { whole: refused, single: refused },
        whole: { whole: given, single: given },
        single: { whole: refused, single: given },
        approval: { whole: refused, single: refused },
        other: { whole: refused, single: refused },
        carol: { whole: given, single: given },
        limited: { whole: refused, single: refused },
        full: { whole: given, single: given },
    });
});

test("give predefined roles on a space", async () => {
    const { database, query, place, defineRole, relate, environment } = await openSpaceWithOwner();

    // relate administrators to a space, who manage it
    const administered = new Policy(space.package, {
        name: "space",
        relations: { admin: { subjects: [principal.user, account.members("manage")] } },
        permissions: { ...space.definition.permissions, manage: relation("admin") },
        grantedBy: "manage",
        scope: true,
        partition: true,
    });
    const universe = new Authorizer(
        policies.map((policy) => (policy === space ? administered : policy)),
        homeMappings.map((mapping) =>
            mapping.policy === space ? { ...mapping, policy: administered } : mapping,
        ),
        { partition: Scope.universe.id },
    );
    const administrator = principal.user.reference("universe", "administrator");
    await relate({ object: place, relation: "admin", subject: administrator });

    // let another manage the space by a role on its account
    const deputy = principal.user.reference("universe", "deputy");
    const onAccount = account.reference("universe", "account-1");
    const managing = await defineRole(3, [account.permission("manage")], Scope.universe.id);
    await relate({ object: onAccount, role: managing, subject: deputy });
    await relate({
        object: place,
        relation: "admin",
        subject: { ...onAccount, relation: "manage" },
    });

    // let one manage the space alone, and one read everything too
    const manage = [space.permission("read"), space.permission("manage")];
    const reading = await defineRole(2, manage, Scope.universe.id);
    const alone = await defineRole(1, manage, Scope.universe.id);
    const manager = principal.user.reference("universe", "manager");
    const reader = principal.user.reference("universe", "reader");
    await relate({ object: Scope.universe, role: alone, subject: manager });
    await relate({ object: Scope.universe, role: reading, subject: reader });
    await relate({ object: Scope.universe, role: Role.VIEWER.id, subject: reader });

    // give the viewer role as each, and as the owner
    const viewing = async (giver: Subject, id: string) => {
        const subject = principal.user.reference("universe", id);
        const outcome = await refusal(
            Authorization.run(
                universe,
                database,
                () => AccessContext.of(Caller.of(giver), 1000),
                environment,
                (authorization) =>
                    Relationship.grant(
                        { object: place, role: Role.VIEWER.id, subject },
                        authorization,
                    ),
            ),
        );
        const snapshot = database.snapshot();
        const access = await query.resolve(
            snapshot,
            "personal",
            AccessContext.of(Caller.of(subject), 1000),
        );
        const target = node.reference("personal", "a");
        const { isAllowed } = await query.check(snapshot, node.permission("read"), target, access);

        return [outcome, isAllowed];
    };
    const refused = [
        "FORBIDDEN",
        "AUTHORITY_DENIED",
        "role permission '*:*:read' is forbidden: the caller does not have it in 'personal'",
    ];
    expect({
        manager: await viewing(manager, "dave"),
        itself: await viewing(manager, "manager"),
        deputy: await viewing(deputy, "deputy"),
        reader: await viewing(reader, "eve"),
        administrator: await viewing(administrator, "grace"),
        owner: await viewing(carol.subject, "frank"),
    }).toEqual({
        manager: [refused, false],
        itself: [refused, false],
        deputy: [refused, false],
        reader: ["done", true],
        administrator: ["done", true],
        owner: ["done", true],
    });
});

test("give predefined roles on an object with others inside", async () => {
    // nest cells in nodes, one permission following from the node and one apart
    const { database, defineRole, relate, environment } = await openSpaceWithOwner();
    const nestedCell = new Policy(module2.package, {
        name: "cell",
        relations: { parent: { subjects: [node], grantedBy: null } },
        permissions: { read: none(), write: through("parent", "write") },
    });
    const nested = new Authorizer(
        policies.map((policy) => (policy === cell ? nestedCell : policy)),
        mappings.map((mapping) =>
            mapping.policy === cell
                ? {
                      ...mapping,
                      policy: nestedCell,
                      attributes: {},
                      relations: { parent: { column: "parent" } },
                      parent: "parent",
                  }
                : mapping,
        ),
    );

    // let one use nodes alone, and one read the cells too
    const nodes = ["read", "write", "manage"].map((name) => ({
        packageId: node.definition.packageId,
        type: node.name,
        name,
    }));
    const place = space.reference(Scope.universe.id, "personal");
    const bob = principal.user.reference("universe", "bob");
    const eve = principal.user.reference("universe", "eve");
    const alone = await defineRole(1, nodes);
    const both = await defineRole(2, [...nodes, nestedCell.permission("read")]);
    await relate({ object: place, role: alone, subject: bob });
    await relate({ object: place, role: both, subject: eve });

    // give roles on a node as each
    const writer = await defineRole(3, [
        { packageId: node.definition.packageId, type: null, name: "write" },
    ]);
    const give = (giver: Subject, given: string) =>
        refusal(
            Authorization.run(
                nested,
                database,
                () => AccessContext.of(Caller.of(giver), 1000),
                environment,
                (authorization) =>
                    Relationship.touch(
                        {
                            object: node.reference("personal", "a"),
                            role: given,
                            subject: principal.user.reference("universe", "dave"),
                        },
                        authorization,
                    ),
            ),
        );
    expect({
        alone: [await give(bob, Role.VIEWER.id), await give(bob, writer)],
        both: [await give(eve, Role.VIEWER.id), await give(eve, writer)],
    }).toEqual({
        alone: [
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                "permission 'cell.read' is forbidden: user 'universe/bob' cannot read node 'personal/a'",
            ],
            "done",
        ],
        both: ["done", "done"],
    });
});

test("give predefined roles behind conditions", async () => {
    // let one use nodes alone
    const { database, defineRole, relate, environment } = await openSpaceWithOwner();
    const place = space.reference(Scope.universe.id, "personal");
    const bob = principal.user.reference("universe", "bob");
    const alone = await defineRole(
        1,
        ["read", "write", "manage"].map((name) => ({ ...node.typeReference, name })),
    );
    await relate({ object: place, role: alone, subject: bob });

    // nest documents in nodes, whose reading follows from the node under a condition
    const table = defineTable("example_document", {
        id: text("id").primaryKey(),
        scope: text("scope").notNull(),
        parent: text("parent"),
        level: textEnum("level", ["shared", "listed", "locked"]).notNull(),
        phase: textEnum("phase", ["shared", "locked"]),
        label: text("label").notNull(),
    });
    const give = async (where: Condition, limit?: Condition) => {
        const document = new Policy(module2.package, {
            name: "document",
            attributes: { level: "string", phase: "string", label: "string" },
            relations: { parent: { subjects: [node], grantedBy: null } },
            permissions: { read: intersection(resource(where), union(through("parent", "read"))) },
            ...(limit === undefined ? {} : { private: limit }),
        });
        const authorizer = new Authorizer(
            [...policies, document],
            [
                ...mappings,
                {
                    policy: document,
                    table,
                    id: "id",
                    scope: "scope",
                    attributes: { level: "level", phase: "phase", label: "label" },
                    relations: { parent: { column: "parent" } },
                    parent: "parent",
                },
            ],
        );
        const outcome = await refusal(
            Authorization.run(
                authorizer,
                database,
                () => AccessContext.of(Caller.of(bob), 1000),
                environment,
                (authorization) =>
                    Relationship.touch(
                        {
                            object: node.reference("personal", "a"),
                            role: Role.VIEWER.id,
                            subject: principal.user.reference("universe", "dave"),
                        },
                        authorization,
                    ),
            ),
        );

        return typeof outcome === "string" ? outcome : outcome[1];
    };

    // give the role where every document that is not private follows from the node
    const locked = { level: { eq: "locked" } } as const;
    const unlocked = { level: { in: ["shared", "listed"] } } as const;
    expect({
        rest: await give(unlocked, locked),
        negation: await give({ NOT: locked }, locked),
        alternative: await give(unlocked, { OR: [{ label: { eq: "draft" } }, locked] }),
        part: await give({ level: { eq: "shared" } }, locked),
        none: await give(unlocked),
        narrower: await give(unlocked, { AND: [locked, { label: { eq: "draft" } }] }),
        nullable: await give({ phase: { eq: "shared" } }, { phase: { eq: "locked" } }),
        text: await give({ label: { ne: "draft" } }, { label: { eq: "draft" } }),
        several: await give({ ...unlocked, label: { eq: "draft" } }, locked),
    }).toEqual({
        rest: "done",
        negation: "done",
        alternative: "done",
        part: "PERMISSION_DENIED",
        none: "PERMISSION_DENIED",
        narrower: "PERMISSION_DENIED",
        nullable: "PERMISSION_DENIED",
        text: "PERMISSION_DENIED",
        several: "PERMISSION_DENIED",
    });
});
