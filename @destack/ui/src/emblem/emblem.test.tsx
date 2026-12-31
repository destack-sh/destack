import { afterEach, beforeEach, expect, test } from "@destack/test";
import { present } from "@destack/schema";
import { createMemo, createSignal, flush, Loading, Show } from "@destack/view";
import { render } from "@destack/view/test";
import { Empty, EmptyHeader, EmptyMedia } from "../empty/index.ts";
import { Rail, RailItem } from "../rail/index.ts";
import { Emblem } from "./index.ts";

/** The names of the parts moved so far. */
let moved: (string | null)[] = [];

/** The document's own animation methods. */
const own = Object.getOwnPropertyDescriptors(Element.prototype);

beforeEach(() => {
    // note each part that moves, as the test's document draws no animation
    moved = [];
    Object.assign(Element.prototype, {
        animate(this: Element) {
            moved.push(this.getAttribute("data-part"));
        },
        getAnimations: () => [],
    });
});

afterEach(() => {
    const { animate, getAnimations } = own;
    Object.defineProperties(Element.prototype, { animate, getAnimations });
});

test("move as its place opens and as something arrives", async () => {
    const [isOpen, setOpen] = createSignal(false);
    const [count, setCount] = createSignal(1);
    const { container } = render(() => (
        <Rail aria-label="Apps">
            <RailItem
                aria-label="Finance"
                color="brown"
                active={isOpen()}
                badge={{ count: count(), isUrgent: false }}
            >
                <Emblem icon="piggy-bank" />
            </RailItem>
        </Rail>
    ));
    await expect.poll(() => container.querySelectorAll("[data-part]").length).toBe(8);

    // rest, move for the place, a click and the arrival, then rest as both go
    const emblem = present(container.querySelector("[data-slot=emblem]"), "the emblem");
    const steps = [
        () => undefined,
        () => setOpen(true),
        () => emblem.dispatchEvent(new Event("click", { bubbles: true })),
        () => setCount(2),
        () => {
            setOpen(false);
            setCount(0);
        },
    ];
    const counts = steps.map((step) => {
        moved = [];
        step();
        flush();

        return moved.length;
    });
    expect(counts).toEqual([0, 8, 8, 8, 0]);
});

test("move on an empty state", async () => {
    const { container } = render(() => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="trash" look="bare" />
                </EmptyMedia>
            </EmptyHeader>
        </Empty>
    ));
    await expect.poll(() => container.querySelectorAll("[data-part]").length > 0).toBe(true);
    flush();

    // move each part and its shadow once
    const parts = [...container.querySelectorAll("[data-part]")];
    const names = parts.map((part) => part.getAttribute("data-part"));
    expect(moved).toEqual(names);

    // move them again under the pointer and by a click
    const emblem = present(container.querySelector("svg"), "the emblem");
    const answers = ["pointerenter", "click"].map((type) => {
        moved = [];
        emblem.dispatchEvent(new Event(type, { bubbles: type === "click" }));

        return moved;
    });
    expect(answers).toEqual([names, names]);
});

test("draw after another emblem loaded", async () => {
    // show an emblem in an update that waits, before the drawings loaded
    const answer = Promise.withResolvers<string>();
    const [isOpen, setOpen] = createSignal(false);
    const Page = () => {
        const title = createMemo(() => (isOpen() ? answer.promise : "Closed"));

        return (
            <>
                <p>{title()}</p>
                <Emblem icon="piggy-bank" />
                <Show when={isOpen()}>
                    <Emblem icon="trash" />
                </Show>
            </>
        );
    };
    const { container } = render(() => (
        <Loading fallback={null}>
            <Page />
        </Loading>
    ));
    const drawn = () =>
        [...container.querySelectorAll("svg")].map(
            (svg) => svg.querySelectorAll("[data-part]").length > 0,
        );
    flush();
    expect(drawn()).toEqual([false]);
    setOpen(true);
    flush();

    // expect both once the update lands after the first is drawn
    await expect.poll(drawn).toEqual([true]);
    expect(container.textContent).toBe("Closed");
    answer.resolve("Open");
    await expect.poll(() => container.textContent).toBe("Open");
    await expect.poll(drawn).toEqual([true, true]);
});
