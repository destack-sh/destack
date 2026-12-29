import { schema, nth, present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { InstallationOrigin, MachineOrigin, UniverseOrigin } from "./address.ts";
import {
    MachineAddress,
    ObjectPermalink,
    S3Origin,
    SpaceAddress,
    SpaceName,
    SpaceOrigin,
} from "./index.ts";
import { PackageId } from "@destack/package";

/** A machine's identifier. */
const MACHINE = schema.identifier("machine").parse("machine-01a0f4c2-c400-7425-abe7-d5f2cb80c824");

/** A universe at Destack's origin and domains. */
const UNIVERSE = new UniverseOrigin("https://universe.destack.app", {
    home: "destack.app",
    space: "destack.space",
    machine: "destack.computer",
    site: "destack.sh",
});

test("cover universe domains", () => {
    expect(
        [
            "destack.app",
            "*.destack.space",
            "relay-eu.destack.computer",
            "notes.example.com",
            "destack.app.example.com",
            "notdestack.app",
        ].map((hostname) => UNIVERSE.covers(hostname)),
    ).toEqual([true, true, true, false, false, false]);
});

test("write name URLs", () => {
    // address a local universe on a port, beside the one at Destack's origin
    const local = new UniverseOrigin("http://universe.destack.localhost:4100", {
        home: "destack.localhost",
        space: "space.localhost",
        machine: "computer.localhost",
        site: "site.localhost",
    });
    const home = { name: "home", space: "home", handle: "ada" };
    const space = { space: "home", handle: "ada" };

    expect({
        issuer: [UNIVERSE.issuer, local.issuer],
        page: [UNIVERSE.page("signIn").href, local.page("signIn").href],
        machine: [UNIVERSE.machine(MACHINE), local.machine(MACHINE)],
        installation: [
            UNIVERSE.installation(home, "https://eu-central--platform.destack.computer"),
            local.installation(home, "http://macbook--ada.computer.localhost:4100"),
            local.installation(home, "http://127.0.0.1:4101"),
        ],
        space: [
            UNIVERSE.space(space, "https://eu-central--platform.destack.computer"),
            local.space(space, "http://127.0.0.1:4101"),
        ],
        serves: [
            local.serves("http://universe.destack.localhost:4100/oauth/oauth2/token"),
            local.serves("http://universe.destack.localhost:4100/@ada/home.git"),
            local.serves("http://universe.destack.localhost:4100/.npm/universe-1/@ada%2fapp"),
            local.serves("http://universe.destack.localhost:4100/schemas/destack.json"),
            local.serves("http://universe.destack.localhost:4100/sign-in"),
            local.serves("http://ada.space.localhost:4100/oauth"),
        ],
        json: UniverseOrigin.of(UniverseOrigin.schema.parse(local.toJSON())),
    }).toEqual({
        issuer: [
            "https://universe.destack.app/oauth",
            "http://universe.destack.localhost:4100/oauth",
        ],
        page: ["https://destack.app/sign-in", "http://destack.localhost:4100/sign-in"],
        machine: [
            "https://machine-01a0f4c2-c400-7425-abe7-d5f2cb80c824.destack.computer",
            "http://machine-01a0f4c2-c400-7425-abe7-d5f2cb80c824.computer.localhost:4100",
        ],
        installation: [
            "https://home--home--ada.destack.space",
            "http://home--home--ada.space.localhost:4100",
            "http://home--home--ada.space.localhost:4101",
        ],
        space: ["https://ada.destack.space", "http://ada.space.localhost:4101"],
        serves: ["issuer", "link", "npm", "schema", undefined, undefined],
        json: local,
    });
});

test("read app and repository links", () => {
    expect(
        [
            "/@ada",
            "/@ada/",
            "/@ada/home/notes",
            "/@ada/home.git",
            "/@ada/home.git/info/refs",
            "/@ada/home.git/git-receive-pack",
            "/@ada/home",
            "/@ada/home/notes/edit",
            "/@ada/Home.git",
            "/ada",
            "/@A",
        ].map((path) => UniverseOrigin.link(path)),
    ).toEqual([
        undefined,
        undefined,
        { kind: "app", installation: { name: "notes", space: "home", handle: "ada" }, path: "" },
        { kind: "repository", handle: "ada", name: "home", path: "" },
        { kind: "repository", handle: "ada", name: "home", path: "/info/refs" },
        { kind: "repository", handle: "ada", name: "home", path: "/git-receive-pack" },
        undefined,
        {
            kind: "app",
            installation: { name: "notes", space: "home", handle: "ada" },
            path: "/edit",
        },
        undefined,
        undefined,
        undefined,
    ]);
});

test("roundtrip object permalinks", () => {
    // write a page's permalink, then read it and what the universe's path says it addresses
    const page = {
        packageId: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000aa"),
        type: "page",
        scope: "space-01996ab0-0000-7000-8000-0000000000ab",
        id: "page-01",
    };
    const path = ObjectPermalink.of(page);

    // refuse the path with a part more or less
    expect({
        path,
        read: ObjectPermalink.from(path),
        addressed: UniverseOrigin.path(path),
        longer: ObjectPermalink.from(`${path}/more`),
        shorter: ObjectPermalink.from(path.slice(0, path.lastIndexOf("/"))),
    }).toEqual({
        path: `/object/${page.packageId}/page/${page.scope}/page-01`,
        read: page,
        addressed: "object",
        longer: undefined,
        shorter: undefined,
    });
});

test("roundtrip space links", () => {
    // read back the app and path a space's link writes, the home's name included
    const object = "/home/object/destack-notes/note/space-01/note-01";
    for (const space of ["home", "work"]) {
        const link = SpaceAddress.link({ handle: "ada", space }, object);
        expect(UniverseOrigin.link(link)).toEqual({
            kind: "app",
            installation: { name: "home", space, handle: "ada" },
            path: "/object/destack-notes/note/space-01/note-01",
        });
    }
});

test("roundtrip machine origins", () => {
    const origin = new URL(UNIVERSE.machine(MACHINE)).hostname;

    expect([
        MachineOrigin.parse(origin, "destack.computer"),
        MachineOrigin.parse("macbook--ada.destack.computer", "destack.computer"),
        MachineOrigin.parse(origin, "destack.space"),
    ]).toEqual([MACHINE, undefined, undefined]);
});

test("tell installations apart", () => {
    // compare a notes page with the space's tasks, another space's, another port and a site that is no installation
    const page = new URL("http://notes--home--ada.localhost:4100/x");
    const others = [
        "http://tasks--home--ada.localhost:4100",
        "http://tasks--work--ada.localhost:4100",
        "http://tasks--home--ada.localhost:4200",
        "http://evil.example",
    ];

    expect(others.map((other) => InstallationOrigin.isSameSpace(page, new URL(other)))).toEqual([
        true,
        false,
        false,
        false,
    ]);
});

/** The parent domains of the universe the names are read and written below. */
const DOMAINS = {
    home: "destack.app",
    space: "destack.space",
    machine: "destack.computer",
    site: "destack.sh",
};

test("read machine addresses", () => {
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

test("roundtrip view and branch origins", () => {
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
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);

    // write back the hostnames the origins were read from
    const branched = present(origins[1], "the branch's origin");
    const local = present(origins[2], "the local origin");
    const home = { name: "home", space: "home", handle: "florian" };
    expect([
        InstallationOrigin.format(branched, "destack.space"),
        InstallationOrigin.format(local, "localhost"),
        InstallationOrigin.format(home, "destack.space"),
    ]).toEqual([
        "notes--feature-x---personal--florian.destack.space",
        "notes--personal--florian.localhost",
        "home--home--florian.destack.space",
    ]);
});

test("write installation origin URLs", () => {
    const origin = { name: "home", space: "home", handle: "ada" };

    expect([
        UNIVERSE.installation(origin, "http://127.0.0.1:4102"),
        UNIVERSE.installation(origin, "https://eu-central--platform.destack.computer"),
    ]).toEqual([
        "http://home--home--ada.space.localhost:4102",
        "https://home--home--ada.destack.space",
    ]);
});

test("roundtrip S3 origins", () => {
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

test("roundtrip space and branch origins", () => {
    const origins = [
        "personal--florian.destack.space",
        "feature-x---personal--florian.destack.space",
        "florian.destack.space",
        "notes--personal--florian.destack.space",
        "feature-x---.florian.destack.space",
        "Personal--florian.destack.space",
        "personal--florian.example.com",
    ].map((hostname) => SpaceOrigin.parse(hostname, DOMAINS.space));
    expect(origins).toEqual([
        { space: "personal", handle: "florian" },
        { branch: "feature-x", space: "personal", handle: "florian" },
        { space: "home", handle: "florian" },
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
    ).toEqual([
        "personal--florian.destack.space",
        "feature-x---personal--florian.destack.space",
        "florian.destack.space",
    ]);
});

test("fit names in one label", () => {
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

test("digest overlong branch labels", () => {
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

test("roundtrip space addresses", () => {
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

test("add a return to universe pages only", () => {
    // leave Home's grants page for four URLs
    const here = "https://florian.space.destack.app/home/settings/grants";
    const leave = (url: string) => UniverseOrigin.leave(url, "https://destack.app", here);

    // expect a return on universe pages only, replacing a given one
    expect({
        universe: leave("https://destack.app/grants?grant=grant-1"),
        replaced: leave("https://destack.app/sign-out?return=https%3A%2F%2Fevil.example%2F"),
        other: leave("https://example.com/docs?page=1"),
        lookalike: leave("https://destack.app.evil.example/grants?grant=grant-1"),
    }).toEqual({
        universe: `https://destack.app/grants?grant=grant-1&return=${encodeURIComponent(here)}`,
        replaced: `https://destack.app/sign-out?return=${encodeURIComponent(here)}`,
        other: "https://example.com/docs?page=1",
        lookalike: "https://destack.app.evil.example/grants?grant=grant-1",
    });
});

test("name a space after its title", () => {
    expect(
        ["Lisbon Trip!", "  Ada & Emil, planning the summer", "東京"].map((title) =>
            SpaceName.slug(title),
        ),
    ).toEqual(["lisbon-trip", "ada-emil-planning-th", ""]);
});
