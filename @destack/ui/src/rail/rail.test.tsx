import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Rail, RailContent, RailItem } from "./index.ts";

test("name, link and mark each place", () => {
    const { container } = render(() => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Home" href="/home">
                    H
                </RailItem>
                <RailItem aria-label="Tasks" active>
                    T
                </RailItem>
            </RailContent>
        </Rail>
    ));
    const places = [...container.querySelectorAll("nav [data-slot=rail-item]")].map((place) => [
        place.tagName,
        place.getAttribute("href"),
        place.getAttribute("aria-label"),
        place.getAttribute("aria-current"),
    ]);

    // link a place with an address, and mark the shown one
    expect(places).toEqual([
        ["A", "/home", "Home", null],
        ["BUTTON", null, "Tasks", "page"],
    ]);
});
