import { nth, present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import {
    MachineAddress,
    InstallationOrigin,
    S3Origin,
    SpaceAddress,
    SpaceOrigin,
    UniverseOrigin,
} from "../src/address/index.ts";

/** The parent domains of the universe the names are read and written below. */
const DOMAINS = { space: "destack.space", machine: "destack.computer", site: "destack.sh" };

/** The universe the names answer in. */
const UNIVERSE = new UniverseOrigin("https://destack.app", DOMAINS);

test("read the machine address of a server name, and nothing for other shapes", () => {
    expect(
        [
            "macbook--flotothemoon.destack.computer",
            "a--macbook--flotothemoon.destack.computer",
            "macbook.flotothemoon.destack.computer",
            "macbook--.destack.computer",
            "-macbook--flotothemoon.destack.computer",
            "notes--personal--flotothemoon.destack.space",
        ].map((name) => MachineAddress.parse(name, DOMAINS.machine)),
    ).toEqual([
        { machine: "macbook", handle: "flotothemoon" },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

test("read and write the origins of views and branches, Home and the home space left out, and nothing for other hostnames", () => {
    const origins = [
        "notes--personal--florian.destack.space",
        "notes--feature-x---personal--florian.destack.space",
        "notes--personal--florian.localhost",
        "personal--florian.destack.space",
        "florian.destack.space",
        "a--notes--personal--florian.destack.space",
        "notes.personal.florian.destack.space",
        "notes--feature-x---.florian.destack.space",
        "notes--Personal--florian.destack.space",
        "notes--personal--florian.example.com",
    ].map((hostname) =>
        InstallationOrigin.parse(
            hostname,
            hostname.endsWith("localhost") ? "localhost" : "destack.space",
        ),
    );
    expect(origins).toEqual([
        { name: "notes", space: "personal", handle: "florian" },
        { name: "notes", branch: "feature-x", space: "personal", handle: "florian" },
        { name: "notes", space: "personal", handle: "florian" },
        { name: "home", space: "personal", handle: "florian" },
        { name: "home", space: "home", handle: "florian" },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);

    // write back the hostnames the origins were read from, a space's Home and the home space's left out
    const branched = present(origins[1], "the branch's origin");
    const local = present(origins[2], "the local origin");
    const front = present(origins[3], "the space's front");
    const home = present(origins[4], "the home space's front");
    expect([
        InstallationOrigin.format(branched, "destack.space"),
        InstallationOrigin.format(local, "localhost"),
        InstallationOrigin.format(front, "destack.space"),
        InstallationOrigin.format(home, "destack.space"),
    ]).toEqual([
        "notes--feature-x---personal--florian.destack.space",
        "notes--personal--florian.localhost",
        "personal--florian.destack.space",
        "florian.destack.space",
    ]);
});

test("write an installation origin's URL below the loopback domain on a loopback machine, else below the space domain", () => {
    const origin = { name: "home", space: "home", handle: "ada" };

    expect([
        UNIVERSE.installation(origin, "http://127.0.0.1:4102"),
        UNIVERSE.installation(origin, "https://eu-central--platform.destack.computer"),
    ]).toEqual(["http://ada.space.localhost:4102", "https://ada.destack.space"]);
});

test("read and write a space's S3 origin in one label, forwarded or not, and nothing for origins or deeper names", () => {
    const space = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000002");
    const host = S3Origin.format(space, DOMAINS.space);
    const forwarded = new Request("https://eu-central--platform.destack.computer/bucket-1", {
        headers: { forwarded: `host=${host};proto=https` },
    });

    // read the host back, through a front door's Forwarded header too, and refuse other shapes
    expect([
        host,
        S3Origin.parse(host, DOMAINS.space),
        S3Origin.of(forwarded, DOMAINS.space),
        S3Origin.of(
            new Request(`http://${S3Origin.format(space, "localhost")}:4102/`),
            "localhost",
        ),
        S3Origin.parse("notes--work--ada.destack.space", DOMAINS.space),
        S3Origin.parse(`bucket.${host}`, DOMAINS.space),
        S3Origin.parse("s3--work--ada.destack.space", DOMAINS.space),
        InstallationOrigin.parse(host, DOMAINS.space),
        SpaceOrigin.parse(host, DOMAINS.space),
    ]).toEqual([
        `s3--${space}.destack.space`,
        space,
        space,
        space,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

test("read and write the origins of spaces and branches under a domain, and nothing for installation origins or other hostnames", () => {
    const origins = [
        "personal--florian.destack.space",
        "feature-x---personal--florian.destack.space",
        "notes--personal--florian.destack.space",
        "feature-x---.florian.destack.space",
        "Personal--florian.destack.space",
        "personal--florian.example.com",
    ].map((hostname) => SpaceOrigin.parse(hostname, DOMAINS.space));
    expect(origins).toEqual([
        { space: "personal", handle: "florian" },
        { branch: "feature-x", space: "personal", handle: "florian" },
        undefined,
        undefined,
        undefined,
        undefined,
    ]);

    // write back the hostnames the origins were read from
    expect(
        origins.flatMap((origin) =>
            origin === undefined ? [] : [SpaceOrigin.format(origin, DOMAINS.space)],
        ),
    ).toEqual(["personal--florian.destack.space", "feature-x---personal--florian.destack.space"]);
});

test("fit the longest names in one DNS label each, and refuse longer names and names that would start a punycode label", () => {
    const longest = { name: "a".repeat(15), space: "b".repeat(20), handle: "c".repeat(24) };
    const machine = { machine: "d".repeat(37), handle: longest.handle };
    const hostname = InstallationOrigin.format(longest, DOMAINS.space);
    const server = MachineAddress.format(machine, DOMAINS.machine);

    // read back both 63-character labels and refuse one more character in any name
    expect([
        hostname.length - DOMAINS.space.length - 1,
        server.length - DOMAINS.machine.length - 1,
        InstallationOrigin.parse(hostname, DOMAINS.space),
        MachineAddress.parse(server, DOMAINS.machine),
        InstallationOrigin.parse(`a${hostname}`, DOMAINS.space),
        SpaceOrigin.parse(`b${longest.space}--florian.destack.space`, DOMAINS.space),
        SpaceOrigin.parse(`personal--c${longest.handle}.destack.space`, DOMAINS.space),
        MachineAddress.parse(`d${server}`, DOMAINS.machine),
        InstallationOrigin.parse("xn--personal--florian.destack.space", DOMAINS.space),
        SpaceOrigin.parse("xn--florian.destack.space", DOMAINS.space),
        MachineAddress.parse("xn--florian.destack.computer", DOMAINS.machine),
    ]).toEqual([
        63,
        63,
        longest,
        machine,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

test("write a branch's label readable while it fits 63 characters, else by the digest of what overflows, and read both back", () => {
    const fitting = { name: "notes", branch: "feature-x", space: "personal", handle: "florian" };
    const longest = {
        name: "a".repeat(15),
        branch: "b".repeat(20),
        space: "c".repeat(20),
        handle: "d".repeat(24),
    };
    const labels = [
        InstallationOrigin.format(fitting, DOMAINS.space),
        InstallationOrigin.format(longest, DOMAINS.space),
        SpaceOrigin.format(longest, DOMAINS.space),
    ];

    // leave the fitting branch readable, and digest the name and branch, or the branch alone, at the longest names
    const tail = `---${longest.space}--${longest.handle}.destack.space`;
    expect(labels).toEqual([
        "notes--feature-x---personal--florian.destack.space",
        `5446050461${tail}`,
        `f467d0bb11${tail}`,
    ]);

    // read the readable branch back whole, and the digests as the labels write them
    expect([
        InstallationOrigin.parse(nth(labels, 0), DOMAINS.space),
        InstallationOrigin.parse(nth(labels, 1), DOMAINS.space),
        SpaceOrigin.parse(nth(labels, 2), DOMAINS.space),
    ]).toEqual([
        fitting,
        { digest: "5446050461", space: longest.space, handle: longest.handle },
        { branch: "f467d0bb11", space: longest.space, handle: longest.handle },
    ]);
});

test("read space addresses as a handle and a space name, refusing other shapes, and write them back", () => {
    // accept a handle alone for a home and a handle with a space name at their longest, and refuse every other shape
    const longest = `@${"d".repeat(24)}/${"c".repeat(20)}`;
    const addresses = [
        "@florian",
        "@example/work-2",
        "@b-xn/xn-a",
        longest,
        "@a/h",
        "@a/hom",
        "@a/homes",
        "@a/xome",
        "@florian/home",
        "personal--florian",
        "@florian/notes/more",
        "@-florian",
        "@florian/Personal",
        `${longest}c`,
        `@d${longest.slice(1)}`,
        "@florian/",
        "florian/notes",
    ];
    expect(addresses.map((address) => SpaceAddress.safeParse(address).success)).toEqual([
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        false,
    ]);

    // read the origin of an address and write the address of the origin, a branch left out and the home by its handle
    const origin = SpaceAddress.origin("@example/work-2");
    expect([
        origin,
        SpaceAddress.of({ branch: "feature", ...origin }),
        SpaceAddress.of({ space: "home", handle: "example" }),
        SpaceAddress.origin("@example"),
    ]).toEqual([
        { space: "work-2", handle: "example" },
        "@example/work-2",
        "@example",
        { space: "home", handle: "example" },
    ]);
});
