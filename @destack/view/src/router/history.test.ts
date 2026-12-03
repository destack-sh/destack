import { expect, test } from "@destack/test";
import { TelemetryScope } from "@destack/telemetry";
import { testWorld } from "../test/browser.ts";
import { frame } from "../test/dom.ts";
import { navigationHistory } from "./history.ts";

test("span a move to the frame painting it", async () => {
    // move a router's history on a page spanning its moves
    const { simulation, tab } = testWorld();
    const scope = TelemetryScope.of(import.meta.destack.package, tab.telemetry);
    const history = navigationHistory(tab.navigation, { scope, display: tab.display });
    history.set({ value: "/boards/1?view=list" });
    const spanned = () =>
        simulation.telemetry.spans
            .filter((span) => span.name === "destack.view.navigate")
            .map((span) => span.attributes["url.path"]);

    // expect the span open until the next frame paints, then one ended with the path alone
    const before = spanned();
    await frame();
    expect({ before, after: spanned() }).toEqual({ before: [], after: ["/boards/1"] });
});
