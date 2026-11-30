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

/** Serve one package from a fake npmjs, counting each request and the most at once. */
async function upstream(tarball: Uint8Array<ArrayBuffer>, integrity: string) {
    const requests: string[] = [];
    let running = 0;
    let most = 0;
    const fetch = async (request: Request) => {
        // count the request and how many run at once
        requests.push(new URL(request.url).pathname);
        running += 1;
        most = Math.max(most, running);
        for (let tick = 0; tick < 3; tick += 1) {
            await Promise.resolve();
        }
        running -= 1;

        // answer the listing, the tarball, else 404
        const { pathname } = new URL(request.url);
        if (pathname === "/@example%2fwords") {
            return Response.json({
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
            });
        } else if (pathname === "/@example/words/-/words-1.0.0.tgz") {
            return new Response(tarball);
        }

        return new Response(null, { status: 404 });
    };

    return { fetch, requests, most: () => most };
}

test("mirror a package's listing below its address, and fetch its tarball from npm once", async () => {
    // mirror a package whose tarball npm lists with its integrity
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const tarball = new TextEncoder().encode("words");
    const digest = new Uint8Array(await environment.crypto.digest("SHA-512", tarball));
    const npm = await upstream(tarball, `sha512-${digest.toBase64()}`);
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

test("answer 404 for a package npm lacks, and refuse a tarball whose bytes differ from its integrity", async () => {
    // mirror a package whose listing integrity is another tarball's
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const npm = await upstream(new TextEncoder().encode("words"), `sha512-${"A".repeat(86)}==`);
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

test("fetch from npm at most four at once", async () => {
    // ask for twelve unknown packages together
    await using simulation = testSimulation();
    const environment = simulation.environment("mirror");
    const npm = await upstream(new TextEncoder().encode("words"), "sha512-unused");
    await using store = await TestBuildStore.create(environment);
    const mirror = new NpmMirror(store.cache, npm.fetch, environment);
    const names = Array.from({ length: 12 }, (_, index) => `@example/package-${index}`);
    await Promise.all(names.map((name) => mirror.listing(name, ADDRESS)));

    // never run more than four upstream fetches together
    expect([npm.requests.length, npm.most()]).toEqual([12, 4]);
});
