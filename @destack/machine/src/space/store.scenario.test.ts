import { ObjectCollection } from "@destack/object/client";
import { TaskGroup } from "@destack/environment";
import { EVERY_SCOPE, Shape } from "@destack/object";
import { principal, AccessContext, Caller, CHAIN_PUBLICATION, Role } from "@destack/access";
import { Account, user } from "@destack/account/object";
import { present, Identifier, schema } from "@destack/schema";
import {
    Scope,
    RequestId,
    replicaSubscription,
    ObjectTypeReference,
    type Page,
    type Subject,
} from "@destack/sync";
import { expect, refusal, test, onTestFinished } from "@destack/test";
import installationPackage from "@destack/installation/package";
import {
    causeOf,
    ids,
    readHome,
    TestSpace,
    board,
    card,
    memo,
    TestPartition,
} from "../test/index.ts";
import { installation } from "@destack/installation/object";
import type { DatabaseConnection } from "@destack/db/database";
import { OWNER_EMAIL, TestDistribution } from "@destack/machine/computer/test";
import { entry } from "@example/journal/object";
import journalPackage from "@example/journal/package";
import binderPackage from "@example/binder/package";
import { type ObjectStore, ObjectSink } from "@destack/object/server";
import { TestDatabase } from "@destack/db/test";
import { DeviceReplica } from "@destack/object/device";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import accountPackage from "@destack/account/package";
import objectPackage from "@destack/object/package";
import { TABLE, eq } from "@destack/db";
import * as accountObject from "@destack/account/object";
import { UNIVERSE_NODE } from "@destack/universe/test";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** The milliseconds a restarted store may wait for its own rows, in simulated time. */
const READY_MILLISECONDS = 5_000;

/** The replicated types of a chain subscription's parameters, by scope. */
const REPLICATED = schema
    .object({
        replicated: schema.array(
            schema.object({ scope: schema.string(), types: schema.array(ObjectTypeReference) }),
        ),
    })
    .loose();

test("follow a space's rows", async () => {
    // serve a space its universe placed on the machine
    const fixture = await TestSpace.open();
    const store = await fixture.store();
    const machineId = (await fixture.space).machine.id;

    // list the replicas of the space's own shape in its database
    const host = principal.machine.reference(Scope.universe.id, machineId);
    const { space, placement, machine } = accountObject;
    const followed = {
        scope: Scope.universe.id,
        subject: host,
        queries: [
            space.query({ scope: EVERY_SCOPE, where: { id: ids.space } }),
            placement.query({
                scope: EVERY_SCOPE,
                where: { space: { id: ids.space } },
                with: { assignments: true },
            }),
            machine.query({ scope: EVERY_SCOPE, where: { id: machineId } }),
        ],
    };
    const expected = Shape.subscription([followed], [space, placement, machine], {
        target: ids.space,
    });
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
        caller.client(installationPackage).installation.findMany({ scope: fixture.id });
    const owned = await listing(fixture.person(fixture.owner));
    const refused = await refusal(listing(fixture.person(stranger)));

    // list the space's Home to its owner, and conceal the space from the stranger
    const home = await readHome(fixture.database);
    expect([owned.map((item) => item.id), refused]).toEqual([
        [home.id],
        ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${fixture.id}' not found`],
    ]);
});

test("serve tracked types", async () => {
    // create a team space in the owner's account on the home computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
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
    expect({
        isServed: store.objects.some((type) => type.same(entry)),
        serving: Object.values(causeOf(installation, installed)),
        health: served.health.status,
    }).toEqual({
        isServed: true,
        serving: [null, ""],
        health: "up",
    });
});

test("open with an installed release's types without the universe", async () => {
    // install a published journal in a team space on the home computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const login = await home.signIn(OWNER_EMAIL);
    const space = await home.space(login.id, world.owner.account, "team");
    const build = await TestDistribution.fixture("journal");
    await home.publish(TestDistribution.imageOf("journal"));
    await home.install(login.id, space, build, "journal");
    await home.ready(space);

    // restart the computer while the universe is unreachable
    const { simulation } = world;
    simulation.network.isolate(UNIVERSE_NODE);
    const restarted = await home.restart();
    const deadline = restarted.clock.timeout(READY_MILLISECONDS);
    await simulation.wait(restarted.machine.health.waitUp(deadline));
    const served = await simulation.wait(restarted.machine.space(space));
    const store = await simulation.wait(served.store());
    await simulation.wait(store.ready(deadline));

    // serve the journal's entries from the rows the space stores
    expect(store.objects.some((type) => type.same(entry))).toBe(true);
});

test("refuse untracked reads", async () => {
    // create a team space in the owner's account on the home computer
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const login = await home.signIn(OWNER_EMAIL);
    const space = await home.space(login.id, world.owner.account, "team");

    // install the binders, with sheets that need binder history
    const build = await TestDistribution.fixture("binder");
    await home.publish(TestDistribution.imageOf("binder"));
    const installing = await refusal(home.install(login.id, space, build, "binder"));

    // read the installation's reason
    const served = await home.machine.space(space);
    const snapshot = served.database.snapshot();
    const installed = present(
        await snapshot
            .read(installation.table)
            .findFirst({ where: { scope: space, packageId: binderPackage.id } }),
        "the binders' installation",
    );
    const message =
        "object 'sheet' records history but reads through 'binder', which has no history: add tracked() to the traits of 'binder'";

    // refuse it alone, naming why, and keep the space up
    expect({
        installing,
        serving: Object.values(causeOf(installation, installed)),
        health: served.health.status,
        captured: world.telemetry.take().map((captured) => captured.message),
    }).toEqual({
        installing: [
            "PRECONDITION_FAILED",
            "INSTALLATION_BLOCKED",
            `cannot follow 'binder': failed with ${message}`,
        ],
        serving: ["Refused", message],
        health: "up",
        captured: [
            `cannot serve revision '${await targeted(served.database, installed.id)}': ${message}`,
        ],
    });
});

test("serve the others beside an app that breaks their types", async () => {
    // install the journal in a team space, beside stickers that break the types of every app
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const login = await home.signIn(OWNER_EMAIL);
    const space = await home.space(login.id, world.owner.account, "team");
    const journal = await TestDistribution.fixture("journal");
    const stickers = await TestDistribution.fixture("sticker");
    await home.publish(TestDistribution.imageOf("journal"));
    await home.publish(TestDistribution.imageOf("sticker"));
    await home.install(login.id, space, journal, "journal");
    await home.ready(space);
    const installing = await refusal(home.install(login.id, space, stickers, "sticker"));

    // read what the space serves of each app
    const served = await home.machine.space(space);
    const read = async () => {
        const store = await served.store();
        const rows = await served.database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { scope: space }, orderBy: { name: "asc" } });

        return {
            isServed: store.objects.some((type) => type.same(entry)),
            reasons: rows
                .filter(({ name }) => ["journal", "mention", "sticker"].includes(name))
                .map((row) => [row.name, causeOf(installation, row).reason]),
            health: served.health.status,
        };
    };
    const beside = await read();
    const captured = world.telemetry.take().length;

    // install another app beside them, then uninstall the stickers
    const mention = await TestDistribution.fixture("mention");
    await home.publish(TestDistribution.imageOf("mention"));
    await home.install(login.id, space, mention, "mention");
    const next = await read();
    const service = await home.installations(login.id, space);
    const until = async (isDone: (state: Awaited<ReturnType<typeof read>>) => boolean) => {
        const deadline = home.clock.timeout(READY_MILLISECONDS);
        await world.simulation.wait(
            served.database.log.waitUntil(async () => isDone(await read()), deadline),
        );

        return await read();
    };
    const rows = await service.installation.findMany({ scope: space });
    const bad = present(
        rows.find(({ name }) => name === "sticker"),
        "the stickers' installation",
    );
    await service.installation.delete({ scope: space, id: bad.id });
    const left = await until(({ reasons }) => reasons.length === 2);

    // refuse the stickers alone, and serve the apps before and after them
    const [journalServed, mentionServed] = [
        ["journal", null],
        ["mention", null],
    ];
    const refused = ["sticker", "Refused"];
    const up = { isServed: true, health: "up" };
    expect({ installing: installing[1], captured, beside, next, left }).toEqual({
        installing: "INSTALLATION_BLOCKED",
        captured: 1,
        beside: { ...up, reasons: [journalServed, refused] },
        next: { ...up, reasons: [journalServed, mentionServed, refused] },
        left: { ...up, reasons: [journalServed, mentionServed] },
    });
});

/** Read the revision an installation's rollout targets. */
async function targeted(database: DatabaseConnection, id: Identifier<"installation">) {
    const row = await database
        .snapshot()
        .read(installation.table)
        .findFirst({ where: { id: id } });

    return present(row, `the rollout of ${id}`).desired?.id;
}

test("write account objects at home only", async () => {
    // host the account's home and another space of the account, each serving the cards and the memos
    const { home, other } = await TestPartition.open();

    // write an account card at the home with an account-bound token, and read the account's cards at the other space with one
    const created = await home.person(home.owner, ids.account).client(board).card.create({
        scope: ids.account,
        title: "Plan",
    });
    await home.simulation.idle();
    const refusedToken = await refusal(
        other.person(home.owner, ids.account).client(board).card.findMany({ scope: ids.account }),
    );

    // write an account memo at the home as its owner, and the same at the other space's store
    const write = (store: ObjectStore) =>
        store.mutate(AccessContext.of(Caller.of(home.owner.subject), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [memo.call("create", { ...memo.in(ids.account), title: "Plan" })],
        });
    const [memoCreated] = await write(await home.store());
    const refusedReplica = await refusal(write(await other.store()));

    expect({
        card: [created.scope, created.title],
        refusedToken,
        memo: present(memoCreated, "the memo").scope,
        refusedReplica,
    }).toEqual({
        card: [ids.account, "Plan"],
        refusedToken: [
            "FORBIDDEN",
            "PARTITION_TOKEN_DENIED",
            "partition is forbidden: the universe token is bound to another partition",
        ],
        memo: ids.account,
        refusedReplica: [
            "PRECONDITION_FAILED",
            "REPLICA_BLOCKED",
            `cannot change memo rows of '${ids.account}': replicas here, so send changes to their home`,
        ],
    });
});

test("write a card in another space", async () => {
    // let the other space write in the home
    const { home, other } = await TestPartition.open();
    const { principal: writer } = await other.space;
    await home.owner.client(objectPackage).relationship.create({
        object: accountObject.space.reference(ids.account, home.id),
        role: Role.EDITOR,
        subject: writer,
    });
    await home.simulation.idle();

    // write a card of the home at the store of the other space
    const store = await other.store();
    const caller = AccessContext.of(Caller.of(writer), store.clock.now());
    const [created] = await store.mutate(caller, {
        id: RequestId.create(store.environment),
        calls: [card.call("create", { ...card.in(home.id), title: "Plan" })],
    });
    expect({
        created: present(created, "the card").scope,
        home: await cardsOf(home),
        other: await cardsOf(other),
    }).toEqual({ created: home.id, home: [[home.id, "Plan"]], other: [] });
});

test("refuse a token bound to no space", async () => {
    // exchange the owner's token toward the board without a space
    const { home } = await TestPartition.open();
    const { accessToken } = await home.owner.exchange(board.id, {});

    // read the cards with it at the home
    const cards = ObjectCollection.http(
        board,
        {
            url: "https://home.test",
            headers: { authorization: `Bearer ${accessToken}` },
            fetch: (request) => home.server(board).fetch(request),
        },
        home.environment,
    ).card;
    expect(await refusal(cards.findMany({ scope: ids.account }))).toEqual([
        "FORBIDDEN",
        "PARTITION_TOKEN_DENIED",
        "partition is forbidden: the universe token is bound to none",
    ]);
});

test("serve the account partition once the home's row arrives", async () => {
    // make an account's home in the test's world, its store starting before the universe's row of it arrives
    const homeId = Account.home(ids.account);
    const home = await TestSpace.open({ id: homeId, account: ids.account, name: "home" });
    await home.simulation.idle();
    const store = await home.store();

    // read the account types its chain replicates from the account
    const [chain] = await store.database
        .select({ parameters: replicaSubscription.parameters })
        .from(replicaSubscription)
        .where(eq(replicaSubscription.publication, CHAIN_PUBLICATION));
    const { replicated } = REPLICATED.parse(present(chain, "the chain").parameters);
    const account = present(
        replicated.find((each) => each.scope === ids.account),
        "the account's replicated types",
    );

    // serve the account's partition, writing its installations and replicating the rest
    expect({
        partitions: store.partitions,
        writes: store.writes(installation.typeReference, ids.account),
        replicated: account.types.map((type) => type.type).toSorted(),
    }).toEqual({
        partitions: [homeId, ids.account],
        writes: true,
        replicated: ["account", "client", "hostname"],
    });
});

test("refuse to act for a limited person", async () => {
    // act for the home's owner at the universe, and for the owner limited to reading themselves
    const { home } = await TestPartition.open();
    const partition = await home.space;
    const owner = Caller.of(home.owner.subject);
    const limited = {
        ...owner,
        permissions: [{ permission: user.permission("read"), objectId: owner.subject.id }],
    };
    const calls = [user.call("get", { id: owner.subject.id })];

    expect([
        await refusal(partition.represent(owner, calls)),
        await refusal(partition.represent(limited, calls)),
    ]).toEqual([
        "done",
        [
            "FORBIDDEN",
            "DELEGATE_DENIED",
            "acting on behalf is forbidden: the caller is limited to its permissions",
        ],
    ]);
});

test("follow home installations", async () => {
    // open a device replica of the home for its owner
    const { home } = await TestPartition.open();
    const homeId = Account.home(ids.account);
    const device = home.simulation.environment("device");
    const local = await TestDatabase.create(DeviceReplica.tables({ installation }), {
        environment: device,
        dialect: "sqlite",
    });
    onTestFinished(() => local.close());
    await DeviceReplica.migrate(local.database, homeId, { installation });
    const client = await DeviceReplica.open({
        environment: device,
        database: local.database,
        objects: { installation },
        scope: homeId,
        caller: home.owner.subject,
        remote: home.as(home.owner.subject).connect(installationPackage, { scope: homeId }),
    });
    const tasks = new TaskGroup();
    tasks.run((signal) => client.$run(signal));
    onTestFinished(async () => {
        await tasks.close();
        await client.$close();
    });

    // follow every installation of the home
    const installed = client.installation.findMany({ orderBy: { name: "asc" } }).subscribe();
    await installed.ready;
    expect((await installed.read()).map((row) => row.name)).toEqual([
        "board",
        "forge",
        "home",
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
    ).toEqual([[owner, ["suspendedAt", "email", "emailVerified", "login"]]]);
});

test("call the universe for a person under an installation's grant", async () => {
    // grant the installation to read the owner
    const { fixture, notes } = await serveInstallation();
    const { owner } = fixture;
    const granted = await owner.client(objectPackage).grant.create({
        scope: owner.id,
        delegate: notes,
        permissions: [{ permission: user.permission("read") }],
    });

    // read them as the installation acting for the owner
    const remote = (await fixture.space).remote();
    const signer = {
        subject: owner.subject,
        actors: [notes],
        grants: [granted.id],
        permissions: granted.permissions,
    };
    const ada = await fixture.universe.signIn("ada@example.test");
    const read = async (id: string) =>
        schema
            .looseObject({ id: schema.string() })
            .parse(await remote.call(Scope.universe.id, user.call("get", { id }), signer)).id;

    // read the owner's row and another person's public profile
    expect([await read(owner.id), await read(ada.id)]).toEqual([owner.id, ada.id]);
});

test("act as an agent as its editor", async () => {
    // create the owner's agent in the account
    const { fixture, notes } = await serveInstallation();
    const accounts = fixture.owner.client(accountPackage);
    const created = await accounts.agent.create({ scope: ids.account, name: "Release Manager" });
    const writer = principal.agent.reference(ids.account, created.id);

    // refuse notes, then let it act as the agent as an editor
    const store = await fixture.store();
    const now = fixture.environment.clock.now();
    const before = await refusal(store.impersonate(notes, writer, now));
    await fixture.owner.client(objectPackage).relationship.create({
        object: accountObject.agent.reference(ids.account, created.id),
        role: Role.EDITOR,
        subject: notes,
    });
    const after = await store.impersonate(notes, writer, now);

    expect({ before, after: [after.subject, after.actors] }).toEqual({
        before: [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            "impersonation is forbidden: needs permission 'impersonate'",
        ],
        after: [writer, [notes]],
    });
});

/** Read the scope and the title of each card that a space stores. */
async function cardsOf(fixture: TestSpace) {
    const rows = await fixture.database.snapshot().read(card.table).findMany({});

    return rows.map(({ scope, title }) => [scope, title]);
}

/** Serve a space with one installation below its account, next to another space of the account. */
async function serveInstallation() {
    // install notes and create the account's other space
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(installationPackage);
    await fixture.releaseRow(ids.package, "2026.9.0");
    const installed = await installer.installation.create({
        scope: ids.space,
        packageId: ids.package,
        source: { kind: "release", version: "2026.9.0" },
        name: "notes",
        trust: "untrusted",
    });
    const otherSpace = Identifier.create("space", fixture.environment);
    await fixture.owner.client(accountPackage).space.create({
        accountId: ids.account,
        id: otherSpace,
        name: "other",
        title: "other",
    });
    const notes = principal.installation.reference(ids.space, installed.id);
    const other = principal.installation.reference(
        otherSpace,
        Identifier.create("installation", fixture.environment),
    );

    // read the snapshot of one scope's chain replica with a type it propagates
    const snapshot = async (as: Subject, scope: string, type?: ObjectTypeReference) => {
        const pages = await fixture
            .as(as)
            .connect(installationPackage)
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
