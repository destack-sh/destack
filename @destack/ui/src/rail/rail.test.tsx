import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { Rail, RailContent, RailItem } from "./index.ts";

test("name each place and mark the shown one", () => {
    const { container } = render(() => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailItem aria-label="Home">H</RailItem>
                <RailItem aria-label="Tasks" active>
                    T
                </RailItem>
            </RailContent>
        </Rail>
    ));
    const places = [...container.querySelectorAll("nav [data-slot=rail-item]")].map((place) => [
        place.getAttribute("aria-label"),
        place.getAttribute("aria-current"),
    ]);

    expect(places).toEqual([
        ["Home", null],
        ["Tasks", "page"],
    ]);
});
