import { FOLLOWER_REVISION } from "@destack/sync/test";
import accountPackage from "../package.ts";
import objectPackage from "@destack/object/package";
import { AccessContext, Caller, principal } from "@destack/access";
import { eq } from "@destack/db";
import { Shape } from "@destack/object";
import { present } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { MemoryKeychain } from "@destack/identity";
import { expect, test, refusal } from "@destack/test";
import { MachineKey } from "../client/index.ts";
import { account, Client, client, key, Key, Machine, machine, Placement } from "../object/index.ts";
import { TestAccount, type TestPerson, OWNER_EMAIL, STRANGER_EMAIL } from "../test/index.ts";

/** A year and a day, past every key's lifetime, in milliseconds. */
const PAST_LIFETIME = 366 * 24 * 60 * 60 * 1000;

/** Reference an enrolled machine as a principal. */
function referenceOf(enrolled: MachineKey) {
    return principal.machine.reference(Scope.universe.id, enrolled.machineId);
}

/** Record the machine that a person's client signs them in on, or none. */
async function move(person: TestPerson, to: MachineKey | null): Promise<void> {
    await person.client(accountPackage).client.update({
        scope: person.id,
        id: person.clientId,
        machine: to === null ? null : referenceOf(to),
    });
}

/** Read the name an enrolled machine took in its account. */
async function nameOf(owner: TestPerson, accountId: string, enrolled: MachineKey): Promise<string> {
    return (
        await owner.client(accountPackage).machine.get({ scope: accountId, id: enrolled.machineId })
    ).name;
}

test("rotate a machine's key", async () => {
    // enroll a machine and register a new key at a clock standing still
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const enrolled = await fixture.enroll(accountId, owner);
    const rotated = new MachineKey(
        enrolled.machineId,
        new MemoryKeychain(),
        fixture.store.environment,
    );
    const { id: rotatedId } = await fixture
        .as(enrolled)
        .client(accountPackage)
        .key.create({
            scope: accountId,
            parent: { ...machine.typeReference, id: enrolled.machineId },
            ...(await rotated.generate()),
        });

    // revoke the first key, keyed by identifier as both share their creation time
    const { database } = fixture.storage;
    const keys = await database
        .select({ id: key.table.id, revokedAt: key.table.revokedAt })
        .from(key.table)
        .where(eq(key.table.parentId, enrolled.machineId))
        .orderBy(key.table.createdAt, key.table.id);
    const first = present(
        keys.find((row) => row.id !== rotatedId),
        "the enrolled key",
    );
    const active = async (now: number) =>
        (
            await database
                .snapshot()
                .read(key.table)
                .findMany({
                    where: {
                        AND: [{ parent: { id: enrolled.machineId } }, Key.authenticates(now)],
                    },
                })
        ).map((row) => row.id);
    const now = fixture.store.clock.now();
    const selected = [await active(now), await active(now + PAST_LIFETIME)];
    await owner.client(accountPackage).machine.delete({
        accountId: accountId,
        id: enrolled.machineId,
    });
    const revocations = Object.fromEntries(keys.map((row) => [row.id, row.revokedAt]));
    expect({ revocations, selected: [...selected, await active(now)] }).toEqual({
        revocations: { [first.id]: now, [rotatedId]: null },
        selected: [[rotatedId], [], []],
    });
});

test("number machine names", async () => {
    // enroll three machines proposing the same name in one account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const preferred = "laptop";
    const names: string[] = [];
    const enroll = (name: string) => fixture.enroll(accountId, owner, { name });
    for (let index = 0; index < 3; index++) {
        names.push(await nameOf(owner, accountId, await enroll(preferred)));
    }

    // take the name of a deleted machine instead of a numbered variant
    const deleted = await enroll("desktop");
    await owner.client(accountPackage).machine.delete({
        accountId: accountId,
        id: deleted.machineId,
    });
    const again = await enroll("desktop");
    const named = await owner
        .client(accountPackage)
        .machine.get({ scope: accountId, id: "desktop" });

    // expect the name to address the new machine alone
    expect([...names, await nameOf(owner, accountId, again), named.id]).toEqual([
        preferred,
        `${preferred}-2`,
        `${preferred}-3`,
        "desktop",
        again.machineId,
    ]);
});

test("show a machine its people's clients until their revocation", async () => {
    // sign two people in at one machine and a third at another
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const guest = await fixture.signIn(STRANGER_EMAIL);
    const other = await fixture.signIn("other@example.com");
    const { id: accountId } = await fixture.createAccount(owner);
    const deleted = await fixture.enroll(accountId, owner, { name: "laptop" });
    const kept = await fixture.enroll(accountId, owner, { name: "desktop" });
    await move(owner, deleted);
    await move(guest, deleted);
    await move(other, kept);

    // refuse to move a client to another machine or to none
    const moved = [await refusal(move(owner, kept)), await refusal(move(owner, null))];

    // follow the clients as the first machine, and delete it while the stream is open
    const stopping = new AbortController();
    const shape = Shape.subscription([Client.shape(deleted.machineId)], [client], {
        target: deleted.machineId,
    });
    const pages = await fixture
        .as(deleted)
        .connect(accountPackage)
        .store.stream({ ...shape, revision: FOLLOWER_REVISION }, { signal: stopping.signal });
    const followed: unknown[] = [];
    const revoked: unknown[] = [];
    let isDeleted = false;
    for await (const page of pages) {
        for (const { row } of page.changes) {
            (row["revokedAt"] === null ? followed : revoked).push(row["id"]);
        }
        if (page.complete && !isDeleted) {
            isDeleted = true;
            await owner.client(accountPackage).machine.delete({ accountId, id: deleted.machineId });
        } else if (revoked.length === 2) {
            break;
        }
    }
    stopping.abort();

    // expect both people's clients, then their revocations, and the third client as it is
    const refused = [
        "FORBIDDEN",
        "CLIENT_DENIED",
        `client '${owner.clientId}' is forbidden: belongs to another machine`,
    ];
    const people = new Set([owner.clientId, guest.clientId]);
    const stays = await other
        .client(accountPackage)
        .client.get({ scope: other.id, id: other.clientId });
    expect({
        moved,
        followed: new Set(followed),
        revoked: new Set(revoked),
        other: stays.revokedAt,
    }).toEqual({ moved: [refused, refused], followed: people, revoked: people, other: null });
});

test("operate a machine", async () => {
    // make the members of a partner's account operators of the owner's machine
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const tenant = await fixture.signIn("partner@example.com");
    const stranger = await fixture.signIn(STRANGER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const rival = await fixture.createAccount(tenant);
    const enrolled = await fixture.enroll(accountId, owner);
    const target = machine.reference(accountId, enrolled.machineId);
    const operators = { ...account.reference(tenant.id, rival.id), relation: "member" };
    await owner.client(objectPackage).relationship.create({
        object: target,
        relation: "operator",
        subject: operators,
    });
    const change = (person: TestPerson, name: "drain" | "enable") =>
        refusal(
            person.client(accountPackage).machine[name]({
                accountId: accountId,
                id: enrolled.machineId,
            }),
        );

    // read, drain and enable the machine as the tenant, and refuse renaming it
    const read = await refusal(
        tenant.client(accountPackage).machine.get({ scope: accountId, id: enrolled.machineId }),
    );
    const keys = await refusal(tenant.client(accountPackage).key.findMany({ scope: accountId }));
    const drained = await change(tenant, "drain");
    const status = (
        await owner.client(accountPackage).machine.get({ scope: accountId, id: enrolled.machineId })
    ).status;
    const enabled = await change(tenant, "enable");
    const renamed = await refusal(
        tenant.client(accountPackage).machine.rename({
            accountId: accountId,
            id: enrolled.machineId,
            name: "taken-over",
        }),
    );

    // refuse a stranger draining it
    expect([
        read,
        keys,
        drained,
        status,
        enabled,
        renamed,
        await change(stranger, "drain"),
    ]).toEqual([
        "done",
        "done",
        "done",
        "draining",
        "done",
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'machine.write' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-000000000011' cannot write machine '${accountId}/${enrolled.machineId}'`,
        ],
        ["NOT_FOUND", "OBJECT_NOT_FOUND", `machine '${enrolled.machineId}' not found`],
    ]);
});

test("record a machine's contact", async () => {
    // report the version, runtimes, host, system and update state as the machine at a clock standing still
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const enrolled = await fixture.enroll(accountId, owner);
    const machines = fixture.as(enrolled).client(accountPackage);
    const before = await machines.machine.get({ scope: accountId, id: enrolled.machineId });
    const report: Parameters<typeof Machine.isReported>[1] = {
        version: "2026.9.1",
        runtimes: ["bun", "workerd"],
        osVersion: "25.1.0",
        update: { installed: "2026.9.1", staged: "2026.9.2", status: "staged" },
        host: { platform: "Linux", architecture: "x64" },
    };
    await machines.machine.report({ accountId: accountId, id: enrolled.machineId, ...report });
    const seen = await machines.machine.get({ scope: accountId, id: enrolled.machineId });
    const hostless = await refusal(
        machines.machine.report({
            accountId: accountId,
            id: enrolled.machineId,
            version: "2026.9.1",
            runtimes: [],
            osVersion: null,
            update: null,
            host: null,
        }),
    );

    // store what the machine reported, seen at the store's time, and refuse a personal machine reporting no host
    expect(hostless).toEqual([
        "BAD_REQUEST",
        "HOST_REQUIRED",
        "host is required: a self-hosted machine reports its host",
    ]);
    expect(seen).toEqual({
        ...before,
        updatedBy: Subject.object(fixture.as(enrolled).subject),
        revision: before.revision + 1,
        version: "2026.9.1",
        runtimes: ["bun", "workerd"],
        osVersion: "25.1.0",
        update: { installed: "2026.9.1", staged: "2026.9.2", status: "staged" },
        platform: "Linux",
        architecture: "x64",
        lastSeenAt: fixture.clock.now(),
    });

    // match the record only after the report, and not another version
    expect([
        Machine.isReported(before, report),
        Machine.isReported(seen, report),
        Machine.isReported(seen, { ...report, version: "2026.9.2" }),
    ]).toEqual([false, true, false]);
});

test("refuse machine self-sharing", async () => {
    // enroll a machine of the owner's account, and a tenant account to share it with
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const tenant = await fixture.signIn("partner@example.com");
    const { id: accountId } = await fixture.createAccount(owner);
    const rival = await fixture.createAccount(tenant);
    const enrolled = await fixture.enroll(accountId, owner);
    const self = fixture.as(enrolled);
    const target = machine.reference(accountId, enrolled.machineId);

    // share it and reveal its telemetry as the machine itself
    const shared = await refusal(
        self.client(objectPackage).relationship.create({
            object: target,
            relation: "operator",
            subject: { ...account.reference(tenant.id, rival.id), relation: "member" },
        }),
    );
    const { authorizer } = fixture.store;
    const snapshot = fixture.database.snapshot();
    const access = await authorizer.resolve(
        snapshot,
        accountId,
        AccessContext.of(Caller.of(self.subject), fixture.store.clock.now()),
    );
    const revealed = await authorizer.check(snapshot, machine.permission("reveal"), target, access);
    expect({ shared, revealed }).toEqual({
        shared: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'machine.manage' is forbidden: machine 'universe/${enrolled.machineId}' cannot manage machine '${accountId}/${enrolled.machineId}'`,
        ],
        revealed: { isAllowed: false },
    });
});

test("refuse a managed machine's tunnel", async () => {
    // declare a dedicated managed machine of the owner's account
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const cloud = await fixture.declareManagedMachine(accountId, "eu");
    const target = { accountId, id: cloud.machineId };

    // report a host and publish a tunnel
    const reported = await refusal(
        fixture
            .as(cloud)
            .client(accountPackage)
            .machine.report({
                ...target,
                version: "2026.9.1",
                runtimes: ["workerd"],
                osVersion: null,
                update: null,
                host: { platform: "Linux", architecture: "x64" },
            }),
    );
    const relayed = await refusal(
        fixture
            .as(cloud)
            .client(accountPackage)
            .machine.relay({
                ...target,
                url: "https://eu.relay.test",
                lapsesAt: fixture.clock.now() + 60_000,
            }),
    );

    expect([reported, relayed]).toEqual([
        [
            "BAD_REQUEST",
            "HOST_REPORT_INVALID",
            "host report is invalid: a managed machine reports no host",
        ],
        [
            "FORBIDDEN",
            "MACHINE_MANAGED_DENIED",
            `machine '${cloud.machineId}' is forbidden: a managed machine, so it answers at its URL`,
        ],
    ]);
});

test("update roles and labels, refusing placement on a runner", async () => {
    // enroll a machine with default roles and labels
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);
    const enrolled = await fixture.enroll(accountId, owner);
    const machines = owner.client(accountPackage).machine;
    const initial = await machines.get({ scope: accountId, id: enrolled.machineId });

    // restrict the machine to runner-only with labels
    const updated = await machines.update({
        accountId,
        id: enrolled.machineId,
        roles: ["runner"],
        labels: { gpu: "true", host: "mac-mini" },
    });
    const refused = await refusal(
        Placement.requireMachine(
            fixture.storage.database.snapshot(),
            { scope: accountId },
            enrolled.machineId,
        ),
    );

    expect([initial.roles, initial.labels, updated.roles, updated.labels, refused]).toEqual([
        ["host", "runner"],
        {},
        ["runner"],
        { gpu: "true", host: "mac-mini" },
        [
            "BAD_REQUEST",
            "MACHINE_INVALID",
            `machine '${enrolled.machineId}' is invalid: not a standing machine of the space's account or one hosting it`,
        ],
    ]);
});
