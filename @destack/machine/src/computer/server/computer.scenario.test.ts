import { TEST_UNIVERSE } from "@destack/universe/test";
import { log, LogData } from "@destack/observability/object";
import { ObjectReference, ReplicaSet, Scope, RequestId, Subject } from "@destack/sync";
import { fileURLToPath } from "node:url";
import {
    AccessContext,
    Authentication,
    Caller,
    principal,
    accessRelationship,
    accessRole,
    Manager,
} from "@destack/access";
import * as accountObject from "@destack/account/object";
import { eq, ne, or } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Identifier, present, schema } from "@destack/schema";
import { CallError } from "@destack/object";
import { ObjectSink } from "@destack/object/server";
import observabilityPackage from "@destack/observability/package";
import { ObjectCollection } from "@destack/object/client";
import { expect, type Refusal, refusal, test } from "@destack/test";
import { checkout } from "../checkout/index.ts";
import { Authenticator } from "../device/authentication/index.ts";
import { CLIENT_KEYS, ClientKey, currentLogin, type Login } from "@destack/account/native";
import installationPackage from "@destack/installation/package";
import machinePackage from "../../package.ts";
import { ComputerServer } from "./computer.ts";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { OWNER_EMAIL, TestComputer } from "../test/index.ts";
import { distribution } from "@destack/update/object";
import updatePackage from "@destack/update/package";
import { Installation, installation } from "@destack/installation/object";
import accountPackage from "@destack/account/package";
import { HOME, TestWorld } from "../../test/world.ts";
import * as scenarios from "../../scenario/home.ts";

/** The fixture stack package, used as a registered checkout. */
const startFixture = fileURLToPath(new URL("../../../tests/fixture/start/", import.meta.url));

/** The ways an account ends a login. */
const LOGIN_ENDS = ["client", "consent", "suspend", "delete"] as const;

/** How long a change at the universe takes to a computer: 2 s, far above one page. */
const ARRIVAL_MILLISECONDS = 2000;

/** How long a computer stays without a network: ten minutes, ten tokens. */
const OFFLINE_MILLISECONDS = 10 * TOKEN_LIFETIME_MILLISECONDS;

/** The refusal of a proof for an ended login. */
const SIGNED_OUT: Refusal = [
    "UNAUTHORIZED",
    "SIGN_IN_UNAUTHENTICATED",
    "authentication required: signed out",
];

/** The reason of a lost connection in a world without a machine for the region. */
const UNSERVED = "CONNECTION_UNAVAILABLE";

/** End a login in the account of the world's owner. */
async function endLogin(
    world: TestWorld,
    row: Login["row"],
    end: (typeof LOGIN_ENDS)[number],
): Promise<void> {
    const { owner, universe } = world;
    const account = owner.client(accountPackage);
    const scope = owner.id;

    // revoke the login's client
    if (end === "client") {
        await account.client.revoke({
            scope,
            id: accountObject.client.identifier(row.client.id),
        });
    }
    // revoke the consent that the login's refresh token rests on
    else if (end === "consent") {
        const consent = await account.oauthConsent.findFirst({
            scope,
            where: { clientId: row.client.id },
        });
        await account.oauthConsent.revoke({
            userId: scope,
            id: present(consent, "the consent").id,
        });
    }
    // suspend the person as an operator
    else if (end === "suspend") {
        const operator = await universe.elevate(await universe.operator());
        await operator.client(accountPackage).user.suspend({ id: scope });
    }
    // delete the person
    else {
        const elevated = await universe.elevate(owner);
        await elevated.client(accountPackage).user.delete({ id: scope });
    }
}

/** Prove a login's client to its computer with the stored key, "done" once accepted. */
async function proved(computer: TestComputer, row: Login["row"]): Promise<Refusal> {
    const keychain = present(computer.keychains.get(CLIENT_KEYS), "the keychain of client keys");
    const keys = new ClientKey(keychain, computer.environment);
    const proof = await keys.prove(accountObject.client.identifier(row.client.id));
    const request = new Request("http://127.0.0.1/status", {
        headers: { authorization: `Bearer ${proof}` },
    });

    return refusal(computer.computer.authenticator.authenticate(request, machinePackage.id));
}

/** Take the reasons of the failures a computer's world captured, each once. */
function reasonsOf(computer: TestComputer): string[] {
    const reasons = computer.takeRefusals().map((refused) => refused[1]);

    return [...new Set(reasons)];
}

/** Connect to the stack package of a space at its machine as a person signed in on a computer. */
async function stackOf(
    computer: TestComputer,
    login: Identifier<"login">,
    spaceId: Identifier<"space">,
) {
    const { device } = computer;

    return ObjectCollection.http(
        installationPackage,
        (await device.session(login)).endpoint(
            installationPackage.id,
            await device.host({ space: spaceId }),
        ),
        device.environment,
    );
}

/** Call a procedure as an installation the gateway forwards. */
function installationCall(
    authentication: Parameters<Authenticator["authorizeMachine"]>[0]["access"]["authentication"],
    permission: "rows" | "own" | "read",
): Parameters<Authenticator["authorizeMachine"]>[0] {
    return {
        request: {
            credential: () => ({
                kind: "installation",
                id: "instance-1",
                audience: machinePackage.id,
                verifiedAt: 0,
                expiresAt: TOKEN_LIFETIME_MILLISECONDS,
            }),
        },
        access: {
            authentication,
            permission:
                permission === "rows"
                    ? "rows"
                    : permission === "own"
                      ? {
                            principals: [
                                {
                                    packageId: principal.machine.definition.packageId,
                                    type: principal.machine.definition.name,
                                },
                            ],
                        }
                      : {
                            packageId: machinePackage.id,
                            type: "computer",
                            name: permission,
                        },
        },
    };
}

/** Describe an authorization by its outcome: allowed, or the refusal's message. */
async function outcome(authorizing: Promise<void>): Promise<string> {
    const refused = await refusal(authorizing);

    return refused === "done" ? "allowed" : refused[2];
}

test("authorize a computer's procedures", async () => {
    // allow a served service's permissionless and public procedures, and the owner's alone otherwise
    const computer = await TestComputer.open();
    const opened = computer.computer;
    const { authenticator } = opened;
    const anonymous = {
        ...installationCall("public", "rows"),
        context: {
            credential: () => {
                throw CallError.http("UNAUTHORIZED", { message: "missing bearer credential" });
            },
        },
    };
    const authorized = [
        await outcome(authenticator.authorizeSpace(anonymous)),
        await outcome(authenticator.authorizeSpace(installationCall("identity", "own"))),
        await outcome(authenticator.authorizeSpace(installationCall("machine", "own"))),
        await outcome(authenticator.authorizeMachine(installationCall("identity", "own"))),
        await outcome(authenticator.authorizeMachine(installationCall("identity", "read"))),
    ];

    // record a distribution as the device and ask to stage it, which a development build cannot take
    const { device } = computer;
    const now = computer.clock.now();
    const [row] = await opened.objects.mutate(opened.objects.as(distribution, now), {
        id: RequestId.create(opened.objects.environment),
        calls: [
            distribution.call("create", { ...distribution.in(device.id), installed: "2026.9.0" }),
        ],
    });
    const staged = await refusal(
        computer.connect(updatePackage).distribution.stage({
            deviceId: device.id,
            id: present(row, "the recorded distribution").id,
        }),
    );

    // call stop as another device, then as this one, on this computer's owner credential
    const machineId = computer.machine.id;
    const stop = (id: Identifier<"device">) => {
        const subject = principal.device.reference(Scope.universe.id, id);
        const at = computer.clock.now();
        const authentication: Authentication = {
            caller: Caller.of(subject),
            credential: {
                kind: "local",
                id,
                audience: machinePackage.id,
                verifiedAt: at,
                expiresAt: at + TOKEN_LIFETIME_MILLISECONDS,
            },
        };
        const client = ObjectCollection.http(
            machinePackage,
            {
                url: "http://127.0.0.1/",
                fetch: (request: Request) =>
                    opened.instance.fetch(machinePackage, request, async () => authentication),
            },
            device.environment,
        );

        return refusal(
            client.computer.stop({
                deviceId: device.id,
                id: machineId,
            }),
        );
    };
    const other = await stop(Identifier.create("device", computer.environment));
    const own = await stop(device.id);

    expect({ authorized, staged, other, own }).toEqual({
        authorized: [
            "allowed",
            "allowed",
            "machine procedure is forbidden: only the owner can call machine procedures",
            "machine procedure is forbidden: only the owner can call the machine's own procedures",
            "allowed",
        ],
        staged: [
            "PRECONDITION_FAILED",
            "DEVELOPMENT_BUILD_BLOCKED",
            "cannot update: development builds cannot take published updates",
        ],
        // refuse another device, which sees nothing of this device's scope, and stop as this one
        other: ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${device.id}' not found`],
        own: "done",
    });
});

test("authenticate owner calls", async () => {
    // ask as the owner directly, from another computer through a proxy naming the loopback host, and from a browser
    const computer = await TestComputer.open();
    const { device, authenticator } = computer.computer;
    const asked = (headers: Record<string, string>) =>
        refusal(
            authenticator.authenticate(
                new Request("http://127.0.0.1/rpc", {
                    headers: { authorization: `Bearer ${authenticator.token}`, ...headers },
                }),
                machinePackage.id,
            ),
        );
    const [local, remote, browser] = [
        await asked({}),
        await asked({ forwarded: "for=203.0.113.9" }),
        await asked({ origin: "http://127.0.0.1:3000" }),
    ];

    // sign the owner in, then cut the computer off from the account
    const signedIn = await computer.signIn(OWNER_EMAIL);
    computer.world.simulation.network.isolate(computer.node);
    const registration = schema.identifier("client").parse(signedIn.client.id);
    const proof = await device.credential.prove(await device.signedIn(signedIn.id));

    // take the client's proof from this machine as the person
    const authentication = await authenticator.authenticate(
        new Request("http://127.0.0.1/status", { headers: { authorization: `Bearer ${proof}` } }),
        machinePackage.id,
    );
    const { verifiedAt } = present(authentication, "the person's authentication").credential;
    const owner = principal.user.reference(Scope.universe.id, computer.world.owner.id);

    // accept the owner's direct call alone, and the person's client by its proof, asking no account
    const refused = [
        "UNAUTHORIZED",
        "ORIGIN_UNAUTHENTICATED",
        "authentication required: the credential is not accepted from this origin",
    ];
    const { revocation, ...client } = present(authentication, "the person's authentication");
    expect({ owner: [local, remote, browser], client, isRevoked: revocation?.aborted }).toEqual({
        isRevoked: false,
        owner: ["done", refused, refused],
        // the person, contained in this computer's device
        client: {
            caller: { ...Caller.of(owner), groups: [{ ...device.subject, relation: "contained" }] },
            credential: {
                kind: "session",
                id: registration,
                client: registration,
                audience: machinePackage.id,
                verifiedAt,
                expiresAt: verifiedAt + TOKEN_LIFETIME_MILLISECONDS,
            },
        },
    });
});

test("record each start", async () => {
    const opened = await TestComputer.open();
    const client = opened.connect(machinePackage);
    const machineId = opened.machine.id;
    const deviceId = opened.device.id;
    const device = principal.device.reference(Scope.universe.id, deviceId);
    const read = async () => (await client.computer.get({ scope: deviceId, id: machineId })).tunnel;
    const record = async (startedAt: number) =>
        await ComputerServer.record(
            opened.computer.objects,
            { device: deviceId, machine: machineId },
            { version: machinePackage.version, pid: 4343, startedAt },
            undefined,
        );

    // record the next start's process on the same record, as the device storing it
    const { id: first, tunnel: unrelayed } = await client.computer.get({
        scope: deviceId,
        id: machineId,
    });
    const startedAt = opened.clock.now();
    await record(startedAt);

    // store one machine record in the device, written by the device's own packages in order
    const writer = device;
    const { createdAt, updatedAt, ...status } = await client.computer.get({
        scope: deviceId,
        id: machineId,
    });

    // open the tunnel, lose it, then start the next process
    const tunnels = [unrelayed];
    await ComputerServer.link(opened.computer.objects, machineId, "open");
    tunnels.push(await read());
    await ComputerServer.link(opened.computer.objects, machineId, "dialing");
    tunnels.push(await read());
    await record(opened.clock.now());
    tunnels.push(await read());

    // expect one record, no tunnel without a relay, then each status, then none for the new process
    expect([status, createdAt <= updatedAt, tunnels]).toEqual([
        {
            id: first,
            machine: principal.machine.reference(Scope.universe.id, machineId),
            scope: deviceId,
            version: machinePackage.version,
            pid: 4343,
            startedAt,
            tunnel: "none",
            enrollment: null,
            labels: {},
            createdBy: Subject.object(writer),
            updatedBy: Subject.object(writer),
            ...Manager.values(null),
            revision: 2,
        },
        true,
        ["none", "open", "dialing", "none"],
    ]);
});

test("send desktop telemetry", async () => {
    // open the owner's home
    const world = await TestWorld.open(scenarios.home);
    const computer = await world.computer(HOME);
    const { login } = world;
    const { device, machine } = computer;
    const session = await device.session(login);
    const home = accountObject.Account.home((await session.personal(session.credential.userId)).id);

    // export a desktop's failure log to the home's observability as its person
    const now = computer.clock.now();
    const record = {
        timeUnixNano: String(now * 1_000_000),
        eventName: "inbox.failed",
        body: { stringValue: "the inbox stopped" },
        attributes: [],
    };
    const scope = { name: "@destack/desktop", version: "2026.9.2" };
    const body = {
        resourceLogs: [
            { resource: { attributes: [] }, scopeLogs: [{ scope, logRecords: [record] }] },
        ],
    };
    const exported = await (
        await device.session(login)
    ).send(
        new Request("http://127.0.0.1/v1/logs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        }),
        observabilityPackage.id,
        await device.host({ space: home }),
    );
    expect([exported.status, await exported.text()]).toEqual([200, "{}"]);

    // read the desktop's records back from the home's events, beside its own installations' logs
    const { events } = await machine.space(home);
    const logged = await events.query(log.eventKind(), { scopes: [home] }, { limit: 10 });
    const desktop = logged.events.flatMap((found) => {
        const data = LogData.parse(found.data);

        return data.instrumentation.name === scope.name ? [[found.keys["name"], data.body]] : [];
    });
    expect(desktop).toEqual([["inbox.failed", "the inbox stopped"]]);
});

test("serve only while enrolled", async () => {
    const opened = await TestComputer.open();
    const { machine } = opened;
    const { owner, universe } = opened.world;
    const client = opened.connect(machinePackage);
    const machineId = machine.id;
    const deviceId = opened.device.id;

    // sign the owner in with the code their issuer mails
    const created = await opened.signIn(OWNER_EMAIL);

    // enroll as the owner and revoke
    const idle = await machine.isEnrolled();
    const enrolled = await client.computer.enroll({
        deviceId,
        id: machineId,
        login: created.id,
        accountId: owner.account,
        name: "workstation",
    });
    const serving = await machine.isEnrolled();
    await client.computer.revoke({
        deviceId,
        id: machineId,
    });
    const revoked = await client.computer.get({ scope: deviceId, id: machineId });
    const again = await refusal(
        client.computer.enroll({
            deviceId,
            id: machineId,
            login: created.id,
            accountId: owner.account,
        }),
    );
    const registered = await universe.storage.database
        .select({
            name: accountObject.machine.table.name,
            deletedAt: accountObject.machine.table.deletedAt,
        })
        .from(accountObject.machine.table)
        .where(eq(accountObject.machine.table.id, machineId));

    // serve spaces only while enrolled and refuse enrolling a revoked machine again
    expect({
        isEnrolled: [idle, serving, await machine.isEnrolled()],
        enrolled: enrolled.enrollment,
        revoked: revoked.enrollment,
        again,
        registered: registered.map((row) => ({
            name: row.name,
            isDeleted: row.deletedAt !== null,
        })),
    }).toEqual({
        isEnrolled: [false, true, false],
        enrolled: {
            kind: "self",
            universe: TEST_UNIVERSE.toJSON(),
            accountId: owner.account,
            status: "enrolled",
        },
        revoked: { ...enrolled.enrollment, status: "revoked" },
        again: [
            "PRECONDITION_FAILED",
            "MACHINE_BLOCKED",
            "cannot enroll this machine: was revoked, and a revoked machine can only enroll as a new machine",
        ],
        registered: [{ name: "workstation", isDeleted: true }],
    });
});

test("provision each person's spaces on one machine", async () => {
    const opened = await TestComputer.open();
    const { machine } = opened;
    const { owner, universe } = opened.world;
    const client = opened.connect(machinePackage);
    const target = { deviceId: opened.device.id, id: machine.id };

    // enroll as the owner, then sign a second person in and provision theirs, twice at once and again
    await opened.enroll(await opened.signIn(OWNER_EMAIL), owner.account);
    const second = await opened.signIn("second@example.com");
    const provision = () => client.computer.provision({ ...target, login: second.id });
    await Promise.all([provision(), provision()]);
    await provision();

    // read each person's spaces of this machine, and where the universe placed them
    const { database } = universe.storage;
    const spaces = await database
        .select({
            account: accountObject.space.table.scope,
            role: accountObject.space.table.role,
            title: accountObject.space.table.title,
            machine: accountObject.placement.table.machineId,
            name: accountObject.machine.table.name,
        })
        .from(accountObject.space.table)
        .innerJoin(
            accountObject.placement.table,
            eq(accountObject.placement.table.spaceId, accountObject.space.table.id),
        )
        .innerJoin(
            accountObject.machine.table,
            eq(accountObject.machine.table.id, accountObject.placement.table.machineId),
        )
        .where(ne(accountObject.space.table.role, "regular"));

    // keep one sandbox space per person, each in their account on this machine
    expect({
        spaces: spaces
            .map((each) => [
                each.account === owner.account,
                each.role,
                each.title === `Sandbox on ${each.name}`,
                each.machine,
            ])
            .toSorted((left, right) => String(left).localeCompare(String(right))),
        captured: opened.captured(),
    }).toEqual({
        spaces: [
            [false, "sandbox", true, machine.id],
            [true, "sandbox", true, machine.id],
        ],
        captured: [],
    });
});

test("provision one person's sandbox on two computers", async () => {
    // enroll two computers of the owner
    const opened = await TestComputer.open();
    const { owner, universe } = opened.world;
    const other = await TestComputer.open({ world: opened.world });
    for (const computer of [opened, other]) {
        await computer.enroll(await computer.signIn(OWNER_EMAIL), owner.account);
    }

    // expect a sandbox space for each, under names of their own
    const { space: spaces } = accountObject;
    const rows = await universe.storage.database
        .select({ name: spaces.table.name, title: spaces.table.title })
        .from(spaces.table)
        .where(eq(spaces.table.role, "sandbox"))
        .orderBy(spaces.table.name);
    const { name: first } = await opened.machine.record();
    const { name: second } = await other.machine.record();
    expect({ rows, captured: [...opened.captured(), ...other.captured()] }).toEqual({
        rows: [
            { name: "sandbox", title: `Sandbox on ${first}` },
            { name: "sandbox-2", title: `Sandbox on ${second}` },
        ],
        captured: [],
    });
});

test("drain the spaces before a revoke", async () => {
    const opened = await TestComputer.open();
    const { machine, device } = opened;
    const { owner } = opened.world;
    const signedIn = await opened.signIn(OWNER_EMAIL);
    await opened.enroll(signedIn, owner.account);

    // create a space and start it, its installations still starting
    const session = await device.session(signedIn.id);
    const created = await opened.world.simulation.wait(
        session.client(accountPackage).space.create({
            accountId: owner.account,
            name: "work",
            title: "work",
            machine: machine.id,
        }),
    );
    const space = await opened.world.simulation.wait(machine.space(created.id));

    // wait until an installation is bound, the space serving it next
    await opened.waitUntil(space.database, async () => {
        const rows = await space.database.snapshot().read(installation.table).findMany();

        return rows.some((row) => Installation.isBound(row) && row.current === null);
    });

    // revoke the machine while the space's controllers serve its installations
    await opened.connect(machinePackage).computer.revoke({
        deviceId: device.id,
        id: machine.id,
    });

    // close the space before the enrollment goes, so no installation fails to start
    expect({
        machine: [machine.health.status, machine.health.reason],
        space: [space.health.status, space.health.reason],
        spaces: await machine.spaces(),
    }).toEqual({
        machine: ["down", "it is revoked"],
        space: ["stopped", "the space closed"],
        spaces: [],
    });
});

test("drain and resume the follows", async () => {
    // serve a space on an enrolled computer until its follows settle
    const opened = await TestComputer.open();
    const { machine, device } = opened;
    const { owner, simulation } = opened.world;
    const signedIn = await opened.signIn(OWNER_EMAIL);
    await opened.enroll(signedIn, owner.account);
    await opened.space(signedIn.id, owner.account, "work");
    await simulation.idle();

    // start each follow once more as the machine drains
    const follows = await ReplicaSet.subscriptions(machine.database.snapshot(), "pull");
    const { log: origin } = await machine.database.log.position();
    const revision = { log: origin, epoch: "first", sequence: 0 };
    const chain = ObjectSink.chainName(machine.id);
    const stopping = new AbortController();
    const restarted = Promise.allSettled(
        follows.map((subscription) =>
            Array.fromAsync(
                machine
                    .publisher(subscription.name === chain ? machine.id : subscription.scope)
                    .stream({ ...subscription, revision, origin }, stopping.signal),
            ),
        ),
    );

    // drain the machine, and list the calls and replicas that failed since
    const { spans } = simulation.telemetry;
    const before = spans.length;
    await simulation.wait(machine.drain());
    await simulation.idle();
    const failed = simulation.telemetry.spans
        .slice(before)
        .flatMap(({ name, status }) =>
            status.message === undefined ? [] : [[name, status.message]],
        );
    const replicas = new ReplicaSet(machine.database);
    const marked = follows
        .map(({ name, scope }) => replicas.marked(name, scope))
        .filter((mark) => mark !== undefined && "failure" in mark);

    // stop the follows started beside the machine's own
    stopping.abort();
    await simulation.wait(restarted);

    // create a space at the universe while the machine is drained
    const created = await simulation.wait(
        (await device.session(signedIn.id)).client(accountPackage).space.create({
            accountId: owner.account,
            name: "later",
            title: "later",
            machine: machine.id,
        }),
    );
    const placed = () =>
        machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: created.id } } });
    await simulation.idle();
    const isPlacedWhileDrained = (await placed()) !== undefined;

    // expect no failure, and the space once the machine resumes
    expect({ failed, marked, isPlacedWhileDrained, captured: opened.captured() }).toEqual({
        failed: [],
        marked: [],
        isPlacedWhileDrained: false,
        captured: [],
    });
    await simulation.wait(machine.resume());
    await simulation.until(async () => (await placed()) !== undefined);
});

test("pause while draining", async () => {
    const opened = await TestComputer.open();
    const { machine, device } = opened;
    const { owner } = opened.world;
    const signedIn = await opened.signIn(OWNER_EMAIL);
    await opened.enroll(signedIn, owner.account);
    const created = await opened.space(signedIn.id, owner.account, "work");
    const service = await stackOf(opened, signedIn.id, created);

    // drain or enable the machine as the owner, and list the space's sockets
    const accounts = (await device.session(signedIn.id)).client(accountPackage);
    const change = (name: "drain" | "enable") =>
        accounts.machine[name]({
            accountId: owner.account,
            id: machine.id,
        });
    const list = () => refusal(service.socket.findMany({ scope: created }));
    const paused = [
        "SERVICE_UNAVAILABLE",
        "SERVER_UNAVAILABLE",
        `server '${machine.id}' is unavailable: down: its account set its status to draining`,
    ];

    // drain the machine until its space closed, refusing the space's calls and starts
    const { simulation } = opened.world;
    await change("drain");
    await simulation.until(
        async () => machine.health.status === "down" && (await machine.spaces()).length === 0,
    );
    expect([await list(), await refusal(machine.space(created))]).toEqual([paused, paused]);

    // enable it until it serves the space again
    await change("enable");
    await simulation.until(async () => (await list()) === "done");
});

test("decide checkout permissions", async () => {
    // enroll a computer, and register a checkout as its local client
    const opened = await TestComputer.open();
    const { machine, world } = opened;
    await opened.enroll(await opened.signIn(OWNER_EMAIL), world.owner.account);
    const client = opened.connect(machinePackage);
    const registered = await client.checkout.create({
        machineId: machine.id,
        directory: startFixture,
        source: { kind: "existing" },
    });
    const read = await client.checkout.get({ scope: machine.id, id: registered.id });

    // read the roles and bindings in the machine's partition and at the universe
    const bound = async (database: DatabaseConnection) => ({
        roles: (
            await database.select().from(accessRole).where(eq(accessRole.scope, machine.id))
        ).map((row) => row.name),
        bindings: (
            await database
                .select()
                .from(accessRelationship)
                .where(
                    or(
                        eq(accessRelationship.scope, machine.id),
                        eq(accessRelationship.objectId, machine.id),
                    ),
                )
        )
            .filter((row) => row.roleId !== null)
            .map((row) => [row.scope, row.subjectType, row.subjectId]),
    });
    const stored = {
        partition: await bound(opened.computer.machineObjects().database),
        universe: await bound(world.universe.storage.database),
        read: read.id,
    };

    // decide each caller's permissions on the checkout in the partition
    const partition = opened.computer.machineObjects();
    const owner = principal.user.reference(Scope.universe.id, world.owner.id);
    const local = principal.machine.reference(Scope.universe.id, machine.id);
    const stranger = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", opened.environment),
    );
    const target = checkout.reference(machine.id, registered.id);
    const decide = async (subject: ObjectReference, name: "read" | "write" | "push") => {
        const snapshot = partition.database.snapshot();
        const access = await partition.authorizer.resolve(
            snapshot,
            machine.id,
            AccessContext.of(Caller.of(subject), opened.clock.now()),
        );
        const decided = await partition.authorizer.check(
            snapshot,
            checkout.permission(name),
            target,
            access,
        );

        return decided.isAllowed;
    };

    // wait until the chain above the machine synced, letting the owner operate the machine
    await opened.waitUntil(partition.database, async () =>
        decide(owner, "read").catch(() => false),
    );
    const permissions = async (subject: ObjectReference) => [
        await decide(subject, "read"),
        await decide(subject, "write"),
        await decide(subject, "push"),
    ];
    const decided = {
        owner: await permissions(owner),
        local: await permissions(local),
        stranger: await permissions(stranger),
    };
    expect([stored, decided, opened.captured()]).toEqual([
        {
            // store no role, as the base packages request nothing there and act on their own types by their policies
            partition: { roles: [], bindings: [] },
            universe: { roles: [], bindings: [] },
            read: registered.id,
        },
        { owner: [true, true, true], local: [true, true, true], stranger: [false, false, false] },
        [],
    ]);
});

test("consent to work for the machine's operators", async () => {
    // enroll a computer as the owner, and serve a space of theirs on it
    const opened = await TestComputer.open();
    const { machine, world } = opened;
    const login = await opened.signIn(OWNER_EMAIL);
    await opened.enroll(login, world.owner.account);
    const served = await opened.space(login.id, world.owner.account, "work");

    // consent to a person's work in a space elsewhere or in the served one
    const partition = opened.computer.machineObjects();
    const owner = principal.user.reference(Scope.universe.id, world.owner.id);
    const stranger = principal.user.reference(
        Scope.universe.id,
        Identifier.create("user", opened.environment),
    );
    const elsewhere = Identifier.create("space", opened.environment);
    const consent = (subject: Subject, spaceId: Identifier<"space">) =>
        outcome(machine.consent(subject, spaceId, partition, new AbortController().signal));
    expect({
        owner: await consent(owner, elsewhere),
        stranger: await consent(stranger, elsewhere),
        served: await consent(stranger, served),
        captured: opened.captured(),
    }).toEqual({
        // run the owner's work for any space, a stranger's only in a space this machine serves
        owner: "allowed",
        stranger: `work in space '${elsewhere}' is forbidden: user '${stranger.scope}/${stranger.id}' cannot operate machine '${machine.id}'`,
        served: "allowed",
        captured: [],
    });
});

test("end a login that the account ended", async () => {
    // sign the owner in on an enrolled computer, then end their login in the account in every way
    const outcomes: Record<string, unknown> = {};
    for (const end of LOGIN_ENDS) {
        const computer = await TestComputer.open();
        const row = await computer.signIn(OWNER_EMAIL);
        await computer.enroll(row, computer.world.owner.account);
        const before = await proved(computer, row);
        await endLogin(computer.world, row, end);

        // wait for the end to arrive
        await computer.world.simulation.sleep(ARRIVAL_MILLISECONDS);
        outcomes[end] = {
            before,
            after: await proved(computer, row),
            login: (await computer.computer.device.login())?.id,
            captured: reasonsOf(computer),
        };
    }

    // refuse the computer's own proof of every ended login
    const ended = { before: "done", after: SIGNED_OUT, login: undefined, captured: [] };
    expect(outcomes).toEqual({ client: ended, consent: ended, suspend: ended, delete: ended });
});

test("sign a deleted computer's people out", async () => {
    // enroll the owner's computer, then delete it in the account
    const computer = await TestComputer.open();
    const { owner } = computer.world;
    const row = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(row, owner.account);
    const before = await proved(computer, row);
    await owner.client(accountPackage).machine.delete({
        accountId: owner.account,
        id: computer.machine.id,
    });
    await computer.world.simulation.sleep(ARRIVAL_MILLISECONDS);

    expect({
        before,
        after: await proved(computer, row),
        login: await computer.computer.device.login(),
        captured: reasonsOf(computer),
    }).toEqual({ before: "done", after: SIGNED_OUT, login: undefined, captured: [] });
});

test("end the replicas of an ended login", async () => {
    // follow the home's installations at their own computer as the owner
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { owner, simulation } = world;
    const row = present(await home.device.login(), "the owner's login");
    const session = await home.device.session(row.id);
    const space = `@${owner.handle}`;
    await using stack = new AsyncDisposableStack();
    const replica = await home.device.open(session, { space }, { installation }, stack);
    const watched = replica.installation.findMany({}).watch(new AbortController().signal);
    const listed = await simulation.wait(watched.next());
    const followed = present(listed.done === true ? undefined : listed.value[0], "an installation");

    // label an installation from another computer, before and after the login ends
    const laptop = await TestComputer.open({ world });
    const signedIn = await laptop.signIn(OWNER_EMAIL);
    await laptop.enroll(signedIn, owner.account);
    const service = await stackOf(laptop, signedIn.id, owner.home);
    const label = async (step: string) => {
        await service.installation.update({
            scope: owner.home,
            id: followed.id,
            labels: { step },
        });
        await simulation.sleep(ARRIVAL_MILLISECONDS);
    };
    const read = () => replica.installation.findFirst({ where: { id: followed.id } });
    await label("before");
    const before = (await read())?.labels;
    await endLogin(world, row, "client");
    await simulation.sleep(ARRIVAL_MILLISECONDS);
    await label("after");
    const after = await refusal(read());
    world.telemetry.take();

    // refuse the replica's reads at the end of the login
    expect({ before, after }).toEqual({
        before: { step: "before" },
        after: [
            "UNAUTHORIZED",
            "SESSION_UNAUTHENTICATED",
            "authentication required: the login ended",
        ],
    });
});

test("end a login while the computer is off", async () => {
    // stop the owner's computer, then revoke its client or delete the computer in the account
    const outcomes: Record<string, unknown> = {};
    for (const end of ["client", "computer"] as const) {
        const computer = await TestComputer.open();
        const { owner, simulation } = computer.world;
        const row = await computer.signIn(OWNER_EMAIL);
        await computer.enroll(row, owner.account);
        const { id } = computer.machine;
        await computer.close();
        await (end === "client"
            ? endLogin(computer.world, row, end)
            : owner.client(accountPackage).machine.delete({ accountId: owner.account, id }));

        // start the computer again, which receives the revocation or the refusal of its key
        const restarted = await computer.restart();
        await simulation.sleep(ARRIVAL_MILLISECONDS);
        outcomes[end] = {
            after: await proved(restarted, row),
            login: (await restarted.computer.device.login())?.id,
        };
        restarted.takeRefusals();
    }

    const ended = { after: SIGNED_OUT, login: undefined };
    expect(outcomes).toEqual({ client: ended, computer: ended });
});

test("keep the logins of a disabled computer", async () => {
    // enroll the owner's computer, then disable it in the account past its token
    const computer = await TestComputer.open();
    const { owner, simulation } = computer.world;
    const row = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(row, owner.account);
    await owner.client(accountPackage).machine.disable({
        accountId: owner.account,
        id: computer.machine.id,
    });
    await simulation.sleep(OFFLINE_MILLISECONDS);

    // expect the login to stand while the universe refuses the computer's key
    const after = await proved(computer, row);
    const login = await computer.computer.device.login();
    computer.takeRefusals();
    expect({ after, login: login?.id }).toEqual({ after: "done", login: row.id });
});

test("end a login once the network returns", async () => {
    // cut the owner's computer off, then revoke its client in the account
    const computer = await TestComputer.open();
    const { network } = computer.world.simulation;
    const row = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(row, computer.world.owner.account);
    network.isolate(computer.node);
    await endLogin(computer.world, row, "client");
    await computer.world.simulation.sleep(OFFLINE_MILLISECONDS);
    const offline = await proved(computer, row);

    // connect it again, which resumes the follow
    network.rejoin(computer.node);
    await computer.world.simulation.sleep(ARRIVAL_MILLISECONDS);

    expect({
        offline,
        after: await proved(computer, row),
        captured: reasonsOf(computer),
    }).toEqual({ offline: "done", after: SIGNED_OUT, captured: [UNSERVED] });
});

test("sign out of a login the account ended", async () => {
    // revoke the client of a computer that is not enrolled, which does not learn of it
    const computer = await TestComputer.open();
    const { device } = computer.computer;
    const row = await computer.signIn(OWNER_EMAIL);
    await endLogin(computer.world, row, "client");
    const before = await device.login();

    // sign out with the token still cached, and with a refused one
    await device.signOut(row);
    const cached = await (await device.local()).login.findMany();
    const again = await computer.signIn(OWNER_EMAIL);
    await endLogin(computer.world, again, "client");
    await computer.world.simulation.sleep(TOKEN_LIFETIME_MILLISECONDS);
    await device.signOut(again);

    expect({
        before: before?.id,
        cached,
        refused: await (await device.local()).login.findMany(),
    }).toEqual({ before: row.id, cached: [], refused: [] });
});

test("sign in again after a login ended", async () => {
    // end the login that the owner chose, in the account
    const computer = await TestComputer.open();
    const { device } = computer.computer;
    const row = await computer.signIn(OWNER_EMAIL);
    await computer.enroll(row, computer.world.owner.account);
    await device.set(currentLogin, row.id);
    await endLogin(computer.world, row, "client");
    await computer.world.simulation.sleep(ARRIVAL_MILLISECONDS);
    const ended = [await device.login(), await proved(computer, row)];

    // sign them in again on a new client
    const again = await computer.signIn(OWNER_EMAIL);
    await computer.world.simulation.sleep(2 * TOKEN_LIFETIME_MILLISECONDS);

    expect({
        ended,
        isSame: again.id === row.id,
        after: await proved(computer, again),
        login: (await device.login())?.id,
        captured: reasonsOf(computer),
    }).toEqual({
        ended: [undefined, SIGNED_OUT],
        isSame: true,
        after: "done",
        login: row.id,
        captured: [UNSERVED],
    });
});
