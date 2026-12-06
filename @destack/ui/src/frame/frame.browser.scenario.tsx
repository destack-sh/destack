import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { SidebarContent, SidebarInset } from "../sidebar/index.ts";
import { Frame, FrameHeader, FrameSidebar, FrameTitle } from "./frame.tsx";

/** The view the frame shows, titled Notes. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    component: async () => ({ default: () => null }),
});

/** An app's frame in its view's preview: the title atop its sidebar, and a screen's header. */
export const frameNotes = defineScenario({
    of: notes,
    interaction: viewInteraction,
    name: "notes",
    description: t`A frame with the view's title atop the sidebar and a screen beside it.`,
    layout: "fullscreen",
    render: () => (
        <Frame view={notes}>
            {/* Sidebar */}
            <FrameSidebar>
                <FrameTitle />
                <SidebarContent>
                    <p>Groceries</p>
                    <p>Reading list</p>
                </SidebarContent>
            </FrameSidebar>

            {/* Screen */}
            <SidebarInset>
                <FrameHeader>Groceries</FrameHeader>
                <p>Milk, bread, apples</p>
            </SidebarInset>
        </Frame>
    ),
    then: [
        { count: { text: "Milk, bread, apples" }, is: 1 },
        { count: { text: "Notes" }, is: 1 },
    ],
});
