import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import {
    PanelContent,
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuButton,
    PanelMenuItem,
    PanelMenuSkeleton,
} from "./index.ts";

test("render links or buttons in a labelled group", () => {
    const { container } = render(() => (
        <PanelContent>
            <PanelGroup>
                <PanelGroupLabel>Notebooks</PanelGroupLabel>
                <PanelMenu>
                    <PanelMenuItem>
                        <PanelMenuButton href="/trips" active>
                            Trips
                        </PanelMenuButton>
                    </PanelMenuItem>
                    <PanelMenuItem>
                        <PanelMenuButton>New notebook</PanelMenuButton>
                    </PanelMenuItem>
                </PanelMenu>
            </PanelGroup>
        </PanelContent>
    ));

    // the active entry links to its page, the other is a button
    const buttons = [...container.querySelectorAll("[data-slot=panel-menu-button]")].map((button) =>
        [
            button.tagName,
            button.getAttribute("aria-current"),
            button.hasAttribute("data-active"),
        ].join(" "),
    );
    expect(buttons).toEqual(["A page true", "BUTTON  false"]);

    // the group is named by its label
    const group = container.querySelector("[data-slot=panel-group]");
    const label = container.querySelector("[data-slot=panel-group-label]");
    expect(group?.getAttribute("aria-labelledby")).toBe(label?.id);
});

test("show loading rows with an icon and a line", () => {
    const { container } = render(() => (
        <>
            <PanelMenuSkeleton />
            <PanelMenuSkeleton />
        </>
    ));
    expect(
        [...container.querySelectorAll("[data-slot=panel-menu-skeleton]")].map(
            (row) => row.querySelectorAll("[data-slot=skeleton]").length,
        ),
    ).toEqual([2, 2]);
});
