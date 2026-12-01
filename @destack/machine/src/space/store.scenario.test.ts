import { Shape, PackageMount } from "@destack/object";
import {
    principal,
    AccessContext,
    Caller,
    CHAIN_PUBLICATION,
    accessRelationship,
    Role,
} from "@destack/access";
import { spaceShape, Account, user } from "@destack/account/object";
import { present, Identifier, schema, found } from "@destack/schema";
import { Scope, RequestId, type ObjectTypeReference, type Page, type Subject } from "@destack/sync";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import stackPackage from "@destack/stack/package";
import { ids, readStack, TestSpace, board, memo, TestPartition } from "../test/index.ts";
import { installation } from "@destack/stack/object";
import type { DatabaseConnection } from "@destack/db/database";
import {
    OWNER_EMAIL,
    TestComputer,
    TestDistribution,
    PUBLISHER,
    type TestComputerOptions,
    type TestWorld,
} from "@destack/machine/computer/test";
import { entry } from "@example/journal/object";
import journalPackage from "@example/journal/package";
import binderPackage from "@example/binder/package";
import { type ObjectStore, ObjectSink } from "@destack/object/server";
import { TestDatabase } from "@destack/db/test";
import { ObjectClient } from "@destack/object/device";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import accountPackage from "@destack/account/package";
import { TABLE, and, eq } from "@destack/db";
import * as accountObject from "@destack/account/object";
import type { Login } from "@destack/account/native";
import type { TestPerson } from "@destack/account/test";
import { activity } from "@destack/notification/object";
import notificationPackage from "@destack/notification/package";
import messagePackage from "@destack/message/package";
import vaultPackage from "@destack/vault/package";
import * as stackObject from "@destack/stack/object";
import { createClient } from "@destack/object/client";
import boardPackage from "@example/mention/package";

test("follow a space's rows", async () => {
    // serve a space its universe placed on the machine
    const fixture = await TestSpace.open();
    const store = await fixture.store();
    const machineId = (await fixture.space).machine.id;

    // list the replicas of the space's own shape in its database
    const expected = Shape.subscription(
        Scope.universe.id,
        [{ shape: spaceShape, keys: [{ space: ids.space, machine: machineId }] }],
        { target: ids.space, subject: principal.machine.reference(Scope.universe.id, machineId) },
    );
    const listed = await present(store.subscriber, "the space's subscriber").subscriptions(
        store.database.snapshot(),
    );
    const own = listed
        .map((each) => each.subscription)
        .filter((each) => each.name === expected.name);

    // follow the space's row, placement, assignments and serving machine at the universe
    expect(own).toEqual([expected]);
});

test("serve exchanged tokens", async () => {
    // list the space's installations as its owner, and as a person with no role in it
    const fixture = await TestSpace.open();
    await fixture.serve();
    const stranger = await fixture.universe.signIn("stranger@example.test");
    const listing = (caller: ReturnType<TestSpace["person"]>) =>
        caller.client(stackPackage).installation.list({ scope: fixture.id });
    const owned = await listing(fixture.person(fixture.owner));
    const refused = await refusal(listing(fixture.person(stranger)));

    // list the space's stack to its owner, and conceal the space from the stranger
    const stack = await readStack(fixture.database);
    expect([owned.items.map((item) => item.id), refused]).toEqual([
        [stack.id],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${fixture.id}' not found`],
    ]);
});

test("serve tracked types", async () => {
    // create a team space in the owner's account on the home computer
    const { home } = await TestComputer.home();
    const { world } = home;
    const login = await home.signIn(OWNER_EMAIL);
    const space = await home.space(login.id, world.owner.account, "team");

    // publish the journal as the platform's operator, and install it in the team space
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    await home.install(login.id, space, build, "journal");
    await home.ready(space);

    // serve the journal's entries in the space's store, its installation reading why, the space up beside them
    const served = await home.machine.space(space);
    const store = await served.store();
    const installed = present(
        await served.database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { scope: space, packageId: journalPackage.id } }),
        "the journal's installation",
    );
    const serving = installed.conditions["Serving"];
    expect({
        isServed: store.objects.some((type) => type.same(entry)),
        serving: [serving?.status, serving?.reason, serving?.message],
        health: served.health.status,
    }).toEqual({
        isServed: true,
        serving: [
            "true",
            "Served",
            `serving revision ${await targeted(served.database, installed.id)}`,
        ],
        health: "up",
    });
});

test("refuse untracked reads", async () => {
    // create a team space in the owner's account on the home computer
    const { home } = await TestComputer.home();
    const { world } = home;
    const login = await home.signIn(OWNER_EMAIL);
    const space = await home.space(login.id, world.owner.account, "team");

    // install the binders, whose sheets read through binders keeping no history
    const build = await TestDistribution.fixture("binder");
    await home.publish(TestDistribution.imageOf("binder"));
    const installing: unknown = await home
        .install(login.id, space, build, "binder")
        .catch((error: unknown) => error);

    // read the installation's Serving and its failure
    const served = await home.machine.space(space);
    const snapshot = served.database.snapshot();
    const installed = present(
        await snapshot
            .read(installation.table)
            .findFirst({ where: { scope: space, packageId: binderPackage.id } }),
        "the binders' installation",
    );
    const reason =
        "object 'sheet' records history but reads through 'binder', which has no history";
    const failure = `@destack/stack SERVING_BLOCKED: cannot serve revision '${await targeted(served.database, installed.id)}': ${reason}`;

    // refuse it alone, naming why, and keep the space up
    expect({
        installing,
        serving: [
            installed.conditions["Serving"]?.status,
            installed.conditions["Serving"]?.reason,
            installed.conditions["Serving"]?.message,
        ],
        synced: installed.conditions["Synced"]?.message,
        health: served.health.status,
        captured: world.telemetry.take().map((captured) => captured.message),
    }).toEqual({
        installing: new TypeError(`'binder' did not apply: '${failure}'`),
        serving: ["false", "Refused", reason],
        synced: failure,
        health: "up",
        captured: [
            `cannot serve revision '${await targeted(served.database, installed.id)}': ${reason}`,
        ],
    });
});

/** Read the revision an installation's rollout targets. */
async function targeted(database: DatabaseConnection, id: Identifier<"installation">) {
    const row = await database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { id: id } });

    return present(row, `the rollout of ${id}`).targetRevision?.id;
}

test("accept account tokens at home", async () => {
    // host the account's home and another space of the account, each serving the cards
    const { home, other } = await TestPartition.open();

    // write an account card at the home with an account-bound token, and read the account's cards at the other space with one
    const created = await home
        .person(home.owner, ids.account)
        .client(board)
        .card.create({
            scope: ids.account,
            requestId: RequestId.create(home.environment),
            title: "Plan",
        });
    await home.simulation.idle();
    const refused = await refusal(
        other.person(home.owner, ids.account).client(board).card.list({ scope: ids.account }),
    );
    expect({ scope: created.scope, title: created.title, refused }).toEqual({
        scope: ids.account,
        title: "Plan",
        refused: [
            "FORBIDDEN",
            "PARTITION_TOKEN_DENIED",
            "partition is forbidden: the universe token is bound to another partition",
        ],
    });
});

test("write account memos at home", async () => {
    // host the account's home and another space of the account, each serving the memos
    const { home, other } = await TestPartition.open();

    // write an account memo at the home as its owner, and the same at the other space's store
    const write = (store: ObjectStore) =>
        store.mutate(AccessContext.of(Caller.of(home.owner.subject), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [memo.call("create", { ...memo.in(ids.account), title: "Plan" })],
        });
    const [created] = await write(await home.store());
    const refused = await refusal(write(await other.store()));
    expect({ created: present(created, "the memo").scope, refused }).toEqual({
        created: ids.account,
        refused: [
            "PRECONDITION_FAILED",
            "REPLICA_BLOCKED",
            `cannot change memo rows of '${ids.account}': they are replicas here, so send changes to their home`,
        ],
    });
});

test("follow home installations", async () => {
    // open a device replica of the home for its owner
    const { home } = await TestPartition.open();
    const homeId = Account.home(ids.account);
    const device = home.simulation.environment("device");
    const local = await TestDatabase.create(ObjectClient.tables({ installation }), {
        environment: device,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    const client = await ObjectClient.open({
        environment: device,
        database: local.database,
        objects: { installation },
        scope: homeId,
        caller: home.owner.subject,
        remote: home.as(home.owner.subject).connect(stackPackage, { scope: homeId }),
    });
    const stopping = new AbortController();
    const running = client.run(stopping.signal);
    onTestFinished(async () => {
        stopping.abort();
        await running;
        await client.close();
    });

    // follow every installation of the home, as the server lists them
    const installed = client.query.installation.findMany({ orderBy: { name: "asc" } }).subscribe();
    await installed.ready;
    expect((await installed.read()).map((row) => row.name)).toEqual([
        "board",
        "forge",
        "stack",
        "vault",
    ]);
});

test("relay access to installations", async () => {
    // serve the space below its account with an installation, next to another space of the account
    const { snapshot, notes, other } = await serveInstallation();

    // relay the space's row, its own types going by their policies, and its own, its machine's and its home's access
    expect(described(await snapshot(notes, ids.space))).toEqual([
        ["destack__sync__scope", ids.space],
    ]);
    expect(located(await snapshot(notes, ids.account))).toEqual([
        ["destack__access__relationship", ids.account],
        ["destack__access__relationship", ids.account],
        ["destack__access__relationship", ids.account],
        ["destack__sync__replica_position", ids.account],
        ["destack__sync__scope", ids.account],
    ]);

    // refuse another space's installation and a scope outside the space's chain
    expect(await refusal(snapshot(other, ids.space))).toEqual([
        "FORBIDDEN",
        "FOLLOWER_OUTSIDE_TARGET_DENIED",
        `replica of '${ids.space}' is forbidden: only it and its contents can follow its replicas`,
    ]);
    expect(await refusal(snapshot(notes, "account-elsewhere"))).toEqual([
        "NOT_FOUND",
        "SCOPE_NOT_FOUND",
        `'${ids.space}' in 'account-elsewhere' not found`,
    ]);
});

test("relay the enclosing user", async () => {
    // serve the space below an account of its owner's user scope, the owner's user row replicated
    const { fixture, snapshot, notes } = await serveInstallation();
    const owner = fixture.owner.id;

    // relay her user row to the installation inside her scope
    const changes = await snapshot(notes, owner, user.typeReference);
    expect(
        changes.flatMap((change) =>
            change.table === user.table[TABLE].sqlName
                ? [[change.row["id"], change.concealed]]
                : [],
        ),
    ).toEqual([[owner, ["email", "emailVerified", "login", "timeZone", "suspendedAt"]]]);
});

/** Serve a space with one installation below its account, next to another space of the account. */
async function serveInstallation() {
    // install notes in the space as its owner, and create the account's other space at the universe
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    await fixture.releaseRow(ids.package, "2026.9.0");
    const installed = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        selection: { kind: "release", version: "2026.9.0" },
        name: "notes",
    });
    const otherSpace = Identifier.create("space", fixture.environment);
    await fixture.owner.client(accountPackage).space.create({
        accountId: ids.account,
        id: otherSpace,
        requestId: RequestId.create(fixture.machine.environment),
        name: "other",
    });
    const notes = principal.installation.reference(ids.space, installed.id);
    const other = principal.installation.reference(
        otherSpace,
        Identifier.create("installation", fixture.environment),
    );

    // read the snapshot of one scope's chain replica, with a type it propagates, as an installation with each row's scope
    const snapshot = async (as: Subject, scope: string, type?: ObjectTypeReference) => {
        const pages = await fixture
            .as(as)
            .connect(stackPackage)
            .store.stream({
                name: ObjectSink.chainName(ids.space),
                scope,
                target: ids.space,
                publication: CHAIN_PUBLICATION,
                parameters: {
                    scopes: [ids.space],
                    local: [],
                    replicated: [{ scope, types: type === undefined ? [] : [{ ...type }] }],
                    via: [],
                    between: [],
                },
                revision: FOLLOWER_REVISION,
            });
        const changes: Page["changes"][number][] = [];
        for await (const page of pages) {
            changes.push(...page.changes);
            if (page.complete) {
                break;
            }
        }

        return changes;
    };

    return { fixture, snapshot, notes, other };
}

/** Describe each relayed access row by its table and its role, permission or binding. */
function described(changes: Page["changes"]): [string, string][] {
    // name each role by its identifier
    const roles = new Map(
        changes
            .filter((change) => change.table === "destack__access__role")
            .map((change) => [change.row["id"], schema.string().parse(change.row["name"])]),
    );
    const roleOf = (row: Page["changes"][number]["row"]) => roles.get(row["roleId"]) ?? "";

    // label each row
    return changes
        .map((change): [string, string] => {
            const { row } = change;
            const label =
                change.table === "destack__access__role"
                    ? (roles.get(row["id"]) ?? "")
                    : change.table === "destack__access__role_permission"
                      ? `${roleOf(row)} ${schema.string().parse(row["type"])}.${schema.string().parse(row["name"])}`
                      : change.table === "destack__access__relationship"
                        ? `${roleOf(row)} ${schema.string().parse(row["objectType"])}`
                        : schema.string().parse(row["scope"]);

            return [change.table, label];
        })
        .toSorted((left, right) => left.join().localeCompare(right.join()));
}

/** List each change's table and scope in order. */
function located(changes: Page["changes"]): [string, string][] {
    return changes
        .map((change): [string, string] => [
            change.table,
            schema.string().parse(change.row["scope"]),
        ])
        .toSorted((left, right) => left.join().localeCompare(right.join()));
}

/** The email of the person the owner shares the board's account with. */
const STRANGER_EMAIL = "stranger@example.test";

/** A computer of the owner's serving a space, with the owner signed in on its device. */
interface Served {
    /** The computer. */
    readonly computer: TestComputer;
    /** The owner's login on the computer's device. */
    readonly login: Login["row"];
    /** The space the computer serves. */
    readonly space: Identifier<"space">;
}

test("project mentions across computers", async () => {
    // serve the owner's home on the cloud computer, its inbox in process as computers run it
    const { home, organizations } = await TestComputer.home({ organizations: [PUBLISHER] });
    const { world } = home;

    // serve the board's space on another computer behind the relay, shared with another person
    const relay = home.relay();
    const account = found(organizations, PUBLISHER.handle);
    const source = await openBoard(home, account, { relay: relay.url });
    const stranger = await grantStranger(world, source);

    // let that person mention the owner on a card the owner may read
    const recipient = principal.user.reference(Scope.universe.id, world.owner.id);
    const client = boardClient(source, stranger);
    const spaceId = source.space;
    const now = () => RequestId.create(world.universe.environment);
    const created = await client.card.create({ spaceId, requestId: now(), title: "Launch" });
    await client.card.grant({
        spaceId,
        requestId: now(),
        id: created.id,
        relation: "viewer",
        subject: recipient,
    });
    await client.card.remark({
        spaceId,
        requestId: now(),
        id: created.id,
        text: "a question for you",
        mentions: [recipient],
    });

    // read the owner's notifications from the board's space once one arrives in the home's inbox
    const notifications = (await home.machine.space(world.owner.home)).database;
    const read = async () =>
        (await notifications.select().from(activity.table))
            .filter((row) => row.recipientId === recipient.id && row.scope === spaceId)
            .map((row) => [row.content.body, row.content.title, row.summary]);
    await home.waitUntil(notifications, async () => (await read()).length === 1);
    expect(await read()).toEqual([["⁨a question for you⁩", "Mentioned", "1 mention"]]);
});

/** Serve a board's space of a shared account on a computer, with its vault, messages and inbox. */
async function openBoard(
    home: TestComputer,
    account: Identifier<"account">,
    options: TestComputerOptions = {},
): Promise<Served> {
    // serve the board's space of the shared account on a computer enrolled in it
    const { world } = home;
    const computer = await TestComputer.open({ ...options, world });
    const login = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(login, account);
    const space = await computer.space(login.id, account, "board");

    // install the board and the platform packages it needs that the space's stack lacks
    const database = (await computer.machine.space(space)).database;
    for (const [packageId, fixture, name] of [
        [vaultPackage.id, "vault", "vault"],
        [messagePackage.id, "message", "message"],
        [notificationPackage.id, "notification", "inbox"],
        [boardPackage.id, "mention", "board"],
    ] as const) {
        const installed = await database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { scope: space, packageId } });
        // publish a missing package the host lacks, then install it
        if (installed === undefined) {
            const build = await TestDistribution.fixture(fixture);
            if (!computer.machine.distribution.releases.has(packageId)) {
                await home.publish(TestDistribution.imageOf(fixture));
            }
            await computer.install(login.id, space, build, name);
        }
    }
    const served = { computer, login, space };
    await computer.waitUntil(database, async () => (await storePackage(served)) !== undefined);

    // wait until the board's sandboxed instance serves
    const row = await database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { scope: space, packageId: boardPackage.id } });
    const boardId = present(row, "the board's installation").id;
    await computer.waitUntil(
        database,
        async () => (await stackObject.Instance.endpoints(database, boardId)).length > 0,
    );

    return served;
}

/** Find the board package a computer's space store serves. */
async function storePackage(served: Served) {
    const { instance } = await served.computer.machine.space(served.space);

    return instance.packages.find((handle) => handle.id === boardPackage.id);
}

/** Let another person own a space's account with the owner, waiting for the computer's replica. */
async function grantStranger(world: TestWorld, served: Served): Promise<TestPerson> {
    // grant the stranger the predefined owner role on the account as its owner
    const stranger = await world.universe.signIn(STRANGER_EMAIL);
    const { computer, space } = served;
    const [placed] = await accountObject.Placement.find(computer.machine.directory.snapshot, [
        space,
    ]);
    const accountId = schema
        .identifier("account")
        .parse(present(placed, "the space's placement").scope);
    await world.owner.client(accountPackage).account.grant({
        scope: world.owner.id,
        id: accountId,
        requestId: RequestId.create(computer.environment),
        role: Role.OWNER,
        subject: principal.user.reference(Scope.universe.id, stranger.id),
    });

    // wait for the computer's replica of the grant
    const database = (await computer.machine.space(space)).database;
    await computer.waitUntil(
        database,
        async () =>
            (
                await database
                    .select({ id: accessRelationship.id })
                    .from(accessRelationship)
                    .where(
                        and(
                            eq(accessRelationship.objectId, accountId),
                            eq(accessRelationship.subjectId, stranger.id),
                        ),
                    )
            ).length === 1,
    );

    return stranger;
}

/** Call the board package in a computer's space store as a person. */
function boardClient(served: Served, person: TestPerson) {
    const { computer, space } = served;
    const subject = principal.user.reference(Scope.universe.id, person.id);

    return createClient(
        boardPackage,
        {
            url: `http://board.test${PackageMount.path(boardPackage.id)}`,
            fetch: async (request) => {
                // find the store's board package and hand it the call as the person
                const row = present(await storePackage(served), "the board");
                const now = computer.clock.now();
                const authentication = {
                    caller: Caller.of(subject),
                    credential: {
                        kind: "session",
                        id: Identifier.create("session", computer.environment),
                        audience: boardPackage.id,
                        scope: space,
                        verifiedAt: now,
                        expiresAt: now + 60_000,
                    },
                };
                const mounted = present(PackageMount.of(request), "the board's mount");
                const { instance } = await computer.machine.space(space);

                return instance.fetch(row, mounted.request, async () => authentication);
            },
        },
        computer.device.environment,
    );
}
