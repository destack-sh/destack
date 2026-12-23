import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { CLIENT_HEAD_HEADER, ClientHead, PARTITION_HEADER } from "@destack/object/workload";
import { ROUTE_HEADER } from "@destack/object/workload";
import { PartitionRequest, SPACE_HEADER, SpaceRequest } from "./route.ts";

/** A machine partition a request addresses. */
const MACHINE = "machine-01996ab0-0000-7000-8000-000000000007";

/** A space of the scenarios. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");

/** An account of the scenarios. */
const ACCOUNT = "account-01996ab0-0000-7000-8000-000000000001";

/** The stack service's mount path. */
const SERVICE = "/package-01a0c80b-614e-739c-9b50-70e5119010b1";

/** The stack service's mount on the machine's origin. */
const MOUNT = `https://eu.destack.cloud${SERVICE}`;

/** The spaces served here below the space domain: @ada/work alone. */
const ORIGINS = {
    domain: "destack.space",
    find: async (address: string) =>
        address === "@ada/work"
            ? { space: SPACE }
            : // the space's former name, and its account's former handle
              address === "@ada/jobs" || address === "@lovelace/work"
              ? { space: SPACE, current: { space: "work", handle: "ada" } }
              : undefined,
    isLocal: async (space: string) => space === SPACE,
};

/** Post a JSON body to a path of the machine, with some headers. */
function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`http://127.0.0.1${path}`, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json", ...headers },
    });
}

test("route by S3 target", async () => {
    // read the space, its header and the path of each request at the space
    const requests = [
        new Request(`https://s3--${SPACE}.destack.space/bucket-1/notes.txt`),
        new Request("https://eu.destack.cloud/bucket-1/notes.txt", {
            headers: { forwarded: `host=s3--${SPACE}.destack.space;proto=https` },
        }),
        new Request(
            `https://eu.destack.cloud/spaces/${SPACE}/.destack/workload/egress/@destack/vault/ingest`,
        ),
        new Request(`${MOUNT}/spaces/${SPACE}/installations`),
        new Request(`${MOUNT}/accounts/${ACCOUNT}/spaces`, {
            method: "POST",
            body: JSON.stringify({ id: SPACE, requestId: "r", name: "work" }),
        }),
        new Request(`${MOUNT}/accounts/${ACCOUNT}/spaces`, {
            method: "POST",
            body: JSON.stringify({ requestId: "r", name: "work" }),
        }),
        new Request(`${MOUNT}/store/stream`, {
            method: "POST",
            body: JSON.stringify({
                name: "replica",
                publication: "space",
                scope: SPACE,
                target: SPACE,
            }),
        }),
        new Request(`${MOUNT}/store/stream`, {
            method: "POST",
            body: JSON.stringify({
                name: "replica",
                publication: "user",
                scope: ACCOUNT,
                target: ACCOUNT,
            }),
        }),
        new Request(`${MOUNT}/addresses/locale`, { method: "POST", body: "{}" }),
    ];
    const routed = await Promise.all(
        requests.map(async (request) => {
            const found = await SpaceRequest.of(request, ORIGINS);

            return found === undefined
                ? undefined
                : [
                      found.space,
                      found.request.headers.get(SPACE_HEADER),
                      new URL(found.request.url).pathname,
                  ];
        }),
    );

    // add the space to its header and strip only an explicit space prefix
    expect(routed).toEqual([
        [SPACE, SPACE, "/bucket-1/notes.txt"],
        [SPACE, SPACE, "/bucket-1/notes.txt"],
        [SPACE, SPACE, "/.destack/workload/egress/@destack/vault/ingest"],
        [SPACE, SPACE, `${SERVICE}/spaces/${SPACE}/installations`],
        [SPACE, SPACE, `${SERVICE}/accounts/${ACCOUNT}/spaces`],
        undefined,
        [SPACE, SPACE, `${SERVICE}/store/stream`],
        undefined,
        undefined,
    ]);
});

test("route by installation origin", async () => {
    // address work--ada's notes through the relay, by a former name too, and at their own host
    const requests = [
        new Request("https://eu.destack.cloud/.destack/package/notes", {
            headers: { forwarded: 'host="notes--work--ada.destack.space";proto=https' },
        }),
        new Request("http://127.0.0.1:4332/board?view=week", {
            headers: { forwarded: 'host="notes--jobs--ada.destack.space:8443";proto=https' },
        }),
        new Request("https://notes--work--ada.destack.space/.destack/package/notes"),
        new Request("https://notes--home--grace.destack.space/.destack/package/notes"),
    ];
    const routed = await Promise.all(
        requests.map(async (request) => {
            const found = await SpaceRequest.of(request, ORIGINS);

            return found === undefined
                ? undefined
                : [found.space, found.request.url, found.moved?.url ?? null];
        }),
    );

    // find work--ada's space at the address its client asked for, and none for a space nowhere
    const notes = "https://notes--work--ada.destack.space/.destack/package/notes";
    expect(routed).toEqual([
        [SPACE, notes, null],
        [
            SPACE,
            "https://notes--jobs--ada.destack.space:8443/board?view=week",
            "https://notes--work--ada.destack.space:8443/board?view=week",
        ],
        [SPACE, notes, null],
        undefined,
    ]);
});

test("route nested requests", async () => {
    // address the space in each form a request names it
    const requests = [
        new Request(`${MOUNT}/accounts/${ACCOUNT}/spaces/${SPACE}/relationships`, {
            method: "POST",
            body: JSON.stringify({ requestId: "r" }),
        }),
        new Request(`${MOUNT}/store/stream`, {
            method: "POST",
            body: JSON.stringify({
                name: "chain",
                publication: "chain",
                scope: ACCOUNT,
                target: SPACE,
            }),
        }),
        new Request(`${MOUNT}/store/call`, {
            method: "POST",
            body: JSON.stringify({ scope: ACCOUNT, target: SPACE }),
        }),
        new Request(`https://eu.destack.cloud/spaces/${SPACE}${SERVICE}/store/stream`, {
            method: "POST",
            body: JSON.stringify({ name: "build", publication: "build", scope: "universe" }),
        }),
        new Request(
            `https://eu.destack.cloud/spaces/${SPACE}/installations/installation-01996ab0-0000-7000-8000-000000000004/.destack/journal`,
        ),
    ];
    const routed = await Promise.all(
        requests.map(async (request) => {
            const found = await SpaceRequest.of(request, ORIGINS);

            return found === undefined
                ? undefined
                : [found.space, new URL(found.request.url).pathname];
        }),
    );

    // find the space of each addressed request
    expect(routed).toEqual([
        [SPACE, `${SERVICE}/accounts/${ACCOUNT}/spaces/${SPACE}/relationships`],
        [SPACE, `${SERVICE}/store/stream`],
        undefined,
        [SPACE, `${SERVICE}/store/stream`],
        [
            SPACE,
            `/spaces/${SPACE}/installations/installation-01996ab0-0000-7000-8000-000000000004/.destack/journal`,
        ],
    ]);
});

test("route names", async () => {
    // serve work--ada here, route notes.example.com/blog to a route of another space, placed in us
    const ROUTED = "space-01996ab0-0000-7000-8000-000000000003";
    const ROUTE = "route-01996ab0-0000-7000-8000-000000000004";
    const names = {
        ...ORIGINS,
        locate: async (space: string) =>
            space === ROUTED ? "https://us.destack.cloud" : "https://eu.destack.cloud",
        route: async (host: string, path: string) =>
            host === "notes.example.com" && path.startsWith("/blog")
                ? { scope: ROUTED, id: schema.identifier("route").parse(ROUTE) }
                : undefined,
    };

    // read the space, the route and the URL of each name
    const named = await Promise.all(
        [
            "https://notes--work--ada.destack.space/",
            `https://s3--${SPACE}.destack.space/bucket-1/notes.txt`,
            "https://notes.example.com/blog/2026?page=2",
            "https://notes--other--ada.destack.space/",
            `https://s3--${ROUTED}.destack.space/bucket-1/notes.txt`,
            "https://notes.example.com/shop",
            "https://notes--jobs--ada.destack.space/board?view=week",
            "https://notes--work--lovelace.destack.space/",
            `https://eu.destack.cloud/spaces/${SPACE}/notes?view=week`,
            `https://eu.destack.cloud/spaces/${ROUTED}/notes?view=week`,
        ].map(async (url) => {
            const found = await SpaceRequest.host(new Request(url), names);

            return found === undefined
                ? undefined
                : [
                      found.space,
                      found.request.headers.get(ROUTE_HEADER),
                      ClientHead.restore(found.request)?.url ?? null,
                      found.moved ?? null,
                  ];
        }),
    );

    // move a former name and handle to the current origin, and a space served elsewhere to its machine
    expect(named).toEqual([
        [SPACE, null, null, null],
        [SPACE, null, null, null],
        [ROUTED, ROUTE, "https://notes.example.com/blog/2026?page=2", null],
        undefined,
        undefined,
        undefined,
        [
            SPACE,
            null,
            null,
            { kind: "renamed", url: "https://notes--work--ada.destack.space/board?view=week" },
        ],
        [SPACE, null, null, { kind: "renamed", url: "https://notes--work--ada.destack.space/" }],
        [SPACE, null, null, null],
        [
            ROUTED,
            null,
            null,
            {
                kind: "placed",
                url: `https://us.destack.cloud/spaces/${ROUTED}/notes?view=week`,
            },
        ],
    ]);

    // redirect a renamed request for good and a placed one for now, both keeping method and body
    const moved = [
        SpaceRequest.move({ kind: "renamed", url: "https://notes--work--ada.destack.space/" }),
        SpaceRequest.move({ kind: "placed", url: `https://us.destack.cloud/spaces/${ROUTED}/` }),
    ];
    expect(moved.map((response) => [response.status, response.headers.get("location")])).toEqual([
        [308, "https://notes--work--ada.destack.space/"],
        [307, `https://us.destack.cloud/spaces/${ROUTED}/`],
    ]);
});

test("drop client routing", async () => {
    const found = await SpaceRequest.of(
        new Request(`https://eu.destack.cloud/spaces/${SPACE}/notes`, {
            headers: {
                [ROUTE_HEADER]: "route-01996ab0-0000-7000-8000-000000000004",
                [CLIENT_HEAD_HEADER]: ClientHead.write(new Request("https://notes.example.com/")),
            },
        }),
        ORIGINS,
    );

    expect([
        found?.space,
        found?.request.headers.get(ROUTE_HEADER),
        found?.request.headers.get(CLIENT_HEAD_HEADER),
    ]).toEqual([SPACE, null, null]);
});

test("read the partition", async () => {
    // address the machine by header over a space's scoped path, by path alone, by body alone, and by none
    const notes = `/spaces/${SPACE}/notes`;
    const requests = [
        { request: post(notes, {}, { [PARTITION_HEADER]: MACHINE }), path: notes },
        { request: post(notes, {}), path: notes },
        { request: post("/store/describe", { scope: SPACE }), path: "/store/describe" },
        { request: post("/store/describe", {}), path: "/store/describe" },
    ];
    const partitions = await Promise.all(
        requests.map(({ request, path }) => PartitionRequest.of(request, path)),
    );

    // take the header over the path, and the body only without either
    expect(partitions).toEqual([MACHINE, SPACE, SPACE, undefined]);
});
