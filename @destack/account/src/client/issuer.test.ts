import { Bookmark } from "@destack/object/client";
import { TEST_START, testSimulation } from "@destack/object/test";
import type { Fetch } from "@destack/object";
import { expect, refusal, test } from "@destack/test";
import { schema } from "@destack/schema";
import { Issuer } from "./issuer.ts";

/** The client polling for its device code. */
const CLIENT = schema.identifier("client").parse("client-01996ab0-0000-7000-8000-0000000000e1");

/** The person the issuer signs in. */
const USER = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-0000000000e2");

/** An ID token of the person, its header and signature left out of what the client reads. */
const ID_TOKEN = `e30.${new TextEncoder().encode(JSON.stringify({ sub: USER })).toBase64({ alphabet: "base64url", omitPadding: true })}.signature`;

/** Answer a device token request as an issuer would, from an error code or granted tokens. */
function answer(error: string | undefined): Fetch {
    return async () =>
        error === undefined
            ? Response.json({
                  access_token: "access",
                  token_type: "Bearer",
                  expires_in: 3600,
                  refresh_token: "refresh",
                  id_token: ID_TOKEN,
              })
            : Response.json({ error }, { status: 400 });
}

/** Answer every request with one JSON body. */
function session(body: unknown): Fetch {
    return async () => Response.json(body);
}

/** Take a request without an answer, until its signal ends it. */
const silent: Fetch = ({ signal }) =>
    new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

test("poll a device code", async () => {
    // poll once per answer the device flow defines and once with an error it does not
    await using simulation = testSimulation();
    const environment = simulation.environment("issuer");
    const poll = (error: string | undefined) =>
        new Issuer(
            "https://accounts.destack.test/oauth",
            answer(error),
            environment,
            new Bookmark(),
        ).poll(CLIENT, "device-code");
    const answers = [
        undefined,
        "authorization_pending",
        "slow_down",
        "access_denied",
        "expired_token",
    ];
    expect({
        polled: await Promise.all(answers.map(poll)),
        failed: await refusal(poll("invalid_client")),
    }).toEqual({
        polled: [
            {
                status: "granted",
                signedIn: {
                    tokens: {
                        accessToken: "access",
                        expiresAt: TEST_START + 3_600_000,
                        refreshToken: "refresh",
                    },
                    userId: USER,
                },
            },
            { status: "pending" },
            { status: "slow" },
            { status: "refused" },
            { status: "refused" },
        ],
        failed: [
            "UNAUTHORIZED",
            "CLIENT_UNAUTHENTICATED",
            "the token endpoint refused the request: invalid_client",
        ],
    });
});

test("continue to a path on the page's own origin, refusing another origin, a scheme and a protocol-relative link", async () => {
    // continue each callback, reading a refusal as its message
    await using simulation = testSimulation();
    const issuer = new Issuer(
        "https://accounts.destack.test/oauth",
        answer(undefined),
        simulation.environment("issuer"),
        new Bookmark(),
    );
    const continued = (callback: string) => {
        try {
            return issuer.continuation(new URLSearchParams({ callbackURL: callback }));
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    };

    // keep a path, refuse every other origin, and send a sign-in without one to Home
    expect({
        path: continued("/settings?tab=apps#keys"),
        origin: continued("https://evil.example/"),
        script: continued("javascript:alert(1)"),
        relative: continued("//evil.example/"),
        none: issuer.continuation(new URLSearchParams()),
    }).toEqual({
        path: "/settings?tab=apps#keys",
        origin: "callbackURL 'https://evil.example/' is invalid: it must be a path on this origin",
        script: "callbackURL 'javascript:alert(1)' is invalid: it must be a path on this origin",
        relative: "callbackURL '//evil.example/' is invalid: it must be a path on this origin",
        none: "https://accounts.destack.test/oauth/home",
    });
});

test("return to the object or app of a link", async () => {
    // write where a sign-in with each return address continues
    await using simulation = testSimulation();
    const issuer = new Issuer(
        "https://accounts.destack.test/oauth",
        answer(undefined),
        simulation.environment("issuer"),
        new Bookmark(),
    );
    const origin = "https://accounts.destack.test";
    const home = `${origin}/oauth/home`;
    const ids =
        "package-01a0c80b-614e-739e-a21a-66fd749e17ca/page/space-01a2d35c-9c06-7759-9422-feab526636be";
    const object = `/object/${ids}/page-01a2d35c-9c06-7759-9422-feab526636be`;
    const continued = (address: string) =>
        issuer.continuation(new URLSearchParams({ return: address }));

    // keep an object and an app, without credentials, queries or fragments
    expect({
        object: continued(`${origin}${object}`),
        app: continued(`${origin}/@ada/work/tasks/board`),
        query: continued(`${origin}${object}?return=https://evil.example/#top`),
        credentials: continued(`https://ada:secret@accounts.destack.test${object}`),
    }).toEqual({
        object: `${origin}${object}`,
        app: `${origin}/@ada/work/tasks/board`,
        query: `${origin}${object}`,
        credentials: `${origin}${object}`,
    });

    // send every other address Home
    const refused = [
        `https://evil.example${object}`,
        `https://accounts.destack.test.evil.example${object}`,
        `https://accounts.destack.test@evil.example${object}`,
        `https://accounts.destack.test:8443${object}`,
        `http://accounts.destack.test${object}`,
        `//evil.example${object}`,
        object,
        `${origin}/%6fbject/${ids}/page-01`,
        `${origin}${object}%2F..%2Foauth`,
        `${origin}${object}/../../../../../oauth/sign-out`,
        `${origin}/oauth/home?return=https://evil.example/`,
        `${origin}/@ada/work/tasks/..%5c..%5coauth`,
        `${origin}/@ada/site.git`,
        "javascript:alert(1)",
        "",
    ];
    expect(refused.map((address) => [address, continued(address)])).toEqual(
        refused.map((address) => [address, home]),
    );
});

test("read the person from a session answer", async () => {
    // answer with a session and extra person fields
    await using simulation = testSimulation();
    const issuer = (fetch: Fetch) =>
        new Issuer(
            "https://accounts.destack.test/oauth",
            fetch,
            simulation.environment("issuer"),
            new Bookmark(),
        );
    const signedIn = session({
        session: { userId: USER, expiresAt: new Date(TEST_START).toISOString() },
        user: { id: USER, name: "Florian", email: "florian@destack.test", locale: "en-CH" },
    });

    // expect the person, and none when signed out
    expect({
        signedIn: await issuer(signedIn).person(),
        signedOut: await issuer(session(null)).person(),
    }).toEqual({
        signedIn: { id: USER, email: "florian@destack.test" },
        signedOut: undefined,
    });
});

test("fail once the issuer does not answer", async () => {
    // send to an issuer that never answers
    await using simulation = testSimulation();
    const issuer = new Issuer(
        "https://accounts.destack.test/oauth",
        silent,
        simulation.environment("issuer"),
        new Bookmark(),
    );

    // fail each kind of request with the same reason
    const reason = [
        "BAD_GATEWAY",
        "ISSUER_UNREACHABLE",
        "could not reach 'https://accounts.destack.test/oauth': it did not answer within 35 seconds",
    ];
    expect(
        await simulation.wait(
            Promise.all([
                refusal(issuer.universeId()),
                refusal(issuer.sendCode("florian@destack.test")),
                refusal(issuer.poll(CLIENT, "device-code")),
            ]),
        ),
    ).toEqual([reason, reason, reason]);
});
