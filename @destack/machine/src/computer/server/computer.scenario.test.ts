import { TEST_UNIVERSE, UNIVERSE_NODE } from "@destack/universe/test";
import { LASTING_FAILURE_MILLISECONDS } from "@destack/environment";
import { log, LogData } from "@destack/observability/object";
import { ObjectReference, Scope, RequestId, Subject } from "@destack/sync";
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
import { CallError, tag } from "@destack/object";
import observabilityPackage from "@destack/observability/package";
import { ObjectCollection } from "@destack/object/client";
import { expect, refusal, test } from "@destack/test";
import { checkout } from "../checkout/index.ts";
import { Authenticator } from "../device/authentication/index.ts";
import { SESSIONS } from "@destack/account/native";
import installationPackage from "@destack/installation/package";
import machinePackage from "../../package.ts";
import { ComputerServer } from "./computer.ts";
import { TOKEN_LIFETIME_MILLISECONDS } from "@destack/access/token";
import { OWNER_EMAIL, TestComputer, TestDistribution } from "../test/index.ts";
import boardPackage from "../../../tests/fixture/board/src/package.ts";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { Install, Release, Profile } from "@destack/update";
import { distribution } from "@destack/update/object";
import updatePackage from "@destack/update/package";
import { SignedRepository } from "@destack/update/publish";
import { createRootKey, TestUpdate } from "@destack/update/test";
import { Installation, installation, installationRevision } from "@destack/installation/object";
import accountPackage from "@destack/account/package";
import { HOME, TestWorld } from "../../test/world.ts";
import * as scenarios from "../../scenario/home.ts";

/** The fixture stack package, used as a registered checkout. */
const startFixture = fileURLToPath(new URL("../../../tests/fixture/start/", import.meta.url));

/** Poll a machine following its status every few milliseconds, for as long as a replica takes. */
const PAUSE_POLL = { interval: 20 };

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

    // sign the owner in, then forget every stored session
    const signedIn = await computer.signIn(OWNER_EMAIL);
    computer.keychain(SESSIONS).secrets.clear();
    const registration = schema.identifier("client").parse(signedIn.client.id);
    const proof = await device.credential.prove(await device.signedIn(signedIn.id));

    // take the client's proof from this machine as the person
    const authentication = await authenticator.authenticate(
        new Request("http://127.0.0.1/status", { headers: { authorization: `Bearer ${proof}` } }),
        machinePackage.id,
    );
    const { verifiedAt } = present(authentication, "the person's authentication").credential;
    const owner = principal.user.reference(Scope.universe.id, computer.world.owner.id);

    // accept the owner's direct call alone, and the person's client by its proof, reading no session
    const refused = [
        "UNAUTHORIZED",
        "ORIGIN_UNAUTHENTICATED",
        "authentication required: the credential is not accepted from this origin",
    ];
    expect({ owner: [local, remote, browser], client: authentication }).toEqual({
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
    const { events } = (await machine.space(home)).volume;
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

    // enroll as the owner, then sign a second person in and provision theirs, twice
    await opened.enroll(await opened.signIn(OWNER_EMAIL), owner.account);
    const second = await opened.signIn("second@example.com");
    await client.computer.provision({ ...target, login: second.id });
    await client.computer.provision({ ...target, login: second.id });

    // read each person's spaces of this machine, and where the universe placed them
    const { database } = universe.storage;
    const spaces = await database
        .select({
            account: accountObject.space.table.scope,
            role: accountObject.space.table.role,
            machine: accountObject.placement.table.machineId,
        })
        .from(accountObject.space.table)
        .innerJoin(
            accountObject.placement.table,
            eq(accountObject.placement.table.spaceId, accountObject.space.table.id),
        )
        .where(ne(accountObject.space.table.role, "regular"));

    // keep one local and one sandbox space per person, each in their account on this machine
    expect({
        spaces: spaces
            .map((each) => [each.account === owner.account, each.role, each.machine])
            .toSorted((left, right) => String(left).localeCompare(String(right))),
        captured: opened.captured(),
    }).toEqual({
        spaces: [
            [false, "local", machine.id],
            [false, "sandbox", machine.id],
            [true, "local", machine.id],
            [true, "sandbox", machine.id],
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

    // drain the machine until it refuses the space's calls, and its starts once the space closed
    await change("drain");
    await expect.poll(list, PAUSE_POLL).toEqual(paused);
    await expect.poll(() => refusal(machine.space(created)), PAUSE_POLL).toEqual(paused);

    // enable it until it serves the space again
    await change("enable");
    await expect.poll(list, PAUSE_POLL).toBe("done");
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

/** The node of the repository origin that finds nothing. */
const REFUSING_NODE = "refusing";

/** The loopback host of the refusing origin, which updates call without HTTPS. */
const REFUSING_HOST = "127.0.0.1";

/** How long a restarted computer may take to move an installation to its release. */
const MOVE_MILLISECONDS = 30_000;

/** The node of the tests' homes, over the host's files. */
const FILES_NODE = "files";

test("stage a distribution release", async () => {
    // follow a repository publishing 2026.9.1 while 2026.9.0 runs
    const compiled = await TestUpdate.compile();
    const keys = await Promise.all(
        Array.from({ length: 3 }, () => createRootKey(testHost().crypto)),
    );
    const world = await TestWorld.open();
    await using repository = await TestUpdate.open(compiled, keys, "2026.9.1", world.simulation);
    const { files } = world.simulation.environment(FILES_NODE);
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    const activations: string[] = [];
    const installed = new Install({
        home,
        repository: repository.options.repository,
        root: SignedRepository.encode(repository.root).toString(),
        running: new Release("2026.9.0", repository.target),
        executable: join(home, "bin", "destack"),
        applications: join(home, "Applications"),
        profile: new Profile("release"),
        environment: repository.environment,
    });
    try {
        // let the controller record the distribution and stage the release
        const opened = await TestComputer.open({
            world,
            distribution: {
                distribution: installed,
                activate: () => activations.push("activate"),
            },
        });
        const { device } = opened;
        const { objects } = opened.computer;
        const isStaged = async () =>
            opened.captured().length > 0 ||
            (await objects.database.select().from(distribution.table)).some(
                (recorded) => recorded.status === "staged",
            );
        await opened.waitUntil(objects.database, isStaged);
        const client = opened.connect(updatePackage);
        const [row] = await client.distribution.findMany({ scope: device.id });

        // activate it as the owner
        const activated = await client.distribution.activate({
            deviceId: device.id,
            id: row?.id ?? "",
        });

        // expect the staged release recorded and its activation handed over once
        expect({
            reports: opened.captured(),
            staged: [row?.installed, row?.staged, row?.status],
            activated: [activated.staged, activated.status],
            activations,
        }).toEqual({
            reports: [],
            staged: ["2026.9.0", "2026.9.1", "staged"],
            activated: ["2026.9.1", "activating"],
            activations: ["activate"],
        });
    } finally {
        await files.remove(home, { recursive: true, force: true });
        await files.remove(compiled, { recursive: true, force: true });
    }
});

test("report a refused repository", async () => {
    // follow a repository whose origin finds nothing, in the computer's world
    const world = await TestWorld.open();
    const { files } = world.simulation.environment(FILES_NODE);
    const home = await files.makeTemporaryDirectory("destack-distribution-");
    const keys = await Promise.all(
        Array.from({ length: 3 }, () => createRootKey(testHost().crypto)),
    );
    await using fixture = await TestUpdate.create(home, keys, world.simulation);
    const refusing = fixture.simulation.network.server(REFUSING_NODE).http({
        hostname: REFUSING_HOST,
        fetch: () => new Response(null, { status: 404 }),
    });
    try {
        const installed = new Install({
            home,
            repository: new URL("stable/", refusing.url),
            root: fixture.options.root,
            running: new Release("2026.9.0", "x86_64-unknown-linux-gnu"),
            executable: join(home, "bin", "destack"),
            applications: join(home, "Applications"),
            profile: new Profile("release"),
            environment: fixture.environment,
        });

        // let the controller try to stage and read the failure it reports first
        const computer = await TestComputer.open({
            world,
            distribution: { distribution: installed, activate: () => {} },
        });
        const { device } = computer;
        const first = await computer.refused();
        const [recorded] = await device.database.select().from(distribution.table);
        const key = JSON.stringify({ id: recorded?.id });

        // expect the refused download captured once, with the controller and its distribution's key
        expect({
            captured: [
                first.attributes["tag.controller"],
                first.attributes["destack.key"],
                first.attributes["exception.message"],
            ],
            taken: world.telemetry.take().map((captured) => captured.message),
        }).toEqual({
            captured: [
                "destack.distribution.stage",
                key,
                "metadata not found: metadata request failed: HTTP 404",
            ],
            taken: ["metadata not found: metadata request failed: HTTP 404"],
        });
    } finally {
        await refusing.stop(true);
    }
});

test("follow the distribution on restart", async () => {
    // find an installation of the home that follows the distribution
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const read = async (computer: TestComputer) =>
        (await computer.machine.space(spaceId)).database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { scope: spaceId, deletedAt: { isNull: true } } });
    const following = present(
        (await read(home)).find(
            (row) =>
                row.source.kind === "distribution" && row.name === accountObject.HOME_INSTALLATION,
        ),
        "an installation following the distribution",
    );

    // restart the computer on a distribution with a newer release of its package, without the current image
    const bundle = await home.world.distribution.with(following.packageId, "2099.1.0");
    const restarted = await home.restart({ bundle });
    await restarted.ready(spaceId);

    // wait until it serves the newer release
    const { database } = await restarted.machine.space(spaceId);
    const release = async () => {
        const row = present(
            await database
                .snapshot()
                .read(installation.table)
                .findFirst({ where: { id: following.id } }),
            "the installation after the restart",
        );
        const served =
            row.current === null
                ? undefined
                : await database
                      .snapshot()
                      .read(installationRevision.table)
                      .findFirst({ where: { id: row.current.id } });

        return served?.release;
    };
    await restarted.world.simulation.wait(
        database.log.waitUntil(
            async () => (await release()) === "2099.1.0",
            restarted.clock.timeout(MOVE_MILLISECONDS),
        ),
    );
    expect(await release()).toBe("2099.1.0");
});

test("serve a pinned release after a platform update drops its image, pulling it from the forge", async () => {
    // publish the board from a forge whose computer ships it, as a platform publish does
    const world = await TestWorld.open(scenarios.home);
    const image = TestDistribution.imageOf("board");
    const shipping = await world.distribution.shipping(image);
    const home = await (await world.computer(HOME)).restart({ bundle: shipping });
    await home.ready(world.owner.home);
    await home.publish(image);

    // install it on a computer shipping it too, pinned to its release
    const build = await TestDistribution.fixture("board");
    const served = await TestComputer.serve(world, world.publisher, "board", { bundle: shipping });
    const { computer, login, space } = served;
    await computer.install(login.id, space, build, "board");
    await computer.update(login.id, space, "board", build);

    // update both onto the world's distribution, which lacks the board's image
    await home.restart({ bundle: world.distribution });
    const updated = await computer.restart({ bundle: world.distribution });
    await updated.ready(space);

    // serve the board from the image the updated computer pulled from the forge for its targets
    const { builds, targets } = updated.machine;
    const { instance } = await updated.machine.space(space);
    expect({
        isLayered: builds.layer.image(image) !== undefined,
        isLoadable: await builds.isLoadable({ kind: "image", digest: image }, targets),
        isServed: instance.packages.some((each) => each.id === boardPackage.id),
    }).toEqual({ isLayered: false, isLoadable: true, isServed: true });
});

test("open a published package's latest release for a person's account", async () => {
    // publish the board from a computer shipping it, unknown to the universe's distribution
    const world = await TestWorld.open(scenarios.home);
    const image = TestDistribution.imageOf("board");
    const shipping = await world.distribution.shipping(image);
    const home = await (await world.computer(HOME)).restart({ bundle: shipping });
    await home.ready(world.owner.home);
    await home.publish(image);

    // open it for the account, whose scope installs no package
    const { store } = world.universe.universe;
    const open = present(store.release, "the universe's releases");
    const view = store.database.snapshot();
    const opened = await world.simulation.wait(open(view, world.owner.account, boardPackage.id));
    const { manifest } = await TestDistribution.fixture("board");
    expect(opened?.manifest.package).toEqual(manifest.package);
});

test("refuse mutations past a stale access replica lag", async () => {
    // open the owner's home store
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { owner } = home.world;
    await home.ready(owner.home);
    const store = await (await home.machine.space(owner.home)).store();
    const { lag } = store.authorizer.schema;
    const { simulation } = world;
    const create = (name: string) =>
        store.mutate(AccessContext.of(Caller.of(owner.subject), store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [tag.call("create", { scope: owner.home, name })],
        });
    const waiting = () =>
        simulation.until(() =>
            simulation.telemetry
                .running()
                .some(({ span }) => span.name === "destack.access.replica.wait"),
        );

    // isolate the universe until the replicas go stale, then rejoin it during a waiting mutate
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.jump(simulation.clock.now() + lag);
    const waited = create("Waited");
    await waiting();
    simulation.network.rejoin(UNIVERSE_NODE);
    const [created] = await simulation.wait(waited);

    // isolate it again, and refuse a mutate after a lag
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.run(simulation.clock.now() + lag);
    const refused = refusal(create("Refused"));
    await waiting();
    await simulation.run(simulation.clock.now() + lag);
    const rejected = await simulation.wait(refused);

    // keep it isolated until the outage lasts
    await simulation.run(simulation.clock.now() + LASTING_FAILURE_MILLISECONDS);
    const captured = world.telemetry.take().map((each) => each.message);

    // expect the waited create to succeed, the second to fail past the lag, and the outage to be reported
    expect({
        created: schema.looseObject({ name: schema.string() }).parse(created).name,
        refused: rejected,
        captured,
    }).toEqual({
        created: "Waited",
        refused: [
            "SERVICE_UNAVAILABLE",
            "REPLICA_UNAVAILABLE",
            `access replica 'chain/${owner.home}' of '${owner.account}' is unavailable: its last page is older than ${lag} ms`,
        ],
        captured: [
            "connection is unavailable: the credential for 'wss://universe.test/package-01a0c80b-614c-76c1-90c6-f83bdcd72b32/store/connect' did not arrive: fetch failed: home cannot reach universe",
        ],
    });
});

test("stop a restart's apply pass waiting for a stale access replica", async () => {
    // find a home installation that follows the distribution
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const spaceId = home.world.owner.home;
    await home.ready(spaceId);
    const space = await home.machine.space(spaceId);
    const rows = await space.database
        .snapshot()
        .read(installation.table)
        .findMany({ where: { scope: spaceId, deletedAt: { isNull: true } } });
    const following = present(
        rows.find(
            (row) =>
                row.source.kind === "distribution" && row.name === accountObject.HOME_INSTALLATION,
        ),
        "an installation following the distribution",
    );
    const { lag } = (await space.store()).authorizer.schema;

    // restart on a newer release with the universe isolated and the replicas stale, then wake the space
    const bundle = await world.distribution.with(following.packageId, "2099.1.0");
    const { simulation } = world;
    simulation.network.isolate(UNIVERSE_NODE);
    await simulation.jump(simulation.clock.now() + lag);
    const restarted = await home.restart({ bundle });
    await simulation.wait(
        restarted.machine.health.waitUp(restarted.clock.timeout(MOVE_MILLISECONDS)),
    );
    await restarted.machine.space(spaceId);

    // close the computer while the follow waits for the replicas
    await simulation.until(() =>
        simulation.telemetry
            .running()
            .some(({ span }) => span.name === "destack.access.replica.wait"),
    );
    const before = simulation.clock.now();
    await simulation.wait(restarted.close());
    expect(simulation.clock.now() - before).toBeLessThan(lag);
});
