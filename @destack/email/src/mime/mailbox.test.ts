import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Header, Mailbox } from "./index.ts";

test.each([
    ["ada@example.org", [[undefined, "ada@example.org"]]],
    ["<ada@example.org>", [[undefined, "ada@example.org"]]],
    ["ada@example.org <ada@example.org>", [[undefined, "ada@example.org"]]],
    [
        'Ada Lovelace <ada@example.org>, "Hopper, Grace \\"G\\"" <grace@example.org>',
        [
            ["Ada Lovelace", "ada@example.org"],
            ['Hopper, Grace "G"', "grace@example.org"],
        ],
    ],
    ["=?utf-8?B?TcO8bGxlciwgSmFu?= <jan@example.org>", [["Müller, Jan", "jan@example.org"]]],
    ["=?iso-8859-1?Q?J=FCrg_M=2E?= (home) <j@example.org>", [["Jürg M.", "j@example.org"]]],
    ["Ann (at (work\\)) now) Lee <ann@example.org>", [["Ann Lee", "ann@example.org"]]],
    [
        "Team: ada@example.org, Bob <bob@example.org>;",
        [
            [undefined, "ada@example.org"],
            ["Bob", "bob@example.org"],
        ],
    ],
    ["Ada <ADA@Example.org>, nobody, <>", [["Ada", "ADA@Example.org"]]],
    ["undisclosed-recipients:;", []],
    ["", []],
])("read the mailboxes of %s", (value, expected) => {
    expect(Mailbox.list(value).map(({ name, address }) => [name, address])).toEqual(expected);
});

test.each(['"\\"', "(\\(", "=?utf-8?q?", "?= ", "a@"])(
    "read a header of 4 MB from a stranger in time, of %j",
    (piece) => {
        // repeat a start without an end
        const value = piece.repeat(Math.ceil((4 * 1024 * 1024) / piece.length));
        const { clock } = testHost();
        const startedAt = clock.now();
        Header.decodeWords(value);
        Mailbox.list(value);

        // expect one pass, as a quadratic reading would take minutes
        expect(clock.now() - startedAt).toBeLessThan(4000);
    },
);
