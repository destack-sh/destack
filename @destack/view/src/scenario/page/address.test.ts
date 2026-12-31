import { expect, test } from "@destack/test";
import { ScenarioAddress } from "./address.ts";

/** The scenarios of a page, by name. */
const SCENARIOS = ["shell.open", "shell.find", "settings.open"];

/** The views of the page's package, by name. */
const VIEWS = ["shell", "settings", "command"];

/** Find the scenario of an address query. */
function scenario(query: string): string {
    return ScenarioAddress.scenario(new URL(`https://page.test/?${query}`), SCENARIOS, VIEWS);
}

test("find the scenario an address shows", () => {
    expect({
        named: scenario("name=shell.find&view=settings"),
        view: scenario("view=settings"),
        page: scenario(""),
    }).toEqual({
        named: "shell.find",
        view: "settings.bare",
        page: "shell.open",
    });
});

test("refuse a view the page lacks", () => {
    expect(() => scenario("view=nowhere")).toThrow(new TypeError("the page has no view 'nowhere'"));
});
