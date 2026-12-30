import { defineScenario } from "@destack/scenario";
import { Emblem } from "../emblem/index.ts";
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
    of: Empty,
    name: "noNotebooks",
    render: () => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="notebook" look="bare" />
                </EmptyMedia>
                <EmptyTitle>No notebooks yet</EmptyTitle>
                <EmptyDescription>Notebooks keep related notes together.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
                <Button>Create a notebook</Button>
            </EmptyContent>
        </Empty>
    ),
});

/** A search that found nothing, with the action that clears it. */
export const emptySearchNoResults = defineScenario({
    of: Empty,
    name: "searchNoResults",
    render: () => (
        <Empty status="complete">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon="search" look="bare" />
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
