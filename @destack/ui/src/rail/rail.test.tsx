import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import {
    Rail,
    RailContent,
    RailGroup,
    RailGroupContent,
    RailGroupTrigger,
    RailItem,
} from "./index.ts";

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

test("count a group's places on its tile while closed only", () => {
    const { container } = render(() => (
        <Rail aria-label="Apps">
            <RailContent>
                <RailGroup isOpen={false} color="blue">
                    <RailGroupTrigger aria-label="Closed" count={4}>
                        C
                    </RailGroupTrigger>
                    <RailGroupContent />
                </RailGroup>
                <RailGroup isOpen color="green">
                    <RailGroupTrigger aria-label="Open" count={4}>
                        O
                    </RailGroupTrigger>
                    <RailGroupContent />
                </RailGroup>
            </RailContent>
        </Rail>
    ));
    const counts = [...container.querySelectorAll("[data-slot=rail-item]")].map((tile) => [
        tile.getAttribute("aria-label"),
        tile.querySelector("[data-slot=rail-count]")?.textContent ?? null,
    ]);

    // the open group leaves its count to its places
    expect(counts).toEqual([
        ["Closed", "4"],
        ["Open", null],
    ]);
});
