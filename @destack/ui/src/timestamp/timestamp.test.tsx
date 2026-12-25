import { Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { flush, LocaleContext } from "@destack/view";
import { render, testWorld } from "@destack/view/test";
import { Timestamp } from "./index.ts";

/** An hour, in milliseconds. */
const HOUR = 3_600_000;

test("move on with the day", async () => {
    const { simulation, tab } = testWorld();
    const value = tab.clock.now();
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of("en-GB", [], { timeZone: "UTC" })}>
            <Timestamp value={value} />
        </LocaleContext>
    ));
    const time = container.querySelector("time");
    const before = [container.textContent, time?.dateTime, time?.title];
    await simulation.jump(value + 24 * HOUR);
    flush();

    expect([before, container.textContent]).toEqual([
        ["00:00", "2026-10-01T00:00:00.000Z", "Thursday, 1 October 2026 at 00:00"],
        "Thu",
    ]);
});
