import { expect, test } from "@destack/test";
import { createMemo, type JSX } from "@destack/view";
import { render } from "@destack/view/test";
import { AsyncBoundary } from "../boundary/index.ts";
import {
    PanelContent,
    PanelGroup,
    PanelGroupLabel,
    PanelMenu,
    PanelMenuButton,
    PanelMenuItem,
    PanelMenuSkeleton,
} from "./index.ts";

/** Render a listing: its title, then its objects once they load. */
function Listing(properties: {
    /** The title. */
    readonly title: string;
    /** What its objects show. */
    readonly objects: Promise<string>;
}): JSX.Element {
    const objects = createMemo(async () => await properties.objects);

    return (
        <>
            <AsyncBoundary fallback={null}>{properties.title}</AsyncBoundary>
            <AsyncBoundary fallback=" … ">{` ${objects()} `}</AsyncBoundary>
        </>
    );
}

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

test("show a listing once those above it show", async () => {
    // load the lower listing first
    const [tasks, projects] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    const { container } = render(() => (
        <PanelContent>
            <Listing title="Tasks" objects={tasks.promise} />
            <Listing title="Projects" objects={projects.promise} />
        </PanelContent>
    ));
    const shown = () => container.textContent;
    projects.resolve("Website");
    await projects.promise;
    await expect.poll(shown).toBe("Tasks … ");

    // show both once the upper one loads
    tasks.resolve("Invoice");
    await expect.poll(shown).toBe("Tasks Invoice Projects Website ");
});
