import { expect, test } from "@destack/test";
import { Random } from "../feed/test/random.ts";
import { type Broadcast, Page, PAGE_BYTES, type ResultChange, type RowChange } from "./page.ts";
import type { MutationOutcome } from "../call/call.ts";

/** The most bytes of one message, which hosts and tunnels take. */
const MESSAGE_BYTES = 1024 * 1024;

/** The texts of generated rows: one, two, three and four bytes a character, and escaped ones. */
const TEXTS = ["a", "ä", "€", "😀", '"', "\u0001"];

/** The log position of every page. */
const POSITION = { log: "log", epoch: "01996ab0-0000-7000-8000-000000000001", sequence: 7 };

/** The digest of a caller's access, as long as every digest. */
const ACCESS = `sha256:${"a".repeat(64)}`;

/** The mutations a page confirms, of a device that was long without a network. */
const MUTATIONS = Array.from({ length: 10_000 }, (_, index) =>
    `01996ab0-0000-7000-8000-${index}`.padEnd(36, "0"),
);

test("split pages into messages", () => {
    const random = new Random(1);
    for (let round = 0; round < 40; round += 1) {
        // fill a page with short and long items of each kind
        const text = () => random.pick(TEXTS).repeat(random.integer(random.pick([10, 40_000])));
        const list = <Item>(length: number, item: (index: number) => Item) =>
            Array.from({ length: random.integer(length) }, (_, index) => item(index));
        const page: Page = {
            reset: random.chance(0.5),
            complete: random.chance(0.5),
            changes: list(60, (index) => insert(`${index}`, text())),
            results: list(20, () => group(text())),
            broadcasts: list(20, (): Broadcast => ({ topic: "note", event: { text: text() } })),
            outcomes: list(20, (index): MutationOutcome => ({
                id: `${index}`,
                outcome: { value: [text()] },
            })),
            position: POSITION,
            access: ACCESS,
            mutations: MUTATIONS,
        };

        // fit every page into a message
        const pages = Array.from(Page.split(page));
        const sizes = pages.map((each) => Buffer.byteLength(JSON.stringify(each)));
        expect(sizes.filter((size) => size > MESSAGE_BYTES)).toEqual([]);

        // send every item in order, reset with the first page, and complete with the last
        const rest = pages.slice(1);
        expect({
            changes: pages.flatMap((each) => each.changes),
            results: pages.flatMap((each) => each.results ?? []),
            broadcasts: pages.flatMap((each) => each.broadcasts ?? []),
            outcomes: pages.flatMap((each) => each.outcomes ?? []),
            resets: pages.map((each) => each.reset),
            completes: pages.map((each) => each.complete),
            access: pages.map((each) => each.access),
            mutations: pages.flatMap((each) => each.mutations ?? []),
        }).toEqual({
            changes: page.changes,
            results: page.results,
            broadcasts: page.broadcasts,
            outcomes: page.outcomes,
            resets: [page.reset, ...rest.map(() => false)],
            completes: [...rest.map(() => false), page.complete],
            access: [...rest.map(() => undefined), ACCESS],
            mutations: MUTATIONS,
        });
    }
});

test("send a change over the limit alone", () => {
    const changes = [insert("1", "a"), insert("2", "a".repeat(PAGE_BYTES)), insert("3", "a")];
    const page: Page = { reset: true, complete: true, changes, position: POSITION };

    expect(Array.from(Page.split(page)).map((each) => each.changes)).toEqual(
        changes.map((change) => [change]),
    );
});

/** Insert a note with a title. */
function insert(id: string, title: string): RowChange {
    return { table: "note", operation: "insert", row: { id, title, rank: 1.5, isOpen: true } };
}

/** Count the rows of a group by its title. */
function group(title: string): ResultChange {
    return { query: "titles", group: { title }, values: { count: 1 }, rows: 1 };
}
