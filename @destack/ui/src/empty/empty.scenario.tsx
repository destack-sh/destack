import { defineScenario } from "@destack/scenario";
import { Icon } from "@destack/ui/icon";
import { Button } from "../button/index.ts";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "./empty.tsx";

/** A notebook list with no notebooks yet and the action that creates the first. */
export const emptyNoNotebooks = defineScenario({
    of: EmptyMedia,
    name: "noNotebooks",
    render: (properties) => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia {...properties}>
                    <Icon icon="notebook" />
                </EmptyMedia>
                <EmptyTitle>No notebooks yet</EmptyTitle>
                <EmptyDescription>Notebooks keep related notes together.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
                <Button>Create a notebook</Button>
            </EmptyContent>
        </Empty>
    ),
    when: [{ set: { variant: "icon" } }],
});

/** A search that found nothing, with the action that clears it. */
export const emptySearchNoResults = defineScenario({
    of: Empty,
    name: "searchNoResults",
    render: () => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <Icon icon="search" />
                </EmptyMedia>
                <EmptyTitle>No notes match</EmptyTitle>
                <EmptyDescription>Try another word, or clear the search.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
                <Button variant="outline">Clear the search</Button>
            </EmptyContent>
        </Empty>
    ),
});
