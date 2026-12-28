import { HostAddress, HttpTransport, type Network } from "@destack/environment";
import type { Simulation } from "@destack/environment/simulation";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { PublicFile } from "./file.ts";

/** The host of a calendar's file. */
const HOST = "calendar.example.org";

/** The address of a calendar's file. */
const ADDRESS = `https://${HOST}/holidays.ics`;

/** The file. */
const FILE = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";

/** The error for a private, unknown or silent host. */
const unavailable = (host: string) => [
    "SERVICE_UNAVAILABLE",
    "FILE_UNAVAILABLE",
    `file at '${host}' is unavailable`,
];

/** Serve hosts at port 443, some with private addresses. */
function serve(
    hosts: Readonly<Record<string, (request: Request) => Response | Promise<Response>>>,
    names: Readonly<Record<string, string>> = {},
) {
    // serve each host, and record its requests
    const simulation: Simulation = testSimulation();
    const received: Request[] = [];
    for (const [hostname, answer] of Object.entries(hosts)) {
        simulation.network.server(hostname).http({
            hostname,
            port: 443,
            fetch: async (request) => {
                received.push(request);

                return await answer(request);
            },
        });
    }

    // refuse names of private addresses
    const environment = simulation.environment("machine");
    const { clock } = environment;
    const network = HttpTransport.sourceOf(environment.network);
    const resolving: Network = {
        ...network,
        fetch: async (request, options) => {
            const address = names[new URL(request.url).hostname];
            const isPrivate = address !== undefined && !HostAddress.isPublic(address);
            if (options?.isPublicOnly === true && isPrivate) {
                throw new Error(`resolves to '${address}'`);
            }

            return await network.fetch(request, options);
        },
    };
    const read = (address: string = ADDRESS, headers: Readonly<Record<string, string>> = {}) =>
        PublicFile.fetch(address, new Request("https://egress/", { headers }), {
            network: resolving,
            clock,
        });

    return { simulation, received, read };
}

/** Answer with a private page. */
const secret = (): Response => new Response("secret");

/** Answer with a redirect. */
const redirect = (location: string): Response =>
    new Response(null, { status: 302, headers: { location } });

test("parse an address", async () => {
    // accept each written form of an address
    expect([
        PublicFile.address(ADDRESS),
        PublicFile.address(`  webcal://${HOST}/holidays.ics#top `),
        PublicFile.address(`WEBCAL://${HOST}:443/holidays.ics?key=a`),
        PublicFile.address(`${HOST}/holidays.ics`),
    ]).toEqual([ADDRESS, ADDRESS, `${ADDRESS}?key=a`, ADDRESS]);

    // refuse other schemes, ports, passwords and text
    const refused = [
        `http://${HOST}/holidays.ics`,
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/calendar,BEGIN",
        `https://${HOST}:8443/holidays.ics`,
        `https://${HOST}:22/`,
        `https://ada@${HOST}/`,
        `https://ada:secret@${HOST}/`,
        "https://",
        `${HOST}:8443/holidays.ics`,
        "New holidays",
        "",
        `https://${HOST}/${"a".repeat(2048)}`,
    ];
    const message =
        "address is invalid: must be https at the default port, without a name and password";
    expect(
        await Promise.all(
            refused.map((text) => refusal(Promise.resolve().then(() => PublicFile.address(text)))),
        ),
    ).toEqual(refused.map(() => ["BAD_REQUEST", "ADDRESS_INVALID", message]));
});

test("read a file by version, without credentials", async () => {
    // serve a file with a version and a cookie
    const { received, read } = serve({
        [HOST]: (request) =>
            request.headers.get("if-none-match") === '"1"'
                ? new Response(null, { status: 304, headers: { etag: '"1"' } })
                : new Response(FILE, {
                      headers: {
                          "content-type": "text/calendar",
                          etag: '"1"',
                          "set-cookie": "id=1",
                          server: "nginx",
                      },
                  }),
    });

    // read the file twice, the second time by version
    const first = await read(ADDRESS, {
        authorization: "Bearer secret",
        cookie: "session=1",
        "x-destack-caller": "ada",
        accept: "text/calendar",
    });
    const second = await read(ADDRESS, { "if-none-match": '"1"' });
    const sent = received.map(({ headers }) =>
        [
            "authorization",
            "cookie",
            "x-destack-caller",
            "traceparent",
            "accept",
            "if-none-match",
        ].map((name) => headers.get(name)),
    );
    expect({
        first: [first.status, await first.text(), Object.fromEntries(first.headers)],
        second: [second.status, await second.text(), Object.fromEntries(second.headers)],
        sent,
    }).toEqual({
        first: [200, FILE, { "content-type": "text/calendar", etag: '"1"' }],
        second: [304, "", { etag: '"1"' }],
        sent: [
            [null, null, null, null, "text/calendar", null],
            [null, null, null, null, null, '"1"'],
        ],
    });
});

test("refuse private hosts as unknown hosts", async () => {
    // serve private hosts under private and public names
    const { received, read } = serve(
        {
            localhost: secret,
            "127.0.0.1": secret,
            "169.254.169.254": secret,
            "db.internal": secret,
            "rebound.example.org": secret,
        },
        { "db.internal": "10.0.0.5", "rebound.example.org": "2002:7f00:1::1" },
    );
    const hosts = [
        "localhost",
        "127.0.0.1",
        "169.254.169.254",
        "db.internal",
        "rebound.example.org",
        "unknown.example.org",
    ];

    // refuse each private host
    expect({
        refused: await Promise.all(hosts.map((host) => refusal(read(`https://${host}/`)))),
        decimal: await refusal(read("https://2130706433/")),
        short: await refusal(read("https://127.1/")),
        received: received.length,
    }).toEqual({
        refused: hosts.map(unavailable),
        decimal: unavailable("127.0.0.1"),
        short: unavailable("127.0.0.1"),
        received: 0,
    });
});

test("validate each redirect", async () => {
    // redirect to a server, a private host, http and in a circle
    const { received, read } = serve(
        {
            [HOST]: (request) => {
                const { pathname } = new URL(request.url);
                const targets: Readonly<Record<string, string>> = {
                    "/moved": "https://files.example.org/holidays.ics",
                    "/below": "holidays.ics",
                    "/private": "https://db.internal/",
                    "/metadata": "https://169.254.169.254/latest/meta-data/",
                    "/plain": "http://files.example.org/holidays.ics",
                    "/port": "https://files.example.org:22/",
                    "/named": "https://ada:secret@files.example.org/",
                    "/circle": "/circle",
                };
                const target = targets[pathname];

                return target === undefined ? new Response(FILE) : redirect(target);
            },
            "files.example.org": () => new Response(FILE),
            "db.internal": secret,
            "169.254.169.254": secret,
        },
        { "db.internal": "10.0.0.5" },
    );
    const at = (path: string) => `https://${HOST}${path}`;
    const invalid = [
        "BAD_REQUEST",
        "ADDRESS_INVALID",
        "address is invalid: must be https at the default port, without a name and password",
    ];
    expect({
        moved: await (await read(at("/moved"))).text(),
        below: await (await read(at("/below"))).text(),
        // expect the first address in each error
        private: await refusal(read(at("/private"))),
        metadata: await refusal(read(at("/metadata"))),
        plain: await refusal(read(at("/plain"))),
        port: await refusal(read(at("/port"))),
        named: await refusal(read(at("/named"))),
        circle: await refusal(read(at("/circle"))),
        reached: received.filter(({ url }) => /internal|169/u.test(url)).length,
    }).toEqual({
        moved: FILE,
        below: FILE,
        private: unavailable(HOST),
        metadata: unavailable(HOST),
        plain: invalid,
        port: invalid,
        named: invalid,
        circle: ["BAD_REQUEST", "ADDRESS_INVALID", "address is invalid: more than 5 redirects"],
        reached: 0,
    });
});

test("refuse a file over the limit", async () => {
    // serve three files over the limit
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const packed = Bun.gzipSync(new Uint8Array(64 * 1024 * 1024));
    const { read } = serve({
        "declared.example.org": () =>
            new Response(FILE, { headers: { "content-length": String(1024 ** 4) } }),
        "endless.example.org": () =>
            new Response(
                new ReadableStream({
                    pull: (controller) => {
                        sent += 1;
                        controller.enqueue(chunk);
                    },
                }),
            ),
        "packed.example.org": () =>
            new Response(packed, { headers: { "content-encoding": "gzip" } }),
    });
    const hosts = ["declared.example.org", "endless.example.org", "packed.example.org"];
    expect({
        refused: await Promise.all(
            hosts.map((host) => refusal(read(`https://${host}/`).then((answer) => answer.text()))),
        ),
        isStopped: sent < 32,
        packed: packed.byteLength < 1024 * 1024,
    }).toEqual({
        refused: hosts.map((host) => [
            "BAD_REQUEST",
            "FILE_SIZE_INVALID",
            `file at '${host}' is invalid: larger than 8388608 bytes`,
        ]),
        isStopped: true,
        packed: true,
    });
});

test("stop at the timeout", async () => {
    // serve one silent host and one slow host
    const silent = Promise.withResolvers<Response>();
    const { simulation, read } = serve({
        "silent.example.org": () => silent.promise,
        "slow.example.org": () =>
            new Response(
                new ReadableStream({
                    start: (controller) => controller.enqueue(new Uint8Array(1)),
                }),
            ),
    });
    const start = simulation.clock.now();
    const hosts = ["silent.example.org", "slow.example.org"];
    const reads = hosts.map((host) =>
        refusal(read(`https://${host}/`).then((answer) => answer.text())),
    );
    await simulation.jump(start + 30_000);
    expect(await Promise.all(reads)).toEqual(hosts.map(unavailable));
    silent.resolve(new Response(null));
});

test("return an error status without its body", async () => {
    // serve two error pages
    const { read } = serve({
        "refused.example.org": () => new Response("<html>internal", { status: 403 }),
        "full.example.org": () =>
            new Response("<html>", { status: 503, headers: { "retry-after": "600" } }),
    });
    const refused = await read("https://refused.example.org/");
    const full = await read("https://full.example.org/");
    expect([
        [refused.status, await refused.text()],
        [full.status, await full.text(), full.headers.get("retry-after")],
    ]).toEqual([
        [403, ""],
        [503, "", "600"],
    ]);
});
