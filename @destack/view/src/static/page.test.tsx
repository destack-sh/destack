import { SeverityNumber } from "@destack/environment/line";
import { SimulatedClock } from "@destack/environment/simulation";
import { BrowserContext } from "@destack/environment/browser";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { LOG_PARAMETER } from "../declare/context.ts";
import { ViewPage } from "./page.ts";

test("print page records to the console at the address's level", () => {
    // log a development page at its address's level
    const lines = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => lines.mockRestore());
    const address = new URL(`https://notes.example.com/notes?${LOG_PARAMETER}=info`);
    const local = present(ViewPage.log("2026.9.1-dev", address), "the development page's log");
    const telemetry = local.telemetry(new SimulatedClock(0), new BrowserContext());
    const logger = telemetry.loggers.getLogger("@example/notes");

    // emit an info record and a debug record below the level
    const time = Date.UTC(2026, 10, 18, 12, 4, 31);
    for (const severityNumber of [SeverityNumber.INFO, SeverityNumber.DEBUG]) {
        logger.emit({
            eventName: "destack.page.mount",
            timestamp: time,
            severityNumber,
            attributes: { "destack.view.name": "notes" },
        });
    }

    // print the info record alone, and a release page only when its address asks
    const quiet = new URL("https://notes.example.com/notes");
    expect([
        lines.mock.calls,
        ViewPage.log("2026.9.0", quiet),
        ViewPage.log("2026.9.0", address) === undefined,
    ]).toEqual([
        [["12:04:31.000 INFO  destack.page.mount destack.view.name=notes"]],
        undefined,
        false,
    ]);
});
