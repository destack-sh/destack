import { SeverityNumber } from "@destack/environment/line";
import { SimulatedClock } from "@destack/environment/simulation";
import { BrowserContext } from "@destack/environment/browser";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { LOG_PARAMETER } from "../declare/context.ts";
import { ViewPage } from "./page.ts";

test("print a development page's records to its console, a release page's to none", () => {
    // print the records of a development page at its address's level, and see none for a release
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

    // print the info record alone, and nothing of a release page
    expect([lines.mock.calls, ViewPage.log("2026.9.0", address)]).toEqual([
        [["12:04:31 INFO  destack.page.mount destack.view.name=notes"]],
        undefined,
    ]);
});
