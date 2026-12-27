import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Button } from "../button/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select.tsx";

/** Show the new text of a chosen option. */
export const selectRename = defineScenario({
    of: Select,
    interaction: viewInteraction,
    name: "rename",
    parameters: {},
    render: () => <Sorting />,
    when: [
        {
            click: { role: "button", name: "Rename" },
            then: [{ text: { css: "[data-slot=select-value]" }, is: "Name" }],
        },
    ],
});

/** Render a choice whose option a button renames. */
function Sorting(): JSX.Element {
    const [title, setTitle] = createSignal("Title");

    return (
        <>
            <Select aria-label="Sort by" value="title" onValueChange={() => {}}>
                <SelectTrigger>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="edited">Last edited</SelectItem>
                    <SelectItem value="title">{title()}</SelectItem>
                </SelectContent>
            </Select>
            <Button onClick={() => setTitle("Name")}>Rename</Button>
        </>
    );
}
