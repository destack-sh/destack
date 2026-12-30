import { BearerProtocol, WebSocketUpgrade } from "@destack/environment";
import { LogPosition } from "@destack/db";
import { RequestId, Scope, type Watermark } from "@destack/sync";
import { Failure } from "@destack/error";
import { principal } from "@destack/access";
import { CallError, defineObject, definePackage, field, shareable } from "@destack/object";
import { ObjectConnection } from "@destack/object/client";
import { TestObjectStore, testIdentity } from "@destack/object/test";
import { argument, plural, t } from "@destack/locale";
import { S3Origin } from "@destack/account/address";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { INITIAL_PLACEMENT_EPOCH, space } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { present, schema } from "@destack/schema";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import relayPackage from "../package.ts";
import { Relay, Tunnel } from "./index.ts";
import {
    type Renewal,
    SESSION_FORMAT,
    TUNNEL_TOKEN_LIFETIME_MILLISECONDS,
    TunnelError,
    TunnelProtocol,
} from "@destack/tunnel";
import { TestTunnelMachine } from "../test/index.ts";

/** The origin of a second machine. */
const NEWCOMER_ORIGIN = "https://newcomer.example.test";

/** Describe the refusal of a name that resolves to nothing. */
function unresolved(name: string) {
    return ["NOT_FOUND", "NAME_NOT_FOUND", `name '${name}' not found`];
}

/** Describe the refusal of a machine no tunnel or endpoint reaches, by its address. */
async function disconnected(computer: TestTunnelMachine) {
    return [
        "SERVICE_UNAVAILABLE",
        "MACHINE_UNAVAILABLE",
        `'${computer.origin()}' is unavailable: disconnected`,
    ];
}

/** Read a refusal's code, reason and message. */
async function refused(response: Response) {
    const { code, reason, message } = await Failure.read(response);

    return [code, reason, message];
}

/** Describe a tunnel event of the computer, with its reason for a close. */
function event(computer: TestTunnelMachine, name: string, reason?: string) {
    const machine = { "destack.machine.id": computer.machine.id };

    return [name, reason === undefined ? machine : { ...machine, "destack.tunnel.reason": reason }];
}

test("forward through tunnels", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    // call the machine's app by the space's name
    expect([
        await computer.request(relay, computer.notes, "/notes/1", {
            method: "POST",
            body: "pinned",
        }),
        computer.received,
        computer.tunnels(),
    ]).toEqual([
        "hello POST /notes/1 pinned",
        [`POST ${computer.notes}/notes/1`],
        [event(computer, "destack.tunnel.opened")],
    ]);

    // call the space's buckets by its S3 origin
    const s3 = S3Origin.format(computer.spaceId, TEST_UNIVERSE.domains.space);
    expect(await computer.request(relay, s3, "/bucket-1/notes.txt")).toBe(
        "hello GET /bucket-1/notes.txt",
    );
});

test("end on relay stop", async () => {
    // answer with a stream the machine leaves open until its request aborts
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    const aborted = Promise.withResolvers<unknown>();
    await computer.tunnel(relay, {
        fetch: async (request) => {
            request.signal.addEventListener("abort", () => aborted.resolve(request.signal.reason));

            return new Response(new ReadableStream({ start: () => {} }));
        },
    });

    // stop the relay once the answer's head arrives, its listeners first and then its instances
    const response = await computer.simulation.network
        .of("caller")
        .fetch(new Request(`${relay.origin}/notes`, { headers: { host: computer.notes } }));
    await relay[Symbol.asyncDispose]();
    expect([response.status, await aborted.promise]).toEqual([
        200,
        TunnelError.of("SESSION_UNAVAILABLE", "session is unavailable: closed"),
    ]);
});

test("forward exact headers", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    // call the space's app with the client's own credential and a header of its own
    const answered = await computer.request(relay, computer.notes, "/headers", {
        headers: { authorization: "Bearer client", "x-note": "1" },
    });
    expect([answered, computer.heads]).toEqual([
        "hello GET /headers",
        [
            [
                ["authorization", "Bearer client"],
                ["host", computer.notes],
                ["x-note", "1"],
            ],
        ],
    ]);
});

test("route machine names", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    // call the machine itself, and nothing by a name no standing machine of the account has
    expect([
        await computer.request(relay, await computer.computer(), "/status"),
        await computer.request(relay, "missing--example.destack.computer", "/status"),
    ]).toEqual(["hello GET /status", unresolved("missing--example.destack.computer")]);
});

test("keep origins through renames", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay, { heartbeat: 60_000 });
    const before = await computer.computer();

    // rename the machine as itself, and wait until the relay's replica has the name
    await computer.accounts().machine.rename({
        accountId: computer.accountId,
        id: computer.machine.id,
        name: "renamed",
    });
    await computer.waitCaughtUp(relay);

    // tell the machine its origin once, which still answers next to the new name
    const renamed = "renamed--example.destack.computer";
    expect([
        computer.names,
        await computer.request(relay, computer.origin(), "/status"),
        await computer.request(relay, renamed, "/status"),
        await computer.request(relay, before, "/status"),
    ]).toEqual([[computer.origin()], "hello GET /status", "hello GET /status", unresolved(before)]);
});

test("refuse unroutable names", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // refuse other handles, spaces, shapes and domains, and the machine before it connects
    const names = [
        "notes--work--rival.destack.space",
        "notes--missing--example.destack.space",
        "missing--example.destack.space",
        "notes.work.example.example.com",
    ];
    const answers = await Promise.all(names.map((name) => computer.request(relay, name, "/")));
    expect([...answers, await computer.request(relay, computer.notes, "/")]).toEqual([
        ...names.map(unresolved),
        ["BAD_GATEWAY", "ENDPOINT_UNREACHABLE", "could not reach 'https://computer.test/'"],
    ]);
});

test("refuse unplaced spaces", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // withdraw the space's placement as its machine
    await computer.accounts().placement.withdraw({
        accountId: computer.accountId,
        id: computer.spaceId,
        epoch: INITIAL_PLACEMENT_EPOCH,
    });
    await computer.waitCaughtUp(relay);

    // refuse the space until a machine runs it
    expect(await computer.request(relay, computer.notes, "/")).toEqual([
        "SERVICE_UNAVAILABLE",
        "SPACE_UNAVAILABLE",
        `space '${computer.notes}' is unavailable: no machine runs it yet`,
    ]);
});

test("refuse invalid forwards", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    computer.managed("eu", "cloud");
    await computer.place("site");
    await computer.waitCaughtUp(relay);

    // forward to the relay's own host with a Forwarded header lacking the host, then naming a space on a managed machine
    const host = new URL(relay.origin).host;
    const site = "notes--site--example.destack.space";
    expect([
        await computer.request(relay, host, "/", { headers: { forwarded: "for=192.0.2.1" } }),
        await computer.request(relay, host, "/", {
            headers: { forwarded: `host="${site}";proto=http` },
        }),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "HOST_REQUIRED",
            "a forwarded host and protocol is required: missing host or protocol",
        ],
        ["MISDIRECTED_REQUEST", "TUNNEL_MOVED", `tunnel of '${site}' moved to another relay`],
    ]);
});

test("refuse invalid tunnel calls", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // open and forward without their headers at the machine's partition, then call verbs neither answers
    const machine = computer.machine.id;
    const partition = Tunnel.partition(machine);
    const post = { method: "POST" };
    expect([
        await refused(await relay.itself(`/${machine}/open`, post, partition)),
        await refused(await relay.itself(`/${machine}/forward`, post, partition)),
        await refused(await relay.itself(`/${machine}/bogus`, post, partition)),
        await refused(await relay.itself(`/${machine}/bogus`, post)),
    ]).toEqual([
        ["BAD_REQUEST", "HANDSHAKE_REQUIRED", "tunnel handshake is required"],
        ["BAD_REQUEST", "CLIENT_HEAD_REQUIRED", "client head of the handed request is required"],
        ["NOT_FOUND", "TUNNEL_CALL_NOT_FOUND", "tunnel call 'bogus' not found"],
        ["NOT_FOUND", "TUNNEL_CALL_NOT_FOUND", "relay root call 'bogus' not found"],
    ]);
});

test("refuse invalid handshakes", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    const host = await computer.host("eu");
    const options = {
        origin: relay.origin,
        universe: host.universe,
        itself: { url: relay.origin, fetch: async () => new Response(null) },
        view: computer.universe.storage.database.snapshot(),
        fetch: async () => new Response(null),
        refuse: (_request: Request, error: unknown) =>
            CallError.response(error, computer.environment.telemetry),
        synced: async () => {},
        isSynced: async () => true,
        environment: computer.environment,
        region: "eu",
    };
    const handshakes = new Relay(options);
    const offer = (token: string) =>
        WebSocketUpgrade.to(relay.url, TunnelProtocol.offer(token)).request;
    const shake = (token: string) => refusal(handshakes.handshake(offer(token)));

    // offer the owner's token, then the machine's after its keys' revoke, then after its deletion
    const person = await computer.owner.exchange(relayPackage.id);
    const machine = await computer.machine.token(relayPackage.id);
    const accounts = computer.owner.client(accountPackage);
    const items = await accounts.key.findMany({
        scope: computer.accountId,
        where: { parent: { id: computer.machine.id } },
    });
    for (const key of items) {
        await accounts.key.revoke({
            scope: computer.accountId,
            id: key.id,
        });
    }
    const keyless = await shake(machine);

    // handshake with a new machine's token
    const { database } = computer.universe.storage;
    const before = await database.log.position();
    const newcomer = await computer.universe.enroll(
        computer.owner,
        computer.accountId,
        NEWCOMER_ORIGIN,
    );
    const waited: Watermark[] = [];
    const waiting = new Relay({
        ...options,
        isSynced: async () => true,
        synced: async (watermarks) => {
            waited.push(...watermarks);
        },
    });
    await waiting.handshake(offer(await newcomer.token(relayPackage.id)));
    const reached = waited.map((watermark) => ({
        scope: watermark.scope,
        isAfter: LogPosition.isAfter(watermark, before),
    }));

    // log a refused handshake
    computer.telemetry.records();
    const answered = await handshakes.fetch(offer(machine));
    const logged = computer.telemetry
        .records()
        .filter((record) => record.event === "destack.tunnel.refused");
    await accounts.machine.delete({
        accountId: computer.accountId,
        id: computer.machine.id,
    });

    expect([answered.status, logged]).toEqual([
        401,
        [
            {
                scope: "@destack/relay",
                event: "destack.tunnel.refused",
                severity: "WARN",
                attributes: {
                    "error.type": "UNAUTHORIZED",
                    "destack.error.reason": "MACHINE_UNAUTHENTICATED",
                    "error.message": `machine ${computer.machine.id} has no key`,
                },
            },
        ],
    ]);
    expect(reached).toEqual([{ scope: Scope.universe.id, isAfter: true }]);
    expect([await shake(person.accessToken), keyless, await shake(machine)]).toEqual([
        ["FORBIDDEN", "MACHINE_DENIED", "tunnel is forbidden: only machines can open tunnels"],
        ["UNAUTHORIZED", "MACHINE_UNAUTHENTICATED", `machine ${computer.machine.id} has no key`],
        [
            "UNAUTHORIZED",
            "MACHINE_UNAUTHENTICATED",
            `machine ${computer.machine.id} is not in the directory`,
        ],
    ]);
});

test("publish tunnels", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    const renewals: Renewal[] = [];
    await computer.tunnel(relay, { renewed: (renewal) => void renewals.push(renewal) });

    // keep the endpoint the relay published, at the origin and lapse it told the machine
    const published = await computer.endpoint();
    const [renewal] = renewals;
    expect([renewals.length, published?.url, published?.relay, published?.lapsesAt]).toEqual([
        1,
        `https://${computer.origin()}`,
        new URL(relay.url).origin,
        renewal?.lapsesAt,
    ]);
});

test("refuse other regions", async () => {
    // offer the eu machine's token to the us relay
    await using computer = await TestTunnelMachine.open();
    const us = await computer.relay({ region: "us" });
    const host = await computer.host("us");
    const handshakes = new Relay({
        origin: us.origin,
        universe: host.universe,
        itself: { url: us.origin, fetch: async () => new Response(null) },
        view: (await us.memory()).snapshot(),
        fetch: async () => new Response(null),
        refuse: (_request: Request, error: unknown) =>
            CallError.response(error, computer.environment.telemetry),
        synced: async () => {},
        isSynced: async () => true,
        environment: computer.environment,
        region: "us",
    });
    const token = await computer.machine.token(relayPackage.id);
    const offer = WebSocketUpgrade.to(us.url, TunnelProtocol.offer(token)).request;

    expect(await refusal(handshakes.handshake(offer))).toEqual([
        "FORBIDDEN",
        "REGION_DENIED",
        `machine '${computer.machine.id}' is forbidden: tunnels through the relay of its account's region`,
    ]);
});

test("skip deleted machines", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    // enroll and delete another machine of the account, which tunnels nowhere
    const other = await computer.universe.enroll(
        computer.owner,
        computer.accountId,
        "https://other.test/",
    );
    await computer.owner.client(accountPackage).machine.delete({
        accountId: computer.accountId,
        id: other.id,
    });
    await computer.waitCaughtUp(relay);

    // run the root and the computer's partition alone
    expect(relay.partitions).toEqual([undefined, Tunnel.partition(computer.machine.id)]);
});

test("require machine tokens", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // open sockets offering a forged token, the tunnel format alone, and a token without it or with a later one
    const stated = async (protocols: readonly string[]) => {
        const socket = computer.simulation.network
            .of("computer")
            .websocket(relay.url.replace(/^http/u, "ws"), protocols);
        const frame = new Promise<unknown>((resolve) => {
            socket.addEventListener(
                "message",
                (message) => resolve(JSON.parse(String(message.data))),
                {
                    once: true,
                },
            );
        });
        const closed = new Promise<CloseEvent>((resolve) => {
            socket.addEventListener("close", resolve, { once: true });
        });
        const [failure, { code }] = await computer.simulation.wait(Promise.all([frame, closed]));

        const { reason, message } = Failure.of(CallError.fromJson(failure));

        return [reason, message, code];
    };
    const token = await computer.machine.token(relayPackage.id);
    const bearer = BearerProtocol.write(token);

    // expect each refused with its reason before a policy close
    expect([
        await stated(TunnelProtocol.offer("forged")),
        await stated([SESSION_FORMAT.protocol]),
        await stated([bearer]),
        await stated([`destack.tunnel.session.${SESSION_FORMAT.current + 1}`, bearer]),
    ]).toEqual([
        ["TOKEN_UNAUTHENTICATED", "invalid access token", 1008],
        ["SUBPROTOCOL_UNAUTHENTICATED", "authentication required: missing token", 1008],
        [
            "TUNNEL_UNAVAILABLE",
            "tunnel is unavailable: format 'destack.tunnel.session' is required: this reads 'destack.tunnel.session.1' to 'destack.tunnel.session.1'",
            1008,
        ],
        [
            "TUNNEL_UNAVAILABLE",
            "tunnel is unavailable: format 'destack.tunnel.session.2' is not supported: this reads 'destack.tunnel.session.1' to 'destack.tunnel.session.1'",
            1008,
        ],
    ]);
});

test("offer tokens as subprotocols", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // open a WebSocket as the machine, and read the protocol the relay chose
    const offered = TunnelProtocol.offer(await computer.machine.token(relayPackage.id));
    const socket = computer.simulation.network
        .of("computer")
        .websocket(relay.url.replace("http:", "ws:"), offered);
    const protocol = await new Promise<string>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(socket.protocol));
        socket.addEventListener("close", () => reject(new Error("the relay refused the tunnel")));
    });
    socket.close();
    expect(protocol).toBe(SESSION_FORMAT.protocol);
});

test("restore routes on reconnect", async () => {
    await using computer = await TestTunnelMachine.open();
    const first = await computer.relay();
    await computer.tunnel(first);

    // restart the region's relay at the same origin on the same machine, and wait for the machine to dial it again
    await computer.stop(first);
    const second = await computer.relay();
    await computer.until(
        async () =>
            (await computer.request(second, computer.notes, "/again")) === "hello GET /again",
    );
    expect(computer.tunnels()).toEqual([
        event(computer, "destack.tunnel.opened"),
        event(computer, "destack.tunnel.closed", "closed"),
        event(computer, "destack.tunnel.opened"),
    ]);
});

test("route branches", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);

    const branch = "notes--feature-x---work--example.destack.space";
    expect([await computer.request(relay, branch, "/"), computer.received]).toEqual([
        "hello GET /",
        [`GET ${branch}/`],
    ]);
});

test("forward to managed machines", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    computer.managed("eu", "cloud");
    const site = await computer.place("site");
    await computer.waitCaughtUp(relay);

    const name = "notes--site--example.destack.space";
    const s3 = S3Origin.format(site, TEST_UNIVERSE.domains.space);

    // expect each at its own host, leaving a redirect to the client
    expect([
        await computer.request(relay, name, "/"),
        await computer.request(relay, s3, "/bucket-1"),
    ]).toEqual([`cloud host=${name};proto=http manual`, `cloud host=${s3};proto=http manual`]);
});

test("forward encoded bodies as the machine encoded them", async () => {
    // place a space on the eu managed machine, which answers gzip below /gzip
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    computer.managed("eu", "cloud");
    await computer.place("site");
    await computer.waitCaughtUp(relay);

    // expect the caller to decode the body once, the relay passing it on encoded
    const name = "notes--site--example.destack.space";
    expect(await computer.request(relay, name, "/gzip")).toBe(
        `cloud host=${name};proto=http manual`,
    );
});

test("route across regions", async () => {
    // place a space of a us account on the us managed machine, and route its name from the eu relay
    await using computer = await TestTunnelMachine.open("us");
    const relay = await computer.relay();
    computer.managed("us", "us");
    await computer.place("site");
    await computer.waitCaughtUp(relay);

    const name = "notes--site--example.destack.space";
    expect(await computer.request(relay, name, "/")).toBe(`us host=${name};proto=http manual`);
});

test("leave a socket across regions open past its request", async () => {
    // place a space on the us managed machine, reached from the eu relay
    await using computer = await TestTunnelMachine.open("us");
    const relay = await computer.relay();
    computer.managed("us", "us");
    await computer.place("site");
    await computer.waitCaughtUp(relay);

    // ask for a page and for a socket, then end both requests
    const url = "https://notes--site--example.destack.space/";
    const requests = new AbortController();
    const { signal } = requests;
    await relay.fetch(new Request(url, { signal }));
    await relay.fetch(new Request(WebSocketUpgrade.to(url, []).request, { signal }));
    requests.abort();

    // expect the page's request alone to end at the machine
    expect(computer.signals.map(({ aborted }) => aborted)).toEqual([true, false]);
});

test("route eu to us personal machines", async () => {
    // tunnel a us account's machine to the us relay, and start the eu relay
    await using computer = await TestTunnelMachine.open("us");
    const us = await computer.relay({ region: "us" });
    await computer.tunnel(us);
    const eu = await computer.relay();

    // forward the space's name from the eu relay through the us relay to the machine
    expect([await computer.request(eu, computer.notes, "/eu?x=1"), computer.received]).toEqual([
        "hello GET /eu",
        [`GET ${computer.notes}/eu`],
    ]);
});

test("route through the us relay", async () => {
    // tunnel a us account's machine to the us relay, offering its first token alone, and start the eu relay
    await using computer = await TestTunnelMachine.open("us");
    const us = await computer.relay({ region: "us" });
    const first = await computer.machine.token(relayPackage.id, TUNNEL_TOKEN_LIFETIME_MILLISECONDS);
    await computer.tunnel(us, { token: async () => first, heartbeat: 60_000 });
    const eu = await computer.relay();
    const name = await computer.computer();
    const forwarded = await computer.request(eu, name, "/status");

    // refuse the name at the eu relay once the published tunnel lapsed, and end the socket at the us relay
    await computer.simulation.sleep(
        computer.clock.now() + TUNNEL_TOKEN_LIFETIME_MILLISECONDS - computer.simulation.clock.now(),
    );
    const lapsed = await computer.request(eu, name, "/status");
    await computer.until(() => computer.tunnels().length === 2);
    const tunnels = computer.tunnels();
    const captured = computer.telemetry.take().map((each) => each.message);

    // report the peer's stream lost for the lapse
    expect([forwarded, lapsed, computer.received, tunnels, captured]).toEqual([
        "hello GET /status",
        await disconnected(computer),
        [`GET ${name}/status`],
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "lapsed"),
        ],
        [
            "connection is unavailable: the socket to 'wss://eu.machine.test/spaces/space-01a0f4c2-c400-7352-8582-e35a9262e913/package-01a0d462-1b26-7401-be27-6258e0a32141/store/connect' closed with '1006'",
        ],
    ]);
});

test("follow a space's rename", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const before = await computer.request(relay, computer.notes, "/");

    // place the space under a new name, releasing the old one
    await computer.owner.client(accountPackage).space.rename({
        accountId: computer.accountId,
        id: computer.spaceId,
        name: "renamed",
    });
    await computer.waitCaughtUp(relay);

    // route the former name and the new one to the space's machine
    const renamed = "notes--renamed--example.destack.space";
    expect([
        before,
        await computer.request(relay, computer.notes, "/"),
        await computer.request(relay, renamed, "/"),
    ]).toEqual(["hello GET /", "hello GET /", "hello GET /"]);
});

test("resolve renamed handles", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const before = await computer.request(relay, computer.notes, "/");

    // rename the account's handle as its owner
    const accounts = computer.owner.client(accountPackage);
    const target = { scope: computer.owner.id, id: computer.accountId };
    const current = await accounts.account.get(target);
    await accounts.account.update({
        ...target,
        revision: current.revision,
        handle: "example-renamed",
    });
    await computer.waitCaughtUp(relay);

    // route the former handle and the new one to the space's machine
    const renamed = "notes--work--example-renamed.destack.space";
    expect([
        before,
        await computer.request(relay, computer.notes, "/"),
        await computer.request(relay, renamed, "/"),
    ]).toEqual(["hello GET /", "hello GET /", "hello GET /"]);
});

test("end deleted machines' tunnels", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const name = await computer.computer();
    const before = await computer.request(relay, name, "/");

    // delete the machine as its owner, and wait for its tunnel to end
    await computer.owner.client(accountPackage).machine.delete({
        accountId: computer.accountId,
        id: computer.machine.id,
    });
    await computer.until(() => computer.tunnels().length === 2);
    await computer.waitCaughtUp(relay);

    // refuse its name and its space's name, recording why its tunnel ended
    expect([
        before,
        await computer.request(relay, name, "/"),
        await computer.request(relay, computer.notes, "/"),
        computer.tunnels(),
    ]).toEqual([
        "hello GET /",
        unresolved(name),
        [
            "SERVICE_UNAVAILABLE",
            "MACHINE_UNAVAILABLE",
            `machine '${computer.machine.id}' is unavailable: not in the directory`,
        ],
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "machine-unknown"),
        ],
    ]);
});

test("end tunnels of deleted machines", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const before = await computer.request(relay, computer.notes, "/");

    // delete the machine as its owner while the relay's instances are stopped
    let isRestarted = false;
    const restarting = relay.restart(async () => {
        await computer.owner.client(accountPackage).machine.delete({
            accountId: computer.accountId,
            id: computer.machine.id,
        });
    });
    void restarting.then(() => {
        isRestarted = true;
    });
    await computer.until(() => isRestarted);

    // end the tunnel as its partition starts again
    await computer.until(() => computer.tunnels().length === 2);
    expect([before, computer.tunnels()]).toEqual([
        "hello GET /",
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "machine-unknown"),
        ],
    ]);
});

test("end tunnels on key revocation", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const before = await computer.request(relay, computer.notes, "/");

    // revoke the machine's keys as its owner
    const accounts = computer.owner.client(accountPackage);
    const items = await accounts.key.findMany({
        scope: computer.accountId,
        where: { parent: { id: computer.machine.id } },
    });
    for (const key of items) {
        await accounts.key.revoke({
            scope: computer.accountId,
            id: key.id,
        });
    }

    // end the tunnel at once, emitting the revoked key as the reason
    await computer.until(() => computer.tunnels().length === 2);
    expect([
        before,
        await computer.request(relay, computer.notes, "/"),
        computer.tunnels(),
    ]).toEqual([
        "hello GET /",
        ["SERVICE_UNAVAILABLE", "MACHINE_UNAVAILABLE", "the machine is unavailable: disconnected"],
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "key-revoked"),
        ],
    ]);
});

test("end disabled machines' tunnels", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const before = await computer.request(relay, computer.notes, "/");

    // disable the machine as its owner, suspending its keys and ending its tunnel
    const accounts = computer.owner.client(accountPackage);
    const target = { accountId: computer.accountId, id: computer.machine.id };
    await accounts.machine.disable({
        ...target,
    });
    await computer.until(() => computer.tunnels().length === 2);

    // enable it again, and route to it once it reconnects through its tunnel
    await accounts.machine.enable({ ...target });
    await computer.until(
        async () => (await computer.request(relay, computer.notes, "/")) === "hello GET /",
    );
    expect([before, computer.tunnels()]).toEqual([
        "hello GET /",
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "key-revoked"),
            event(computer, "destack.tunnel.opened"),
        ],
    ]);
});

test("end lapsed sockets", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();

    // offer the first token alone until told otherwise, so the machine cannot renew before the lapse
    const first = await computer.machine.token(relayPackage.id, TUNNEL_TOKEN_LIFETIME_MILLISECONDS);
    let isRenewable = false;
    await computer.tunnel(relay, {
        token: () =>
            isRenewable
                ? computer.machine.token(relayPackage.id, TUNNEL_TOKEN_LIFETIME_MILLISECONDS)
                : Promise.resolve(first),
        heartbeat: 60_000,
    });
    const before = await computer.request(relay, computer.notes, "/");

    // end the socket past its lapse
    await computer.simulation.sleep(
        computer.clock.now() + TUNNEL_TOKEN_LIFETIME_MILLISECONDS - computer.simulation.clock.now(),
    );
    await computer.until(() => computer.tunnels().length === 2);

    // route again once the machine reconnects with a new token
    isRenewable = true;
    await computer.until(
        async () => (await computer.request(relay, computer.notes, "/")) === "hello GET /",
    );
    const tunnels = computer.tunnels();
    const captured = computer.telemetry.take().map((each) => each.message);

    // report the peer's stream lost for the lapse
    expect([before, tunnels, captured]).toEqual([
        "hello GET /",
        [
            event(computer, "destack.tunnel.opened"),
            event(computer, "destack.tunnel.closed", "lapsed"),
            event(computer, "destack.tunnel.opened"),
        ],
        [
            "connection is unavailable: the socket to 'wss://eu.machine.test/spaces/space-01a0f4c2-c400-7352-8582-e35a9262e913/package-01a0d462-1b26-7401-be27-6258e0a32141/store/connect' closed with '1006'",
        ],
    ]);
});

test("close moved tunnels", async () => {
    // reconcile the machine as another relay of the region, recording its calls
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay();
    await computer.tunnel(relay);
    const host = await computer.host("eu");
    const told: [string, unknown][] = [];
    const elsewhere = new Relay({
        origin: "http://other.relay.test",
        universe: host.universe,
        itself: {
            url: "http://other.relay.test",
            fetch: async (request) => {
                told.push([
                    new URL(request.url).pathname.split("/").at(-1) ?? "",
                    await request.json(),
                ]);

                return new Response(null);
            },
        },
        view: computer.universe.storage.database.snapshot(),
        fetch: async () => new Response(null),
        refuse: (_request: Request, error: unknown) =>
            CallError.response(error, computer.environment.telemetry),
        synced: async () => {},
        isSynced: async () => true,
        environment: computer.environment,
        region: "eu",
    });
    await elsewhere.reconcile(computer.machine.id);

    expect(told).toEqual([["close", { reason: "moved" }]]);
});

test("close a WebSocket at a message over the limit", async () => {
    // answer one byte more than a message has at most
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay({ names: [computer.notes] });
    const { network } = computer.simulation;
    await computer.tunnel(relay);
    const socket = network.of("caller").websocket(`wss://${computer.notes}/live`);
    const closed = new Promise<CloseEvent>((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
    });
    const name = "a".repeat(1024 * 1024 + 1 - "hello ".length);
    socket.addEventListener("open", () => socket.send(name), { once: true });

    // expect the client to learn the reason
    const { code, reason } = await computer.simulation.wait(closed);
    expect({ code, reason }).toEqual({
        code: 1009,
        reason: "message of 1048577 bytes is too long",
    });
});

/** Notes with a text of any length. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { text: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
);

/** The package of the notes. */
const notesPackage = definePackage({ ...testIdentity, objects: [note] });

test("forward a push longer than a message", async () => {
    // serve a store of notes behind the computer's tunnel
    await using computer = await TestTunnelMachine.open();
    const { simulation } = computer;
    await using objects = await TestObjectStore.open({
        packages: [notesPackage],
        scope: space.reference(Scope.universe.id, computer.spaceId),
        owners: [principal.user.reference(Scope.universe.id, computer.owner.id)],
        simulation,
    });
    const caller = objects.as(computer.owner.id);
    const served = caller.network(notesPackage);
    const paths: string[] = [];
    const relay = await computer.relay({ names: [computer.notes] });
    await computer.tunnel(relay, {
        fetch: (request) => {
            paths.push(`${request.method} ${new URL(request.url).pathname}`);

            return served.fetch(request);
        },
        websocket: (upgrade) =>
            served.websocket(
                upgrade.url,
                present(WebSocketUpgrade.of(upgrade), "the upgrade").protocols,
            ),
    });

    // connect through the relay
    const environment = simulation.environment("caller");
    const connection = ObjectConnection.open({
        scope: computer.spaceId,
        url: `wss://${computer.notes}/store/connect`,
        authorize: caller.authorize(notesPackage),
        environment,
    });
    onTestFinished(() => connection.close("the test ended"));

    // push a short note, then thirty long ones in one change
    const push = (count: number, text: string) =>
        connection.store.push({
            scope: computer.spaceId,
            isQueued: true,
            mutations: [
                {
                    id: RequestId.create(environment),
                    calls: Array.from({ length: count }, () => ({
                        type: note.typeReference,
                        method: "create",
                        release: note.package.version,
                        edition: 1,
                        input: { spaceId: computer.spaceId, text },
                    })),
                },
            ],
        });
    await simulation.wait(push(1, "short"));
    await simulation.wait(push(30, "a".repeat(100_000)));

    // expect the long one over HTTP, and every note written
    const rows = await simulation.wait(connection.list(note));
    expect({
        paths,
        lengths: rows.map((row) => schema.string().parse(row["text"]).length),
    }).toEqual({
        paths: ["POST /store/push"],
        lengths: [5, ...Array.from({ length: 30 }, () => 100_000)],
    });
});

test("forward WebSockets", async () => {
    await using computer = await TestTunnelMachine.open();
    const relay = await computer.relay({ names: [computer.notes] });
    await computer.tunnel(relay);

    // open a socket at the space's name, greeting the machine once it opened
    const socket = computer.simulation.network
        .of("caller")
        .websocket(`wss://${computer.notes}/live`);
    const greeted = new Promise<string>((resolve) => {
        socket.addEventListener("message", (message) => resolve(String(message.data)), {
            once: true,
        });
    });
    socket.addEventListener("open", () => socket.send("alice"), { once: true });
    const greeting = await computer.simulation.wait(greeted);

    // close it from the client
    const closed = new Promise<CloseEvent>((resolve) => {
        socket.addEventListener("close", resolve, { once: true });
    });
    socket.close(1000, "done");
    const { code } = await computer.simulation.wait(closed);

    // expect the machine's greeting through the tunnel, the upgrade it opened, and a normal close
    expect({ greeting, received: computer.received, code }).toEqual({
        greeting: "hello alice",
        received: [`WEBSOCKET ${computer.notes}/live`],
        code: 1000,
    });
});
