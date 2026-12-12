import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Button } from "../button/index.ts";
import {
    Section,
    SectionActions,
    SectionCount,
    SectionDescription,
    SectionHeader,
    SectionTitle,
} from "./section.tsx";

/** A section of a page: a titled count of sub-tasks, an add button and a description over them. */
export const sectionBreakdown = defineScenario({
    of: Section,
    name: "breakdown",
    description: t`A section with a title, a count, an add button and a description over its rows.`,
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
