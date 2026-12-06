import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { TestBuildStore } from "@destack/build/test";
import { schema } from "@destack/schema";
import { NpmMirror, NPM_UPSTREAM } from "./mirror.ts";

/** The address the mirror answers below, as the universe's npm route passes it. */
const ADDRESS = "https://destack.test/.npm/universe-01996ab0-0000-7000-8000-000000000001/npmjs";

/** The part of a listing the mirror answers that the tests read: each version's tarball. */
const NpmListing = schema.looseObject({
    /** Each version, by its version. */
    versions: schema.record(
        schema.string(),
        schema.looseObject({ dist: schema.looseObject({ tarball: schema.string() }) }),
    ),
});

/** Serve a package from a fake npmjs once a gate opens, counting requests and the most at once. */
async function upstream(tarball: Uint8Array<ArrayBuffer>, integrity: string, gate: Promise<void>) {
    const requests: string[] = [];
    let running = 0;
    let most = 0;
    const fetch = async (request: Request) => {
        // count the request and how many run at once
        requests.push(new URL(request.url).pathname);
        running += 1;
        most = Math.max(most, running);
        await gate;
        running -= 1;

        // answer the listing, the tarball, else 404
        const { pathname } = new URL(request.url);
        if (pathname === "/@example%2fwords") {
            return Response.json(
                {
                    name: "@example/words",
                    versions: {
                        "1.0.0": {
                            version: "1.0.0",
                            dist: {
                                tarball: `${NPM_UPSTREAM}/@example/words/-/words-1.0.0.tgz`,
                                integrity,
                            },
                        },
                    },
                },
                { headers: { "cache-control": "public, max-age=300", age: "60" } },
            );
        } else if (pathname === "/@example/words/-/words-1.0.0.tgz") {
            return new Response(tarball);
        }

        return new Response(null, { status: 404 });
    };

    return { fetch, requests, most: () => most };
}

/** Answer no request, failing as fetch does once the request's signal aborts. */
function silent(request: Request): Promise<Response> {
    return new Promise<Response>((_, reject) => {
        request.signal.addEventListener("abort", () => reject(request.signal.reason));
    });
}

test("mirror listings and tarballs", async () => {
    // mirror a package whose tarball npm lists with its integrity
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const tarball = new TextEncoder().encode("words");
    const digest = new Uint8Array(await environment.crypto.digest("SHA-512", tarball));
    const npm = await upstream(tarball, `sha512-${digest.toBase64()}`, Promise.resolve());
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, npm.fetch, environment);

    // list it, then read its tarball twice
    const listing = NpmListing.parse(
        await (await mirror.listing("@example/words", ADDRESS)).json(),
    );
    const first = new Uint8Array(
        await (await mirror.tarball("@example/words", "words-1.0.0.tgz")).arrayBuffer(),
    );
    const second = new Uint8Array(
        await (await mirror.tarball("@example/words", "words-1.0.0.tgz")).arrayBuffer(),
    );

    // point the tarball below the mirror, serving the bytes from one upstream download
    expect({
        tarball: listing.versions["1.0.0"]?.dist.tarball,
        bytes: [new TextDecoder().decode(first), new TextDecoder().decode(second)],
        requests: npm.requests,
    }).toEqual({
        tarball: `${ADDRESS}/@example/words/-/words-1.0.0.tgz`,
        bytes: ["words", "words"],
        requests: ["/@example%2fwords", "/@example/words/-/words-1.0.0.tgz"],
    });
});

test("keep a listing while fresh", async () => {
    // mirror a package npm lists for 300 s, already 60 s old
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const npm = await upstream(
        new TextEncoder().encode("words"),
        "sha512-unused",
        Promise.resolve(),
    );
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, npm.fetch, environment);
    const start = simulation.clock.now();

    // list it at the start, just before it goes stale, and just after
    await mirror.listing("@example/words", ADDRESS);
    await simulation.jump(start + 239_000);
    await mirror.listing("@example/words", ADDRESS);
    await simulation.jump(start + 241_000);
    await mirror.listing("@example/words", ADDRESS);

    // read it from upstream once while fresh, then again once stale
    expect(npm.requests).toEqual(["/@example%2fwords", "/@example%2fwords"]);
});

test("verify tarball integrity", async () => {
    // mirror a package whose listing integrity is another tarball's
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const npm = await upstream(
        new TextEncoder().encode("words"),
        `sha512-${"A".repeat(86)}==`,
        Promise.resolve(),
    );
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, npm.fetch, environment);

    // ask for an unknown package and for the mismatched tarball
    const unknown = await mirror.listing("@example/unknown", ADDRESS);
    expect([
        unknown.status,
        await refusal(mirror.tarball("@example/words", "words-1.0.0.tgz")),
    ]).toEqual([
        404,
        [
            "BAD_REQUEST",
            "TARBALL_INVALID",
            `tarball '${NPM_UPSTREAM}/@example/words/-/words-1.0.0.tgz' is invalid: its bytes do not match its integrity`,
        ],
    ]);
});

test("limit npm concurrency", async () => {
    // ask for a hundred unknown packages together, npm answering once all wait
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const gate = Promise.withResolvers<void>();
    const npm = await upstream(new TextEncoder().encode("words"), "sha512-unused", gate.promise);
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, npm.fetch, environment);
    const names = Array.from({ length: 100 }, (_, index) => `@example/package-${index}`);
    const listed = Promise.all(names.map((name) => mirror.listing(name, ADDRESS)));
    await simulation.idle();
    gate.resolve();
    await listed;

    // never run more than 64 upstream fetches together
    expect([npm.requests.length, npm.most()]).toEqual([100, 64]);
});

test("time out a silent upstream", async () => {
    // ask npm for a listing it never answers, failing as fetch does once the signal aborts
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, silent, environment);
    const listed = refusal(mirror.listing("@example/silent", ADDRESS));

    // give up after ten seconds, freeing the fetch for the next
    await simulation.jump(environment.clock.now() + 10_000);
    expect(await listed).toEqual([
        "BAD_GATEWAY",
        "REMOTE_UNREACHABLE",
        `could not read '${NPM_UPSTREAM}/@example%2fsilent' from npm: nothing arrived for 10000 ms`,
    ]);
});

test("read a slow tarball while npm sends it", async () => {
    // send a listing at once and its tarball in three chunks 6 s apart, 18 s in all
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const chunks = ["wo", "r", "ds"].map((chunk) => new TextEncoder().encode(chunk));
    const tarball = new TextEncoder().encode("words");
    const digest = new Uint8Array(await environment.crypto.digest("SHA-512", tarball));
    const npm = await upstream(tarball, `sha512-${digest.toBase64()}`, Promise.resolve());
    const slow = async (request: Request) => {
        // answer the tarball slowly, and everything else as npm does
        if (!request.url.endsWith(".tgz")) {
            return await npm.fetch(request);
        }
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                for (const chunk of chunks) {
                    await environment.clock.sleep(6_000);
                    controller.enqueue(chunk);
                }
                controller.close();
            },
        });

        return new Response(body);
    };
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, slow, environment);

    // mirror it whole, as no chunk took 10 s
    await mirror.listing("@example/words", ADDRESS);
    const read = await simulation.wait(mirror.tarball("@example/words", "words-1.0.0.tgz"));
    expect(await read.text()).toBe("words");
});

test("time out a tarball npm stops sending", async () => {
    // send the tarball's first chunk, then nothing
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const npm = await upstream(
        new TextEncoder().encode("words"),
        "sha512-unused",
        Promise.resolve(),
    );
    const stalled = async (request: Request) =>
        request.url.endsWith(".tgz")
            ? new Response(
                  new ReadableStream<Uint8Array>({
                      // send a chunk, then fail the body once the request aborts, as fetch does
                      start(controller) {
                          controller.enqueue(new TextEncoder().encode("wo"));
                          request.signal.addEventListener("abort", () =>
                              controller.error(request.signal.reason),
                          );
                      },
                  }),
              )
            : await npm.fetch(request);
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, stalled, environment);
    await mirror.listing("@example/words", ADDRESS);

    // give up once npm stays silent for 10 s
    const read = await simulation.wait(
        refusal(mirror.tarball("@example/words", "words-1.0.0.tgz")),
    );
    expect(read).toEqual([
        "BAD_GATEWAY",
        "REMOTE_UNREACHABLE",
        `could not read '${NPM_UPSTREAM}/@example/words/-/words-1.0.0.tgz' from npm: nothing arrived for 10000 ms`,
    ]);
});
