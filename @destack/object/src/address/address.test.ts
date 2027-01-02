import { PackageId } from "@destack/package";
import { expect, test } from "@destack/test";
import { Address, type AddressParts, ObjectPermalink } from "./address.ts";

/** Accounts by handle and by identifier, and none for a relative address. */
const ACCOUNTS = ["florian", "account-01a14202-2800-73d4-b1dd-a15d68daf1fc", undefined];

/** Paths of every depth, of names, numbered identifiers, keys and typed identifiers. */
const PATHS = [
    [],
    ["work"],
    ["TRK-214"],
    ["tasks", "task-0199ab00-0000-7000-8000-000000000001"],
    ["work", "tasks", "list.backlog_2~"],
];

/** View states: none, one value, and values needing escapes. */
const STATES = [{}, { search: "ship" }, { search: "ship it & more", group: "list" }];

test("roundtrip every address", () => {
    // write each combination, leaving out a relative address without a path, which locates nothing
    const parts: AddressParts[] = ACCOUNTS.flatMap((account) =>
        PATHS.flatMap((path) =>
            account === undefined && path.length === 0
                ? []
                : STATES.map((state) => ({ account, path, state })),
        ),
    );
    const read = parts.map((each) => Address.parts(Address.of(each)));

    expect(read).toEqual(parts);
});

test("parse typed addresses", () => {
    // write absolute and relative addresses, and read malformed text
    const written = [
        Address.of({ account: "florian", path: [], state: {} }),
        Address.of({ account: "florian", path: ["work", "TRK-214"], state: { search: "ship it" } }),
        Address.of({ account: undefined, path: ["TRK-214"], state: {} }),
    ];
    const refused = [
        "",
        "@",
        "@florian/",
        "florian//work",
        "@flo rian",
        "/work",
        "@florian#top",
    ].map((text) => Address.safeParse(text).success);

    expect({ written, refused }).toEqual({
        written: ["@florian", "@florian/work/TRK-214?search=ship+it", "TRK-214"],
        refused: [false, false, false, false, false, false, false],
    });
});

test("roundtrip permalinks", () => {
    // write a page's permalink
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
        longer: ObjectPermalink.from(`${path}/more`),
        shorter: ObjectPermalink.from(path.slice(0, path.lastIndexOf("/"))),
    }).toEqual({
        path: `/object/${page.packageId}/page/${page.scope}/page-01`,
        read: page,
        longer: undefined,
        shorter: undefined,
    });
});
