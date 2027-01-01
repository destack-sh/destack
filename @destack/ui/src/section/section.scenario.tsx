import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Section,
    SectionActions,
    SectionCount,
    SectionDescription,
    SectionHeader,
    SectionTitle,
} from "./section.tsx";

/** A page section with a title, a count, an add button and a description. */
export const sectionBreakdown = defineScenario({
    of: Section,
    name: "breakdown",
    layout: "padded",
    render: (properties) => (
        <Section {...properties}>
            <SectionHeader>
                <SectionTitle>Breakdown</SectionTitle>
                <SectionCount>1/3</SectionCount>
                <SectionActions>
                    <Button variant="ghost" size="sm">
                        Add
                    </Button>
                </SectionActions>
                <SectionDescription>The steps left before the release.</SectionDescription>
            </SectionHeader>
            <p>Draft the outline</p>
            <p>Write the release notes</p>
            <p>Record the demo</p>
        </Section>
    ),
});

/** A section in a phone's width, with two actions of an icon and words. */
export const sectionNarrow = defineScenario({
    of: Section,
    name: "narrow",
    layout: "padded",
    render: (properties) => (
        <div style={{ width: "20rem" }}>
            <Section {...properties}>
                <SectionHeader>
                    <SectionTitle>Tasks</SectionTitle>
                    <SectionCount>1/3</SectionCount>
                    <SectionActions>
                        <Button variant="ghost" size="sm">
                            <Icon icon="list-filter" />
                            Filter
                        </Button>
                        <Button variant="ghost" size="sm">
                            <Icon icon="plus" />
                            New task
                        </Button>
                    </SectionActions>
                </SectionHeader>
                <p>Record the demo</p>
            </Section>
        </div>
    ),
});
