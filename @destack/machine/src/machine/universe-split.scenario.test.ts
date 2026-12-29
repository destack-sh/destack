import { Forwarded } from "@destack/environment";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TEST_UNIVERSE } from "@destack/universe/test";
import { HOME, TestWorld } from "../test/world.ts";
import * as scenarios from "../scenario/home.ts";

/** Open a real Universe and Machine behind one host-routing edge. */
async function openSplitEdge() {
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const universeOrigin = TEST_UNIVERSE.origin;
    const issuerOrigin = TEST_UNIVERSE.issuer;
    const pagesOrigin = TEST_UNIVERSE.pages;
    const universeHost = new URL(universeOrigin).host;
    const pagesHost = new URL(pagesOrigin).host;
    const network = world.simulation.network.of("split-edge");

    /** Route requests by hostname to the real Universe or Machine with RFC 7239 Forwarded. */
    const edge = (
        request: Request,
        options: { readonly visitor?: string } = {},
    ): Promise<Response> => {
        const url = new URL(request.url);
        const headers = new Headers(request.headers);
        const forwarded = Forwarded.format([
            {
                ...(options.visitor === undefined ? {} : { for: options.visitor }),
                proto: "https",
                host: url.host,
            },
        ]);
        headers.set("forwarded", forwarded);
        if (url.host === universeHost) {
            return network.fetch(new Request(request, { headers }));
        }
        if (url.host === pagesHost || url.host.endsWith(`.${TEST_UNIVERSE.domains.space}`)) {
            return world.simulation.wait(home.computer.fetch(new Request(request, { headers })));
        }
        throw new Error(`split edge received unknown host '${url.host}'`);
    };

    return { world, home, universeOrigin, issuerOrigin, pagesOrigin, edge };
}

test("request passkey options across origins", async () => {
    // request passkey sign-in options from Universe with Home's browser Origin header
    const { issuerOrigin, pagesOrigin, edge } = await openSplitEdge();
    const challengeResponse = await edge(
        new Request(`${issuerOrigin}/factor/request`, {
            method: "POST",
            headers: { origin: pagesOrigin, "content-type": "application/json" },
            body: JSON.stringify({}),
        }),
    );
    const challenge = schema
        .looseObject({ rpId: schema.string().exactOptional() })
        .parse(await challengeResponse.json());

    expect({
        issuerOrigin,
        pagesOrigin,
        challengeStatus: challengeResponse.status,
        rpId: challenge.rpId,
        allowOrigin: challengeResponse.headers.get("access-control-allow-origin"),
        allowCredentials: challengeResponse.headers.get("access-control-allow-credentials"),
    }).toEqual({
        issuerOrigin: "https://universe.test/oauth",
        pagesOrigin: "https://destack.test",
        challengeStatus: 200,
        rpId: "destack.test",
        allowOrigin: "https://destack.test",
        allowCredentials: "true",
    });
});

test("read discovery metadata across origins", async () => {
    // verify OIDC discovery at Universe and readiness on the real Machine
    const { world, home, issuerOrigin, pagesOrigin, edge } = await openSplitEdge();
    const discovery = await edge(
        new Request(`${issuerOrigin}/.well-known/openid-configuration`, {
            headers: { origin: pagesOrigin },
        }),
    );
    const metadata = schema.looseObject({ issuer: schema.string() }).parse(await discovery.json());
    const health = await home.machine.probe(new Request("http://127.0.0.1/readyz"));

    expect({
        discoveryStatus: discovery.status,
        issuer: metadata.issuer,
        homeHealthStatus: health?.status,
        ownerSignedIn: world.owner.account.length > 0,
        machineId: home.machine.id.length > 0,
    }).toEqual({
        discoveryStatus: 200,
        issuer: "https://universe.test/oauth",
        homeHealthStatus: 200,
        ownerSignedIn: true,
        machineId: true,
    });
});

test("redirect shared links", async () => {
    // a public universe path arriving at Home's origin redirects 307 to Universe's origin
    const { universeOrigin, pagesOrigin, edge } = await openSplitEdge();
    const response = await edge(
        new Request(`${pagesOrigin}/schemas/destack.json`, { redirect: "manual" }),
    );

    expect({
        status: response.status,
        location: response.headers.get("location"),
    }).toEqual({
        status: 307,
        location: `${universeOrigin}/schemas/destack.json`,
    });
});

test("refuse a foreign origin", async () => {
    // refuse CORS credentials from an untrusted origin
    const { issuerOrigin, edge } = await openSplitEdge();
    const response = await edge(
        new Request(`${issuerOrigin}/factor/request`, {
            method: "POST",
            headers: {
                origin: "https://evil.example",
                "content-type": "application/json",
            },
            body: JSON.stringify({}),
        }),
    );

    expect({
        allowOrigin: response.headers.get("access-control-allow-origin"),
        allowCredentials: response.headers.get("access-control-allow-credentials"),
    }).toEqual({
        allowOrigin: null,
        allowCredentials: null,
    });
});

test("forward visitor address across edge", async () => {
    // forwarded visitor IP and host pass cleanly through the edge to the real Machine
    const { pagesOrigin, edge } = await openSplitEdge();
    const request = new Request(`${pagesOrigin}/schemas/destack.json`, {
        headers: {
            forwarded: Forwarded.format([
                { for: "203.0.113.7", proto: "https", host: "destack.test" },
            ]),
        },
    });
    const first = Forwarded.first(request);
    const response = await edge(
        new Request(`${pagesOrigin}/schemas/destack.json`, { redirect: "manual" }),
        { visitor: "203.0.113.7" },
    );

    expect({
        visitor: first.for,
        host: first.host,
        status: response.status,
    }).toEqual({
        visitor: "203.0.113.7",
        host: "destack.test",
        status: 307,
    });
});
