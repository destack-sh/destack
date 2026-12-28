import { expect, onTestFinished, test } from "@destack/test";
import { inDocumentOrder } from "./index.ts";
import { observeDocumentOrder } from "./order.ts";

/** Append a list of named elements to the document, the last nested in the one before it. */
function listOf(names: readonly string[]): ReadonlyMap<string, Element> {
    // append an element per name
    const list = document.createElement("ul");
    document.body.append(list);
    onTestFinished(() => list.remove());

    return new Map(names.map((name) => [name, list.appendChild(document.createElement("li"))]));
}

test("order items by element", () => {
    // reverse, rotate and shuffle the items of a list, one element nested in another list
    const names = ["a", "b", "c", "d", "e", "f"];
    const elements = listOf(names);
    const nested = document.createElement("ol");
    elements.get("c")?.append(nested);
    const inner = nested.appendChild(document.createElement("li"));
    const of = (name: string) => (name === "inner" ? inner : elements.get(name));
    const orders = [
        ["f", "e", "d", "inner", "c", "b", "a"],
        ["f", "a", "b", "c", "inner", "d", "e"],
        ["d", "inner", "a", "f", "c", "b", "e"],
    ];

    expect(orders.map((order) => inDocumentOrder(order, of).join(" "))).toEqual(
        orders.map(() => "a b c inner d e f"),
    );
});

test("place items without elements", () => {
    // order two items without elements among three with, then items that stand in order
    const elements = listOf(["a", "b", "c"]);
    const items = ["c", "lost", "a", "b", "late"];
    const inOrder = ["a", "b", "c"];
    const of = (name: string) => elements.get(name);

    expect([inDocumentOrder(items, of), inDocumentOrder(inOrder, of) === inOrder]).toEqual([
        ["a", "b", "late", "c", "lost"],
        true,
    ]);
});

test("report a move past removed elements", async () => {
    // remove one of three elements, move another
    const elements = listOf(["a", "b", "c"]);
    const moves: string[] = [];
    const stop = observeDocumentOrder([...elements.values()], () => moves.push("move"));
    const [first, middle, last] = [...elements.values()];
    middle?.remove();
    await Promise.resolve();
    const removed = [...moves];
    if (first !== undefined && last !== undefined) {
        first.before(last);
    }
    await Promise.resolve();
    stop?.();

    // expect the move alone
    expect({ removed, moves }).toEqual({ removed: [], moves: ["move"] });
});
