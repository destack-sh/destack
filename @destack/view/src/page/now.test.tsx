import { expect, test } from "@destack/test";
import { TEST_START } from "@destack/test/world";
import { flush } from "solid-js";
import { render, wait } from "../test/dom.ts";
import { useNow } from "./now.ts";

/** A day, in milliseconds. */
const DAY = 86_400_000;

/** Write the date at a time, in UTC. */
function dateAt(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

/** Render the date. */
function Today() {
    const now = useNow("day");

    return <p>{dateAt(now() ?? 0)}</p>;
}

test("change the date at midnight", async () => {
    // find the time left of the first day, in UTC
    const { container } = render(() => <Today />);
    const rest = DAY - (TEST_START % DAY);

    // read the date before midnight, at midnight and a day later
    const dates = [container.textContent];
    for (const time of [rest - 1, 1, DAY]) {
        await wait(time);
        flush();
        dates.push(container.textContent);
    }

    expect(dates).toEqual([
        dateAt(TEST_START),
        dateAt(TEST_START),
        dateAt(TEST_START + DAY),
        dateAt(TEST_START + 2 * DAY),
    ]);
});
