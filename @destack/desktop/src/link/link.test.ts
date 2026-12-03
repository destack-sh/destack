import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Profile } from "@destack/update/release";
import { Link } from "./link.ts";

/** The links of the stable desktop. */
const links = new Link("destack");

test("roundtrip deep links", () => {
    const hrefs = [
        "destack:@florian/personal/notes/home",
        "destack:@florian/personal/notes",
        "destack:@example/work-2/tasks/board/projects/42?filter=open&sort=due",
        "destack:@florian/personal/note-0199ab00-0000-7000-8000-000000000001?view=editor",
        "destack:@florian",
    ];
    const addresses = hrefs.map((href) => links.parse(href));

    // read each address after the scheme, and write the same link
    expect(addresses).toEqual(hrefs.map((href) => href.slice("destack:".length)));
    expect(addresses.map((address) => links.format(present(address, "an address")))).toEqual(hrefs);
});

test("ignore foreign links", () => {
    const hrefs = [
        "not a url",
        "https://notes--personal--florian/home",
        "destack-local:@florian/personal/notes",
        "destack://notes--personal--florian/home",
        "destack:@florian/personal/notes/home//evil.test",
        "destack:@florian/per sonal",
        "destack:",
    ];

    expect(hrefs.map((href) => links.parse(href))).toEqual(hrefs.map(() => undefined));
});

test("route each universe by its scheme", () => {
    // read and write local links only on the local universe
    const local = Link.of(new Profile("local"));
    const href = "destack-local:@florian/personal/notes/home";
    const address = local.parse(href);
    expect({
        scheme: local.scheme,
        written: address === undefined ? undefined : local.format(address),
        stable: local.parse("destack:@florian/personal/notes/home"),
    }).toEqual({ scheme: "destack-local", written: href, stable: undefined });
});

test("read a location's view", () => {
    // navigate from a space's origin and from a view's origin
    const space = new URL("http://personal--florian.localhost:7470/.destack/open");
    const notes = new URL("http://notes--personal--florian.localhost:7470/home");
    const navigations: readonly (readonly [URL, string])[] = [
        [space, "http://notes--personal--florian.localhost:7470/editor?token=code&target=x"],
        [notes, "http://tasks--personal--florian.localhost:7470/board"],
        [notes, "http://tasks--personal--florian.localhost:7470/"],
        [notes, "https://tasks--personal--florian.localhost:7470/board"],
        [notes, "http://tasks--personal--florian.localhost:9999/board"],
        [notes, "https://example.com/"],
    ];

    // read a view beside either origin, without the launch token
    expect(navigations.map(([origin, href]) => Link.beside(origin, new URL(href)))).toEqual([
        "@florian/personal/notes/editor?target=x",
        "@florian/personal/tasks/board",
        "@florian/personal/tasks",
        undefined,
        undefined,
        undefined,
    ]);
});

test("title views by installation and other addresses by themselves", () => {
    expect([
        Link.title("@florian/personal/notes/home"),
        Link.title("@florian/personal/TRK-214"),
        Link.title("@florian/personal/note-0199ab00-0000-7000-8000-000000000001"),
    ]).toEqual([
        "notes",
        "@florian/personal/TRK-214",
        "@florian/personal/note-0199ab00-0000-7000-8000-000000000001",
    ]);
});
