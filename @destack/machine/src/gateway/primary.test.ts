import { PART_BYTES, PackageMount, ScopePath, SpaceMount } from "@destack/object";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import installationPackage from "@destack/installation/package";
import { expect, refusal, test } from "@destack/test";
import { ScopePrimary } from "./primary.ts";

/** A space another machine serves. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c1");

/** Where the page's calls come from. */
const ORIGIN = "https://tasks.test";

/** The machine serving the space. */
const MACHINE = "https://machine.test";

/** Forward requests to a primary, which answers where they went and how long they were. */
function open(home: ScopePrimary["home"]) {
    const stack = PackageVersion.of(installationPackage);
    const mount = `${SpaceMount.path(SPACE)}${PackageMount.path(stack.id)}`;
    const primary = new ScopePrimary(
        { scope: SPACE, package: stack, url: `${MACHINE}${mount}`, home },
        async (sent) =>
            Response.json({
                url: sent.url,
                length: (await sent.arrayBuffer()).byteLength,
                cookie: sent.headers.get("cookie"),
                forwarded: sent.headers.get("forwarded"),
            }),
    );
    const send = async (path: string, method: string, length: number) => {
        const url = new URL(`${ORIGIN}${ScopePath.of(SPACE)}${path}`);
        const headers = {
            cookie: "session",
            forwarded: 'for=192.0.2.43;host="tasks.test";proto=https',
        };
        const request =
            method === "GET"
                ? new Request(url.href, { headers })
                : new Request(url.href, { method, body: new Uint8Array(length), headers });
        const answer = await primary.forward(request, url);

        return schema.json().parse(await answer.json());
    };

    return { send, mount };
}

test("forward file parts whole", async () => {
    const { send, mount } = open({ kind: "space", origin: MACHINE });
    const below = PackageMount.path(installationPackage.id);

    expect({
        part: await send(`${below}/store/file/digest`, "PUT", PART_BYTES),
        read: await send(`${below}/store/file/a/b/c/d/0`, "GET", 0),
        longer: await refusal(send(`${below}/store/file/digest`, "PUT", PART_BYTES + 1)),
        call: await refusal(send(`${below}/installations`, "POST", PART_BYTES)),
    }).toEqual({
        part: {
            url: `${MACHINE}${mount}/store/file/digest`,
            length: PART_BYTES,
            cookie: null,
            forwarded: "for=192.0.2.43",
        },
        read: {
            url: `${MACHINE}${mount}/store/file/a/b/c/d/0`,
            length: 0,
            cookie: null,
            forwarded: "for=192.0.2.43",
        },
        longer: [
            "BAD_REQUEST",
            "BODY_SIZE_INVALID",
            `'a page's call' is invalid: exceeds ${PART_BYTES} bytes`,
        ],
        call: [
            "BAD_REQUEST",
            "BODY_SIZE_INVALID",
            "'a page's call' is invalid: exceeds 1048576 bytes",
        ],
    });
});

test("forward universe files only", async () => {
    const { send, mount } = open({ kind: "universe" });
    const below = PackageMount.path(installationPackage.id);
    const denied = [
        "NOT_FOUND",
        "SCOPE_PATH_NOT_FOUND",
        "scope path not found: a page must connect to the universe's primary at its store",
    ];

    expect({
        part: await send(`${below}/store/file/digest`, "PUT", PART_BYTES),
        beside: await refusal(send(`${below}/store/files`, "GET", 0)),
        call: await refusal(send(`${below}/installations`, "GET", 0)),
    }).toEqual({
        part: {
            url: `${MACHINE}${mount}/store/file/digest`,
            length: PART_BYTES,
            cookie: null,
            forwarded: "for=192.0.2.43",
        },
        beside: denied,
        call: denied,
    });
});
