import { UniverseDefinition } from "@destack/universe";
import { expect, test } from "@destack/test";

/** The ports of the default local universe. */
const PORTS = LocalPorts.at(4100);

import { PLATFORM, REGIONS } from "../platform/index.ts";
import { ProviderId } from "@destack/account/authentication";
import { Custody, Deployment } from "./index.ts";
import { LocalPorts } from "../local/ports.ts";
import { testSimulation } from "@destack/test/world";

/** List a universe's domains, and the hostnames the platform home's routes serve on. */
function names(domain: string, space: string, machine: string, site: string) {
    return [[space, machine, domain, site], [domain]];
}

test("declare each universe", async () => {
    // keep each machine's key in a local custody record
    const host = testSimulation().environment("deployment");
    const custody = await Custody.local(
        REGIONS.map((region) => region.machine.id),
        host,
    );

    // declare the dev and the production universe
    const local = Deployment.local(PORTS, host).definition("operator@destack.test", custody);
    const production = Deployment.cloudflare("production", host).definition(
        "ops@destack.test",
        custody,
    );
    const keys = REGIONS.map((region) => custody.machine(region.machine.id).publicKey);

    // declare a valid universe with the machines at their loopback ports locally and at their one-label names in production
    expect({
        isValid: UniverseDefinition.safeParse(production).success,
        regions: production.regions,
        reserved: production.platform.reserved,
        local: local.platform.machines.map(({ name, origin }) => [name, origin]),
        production: production.platform.machines.map(({ name, origin, key }) => [
            name,
            origin,
            key,
        ]),
        names: {
            local: [local.platform.domains, local.platform.hostnames],
            production: [production.platform.domains, production.platform.hostnames],
        },
    }).toEqual({
        isValid: true,
        regions: [
            {
                code: "eu",
                name: "European Union",
                relay: "https://relay-eu.destack.computer",
                countries: [
                    "AT",
                    "BE",
                    "BG",
                    "CH",
                    "CY",
                    "CZ",
                    "DE",
                    "DK",
                    "EE",
                    "ES",
                    "FI",
                    "FR",
                    "GB",
                    "GR",
                    "HR",
                    "HU",
                    "IE",
                    "IS",
                    "IT",
                    "LI",
                    "LT",
                    "LU",
                    "LV",
                    "MT",
                    "NL",
                    "NO",
                    "PL",
                    "PT",
                    "RO",
                    "SE",
                    "SI",
                    "SK",
                ],
            },
            {
                code: "us",
                name: "United States",
                relay: "https://relay-us.destack.computer",
                countries: ["US"],
            },
        ],
        reserved: PLATFORM.reserved,
        local: [
            ["eu-central", "http://127.0.0.1:4100"],
            ["us-east", "http://127.0.0.1:4102"],
        ],
        production: [
            ["eu-central", "https://eu-central--platform.destack.computer", keys[0]],
            ["us-east", "https://us-east--platform.destack.computer", keys[1]],
        ],
        names: {
            local: names(
                "destack.localhost",
                "space.localhost",
                "computer.localhost",
                "site.localhost",
            ),
            production: names("destack.app", "destack.space", "destack.computer", "destack.sh"),
        },
    });
});

test("refuse the local universe", () => {
    const host = testSimulation().environment("deployment");
    expect(() => Deployment.cloudflare("local", host)).toThrow(
        new Error("universe 'local' is not deployed: use 'production'"),
    );
});

test("use no payment provider", () => {
    // read each universe's payment provider
    const host = testSimulation().environment("deployment");
    const providers = [
        Deployment.local(PORTS, host),
        Deployment.cloudflare("production", host),
    ].map((deployment) => deployment.payments);

    expect({ providers }).toEqual({
        providers: ["none", "none"],
    });
});

test("configure social sign-in", async () => {
    // read the applications with every secret, and with none
    const host = testSimulation().environment("deployment");
    const production = Deployment.cloudflare("production", host);
    const providers = production.providers((id) => `${id}-secret`);

    expect({
        secrets: ["github", "google", "microsoft"].map((id) =>
            Deployment.providerSecret(ProviderId.parse(id)),
        ),
        none: Deployment.local(PORTS, host).providers(() => undefined),
        every: providers,
    }).toEqual({
        secrets: ["GH_CLIENT_SECRET", "GOOGLE_CLIENT_SECRET", "MICROSOFT_CLIENT_SECRET"],
        none: {},
        every: {
            github: { clientId: "Iv23li2jZs0kDg8Bc3sg", clientSecret: "github-secret" },
            google: {
                clientId:
                    "969772309074-tqcvgqsuj4mt3u6au8t2vbonmch2f40t.apps.googleusercontent.com",
                clientSecret: "google-secret",
            },
            microsoft: {
                clientId: "13d4b01a-bf0e-4ede-8fa6-1fcced42ad05",
                clientSecret: "microsoft-secret",
            },
        },
    });
});

test("refuse a device of another universe", () => {
    // accept the issuer of the deployment's universe
    const production = Deployment.cloudflare(
        "production",
        testSimulation().environment("operator"),
    );
    production.requireIssuer("https://universe.destack.app/oauth");

    // refuse the issuer of a local universe
    expect(() => production.requireIssuer("http://universe.destack.localhost:4100/oauth")).toThrow(
        new Error(
            "cannot seed 'https://universe.destack.app': the device is signed in at 'http://universe.destack.localhost:4100'",
        ),
    );
});

test("read the Google client of the bridges", () => {
    // read no client, half a client and a whole client
    const host = testSimulation().environment("deployment");
    const local = Deployment.local(PORTS, host);
    const production = Deployment.cloudflare("production", host);
    const id = { GOOGLE_BRIDGE_CLIENT_ID: "bridges" };
    const secret = { GOOGLE_BRIDGE_CLIENT_SECRET: "bridges-secret" };
    const whole = {
        title: "Google",
        issuer: { kind: "server", url: "https://accounts.google.com" },
        endpoints: {
            authorization:
                "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent",
            token: "https://oauth2.googleapis.com/token",
            revocation: "https://oauth2.googleapis.com/revoke",
            isIssuerReturned: false,
        },
        clientId: "bridges",
        authentication: "client_secret_post",
        secret: "bridges-secret",
        resources: [
            "https://gmail.googleapis.com/gmail/v1/users/me",
            "https://www.googleapis.com/calendar/v3",
        ],
        webhook: null,
        isPublic: true,
    };
    const topic = { GOOGLE_BRIDGE_TOPIC: "projects/example/topics/gmail" };
    const reports = {
        ...topic,
        GOOGLE_BRIDGE_AUDIENCE: "reports",
        GOOGLE_BRIDGE_SENDER: "push@example.iam.gserviceaccount.com",
    };
    expect([
        local.googleClient({}),
        local.googleClient({ ...id, ...secret }),
        production.googleClient({ ...id, ...secret }),
        production.googleClient({ ...id, ...secret, ...reports })?.webhook,
    ]).toEqual([
        undefined,
        { ...whole, redirectUris: ["http://localhost:4100/connect"] },
        { ...whole, redirectUris: ["https://destack.app/connect"] },
        {
            signature: {
                name: "jwt",
                options: {
                    issuer: "https://accounts.google.com",
                    keys: "https://www.googleapis.com/oauth2/v3/certs",
                    algorithms: ["RS256"],
                    audience: "reports",
                    claims: {
                        email: "push@example.iam.gserviceaccount.com",
                        email_verified: true,
                    },
                },
            },
            account: { pointer: "/message/data", inside: "/emailAddress" },
            identity: {
                url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
                pointer: "/emailAddress",
            },
            target: "projects/example/topics/gmail",
        },
    ]);

    // refuse a part of the variables
    expect(() => local.googleClient({ ...id, ...secret, ...topic })).toThrow(
        new Error(
            "webhook of the bridges is invalid: set all of 'GOOGLE_BRIDGE_TOPIC', 'GOOGLE_BRIDGE_AUDIENCE', 'GOOGLE_BRIDGE_SENDER'",
        ),
    );
    for (const half of [id, secret]) {
        expect(() => local.googleClient(half)).toThrow(
            new Error(
                "client of the bridges is invalid: set both 'GOOGLE_BRIDGE_CLIENT_ID' and 'GOOGLE_BRIDGE_CLIENT_SECRET'",
            ),
        );
    }
});

test("forward a provider's redirect to the local universe", () => {
    // forward the connect page with its query
    const host = testSimulation().environment("deployment");
    const local = Deployment.local(PORTS, host);
    const answer = "?state=a.b.c&code=4%2F0A&scope=x%20y";
    expect([
        local.forward(`http://localhost:4100/connect${answer}`),
        local.forward(`http://localhost:4100/connect/more${answer}`),
        local.forward(`http://localhost:4101/connect${answer}`),
        local.forward(`http://destack.localhost:4100/connect${answer}`),
        Deployment.cloudflare("production", host).forward(`https://destack.app/connect${answer}`),
    ]).toEqual([
        `http://destack.localhost:4100/connect${answer}`,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});
