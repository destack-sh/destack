import { Place } from "@destack/object";
import { For, type JSX, place, useClient, useQuery } from "@destack/view";
import { ActionMenuButton } from "../action/index.ts";
import { InspectorLinks } from "../inspector/index.ts";
import { Page, PageMain } from "../page/index.ts";
import { Section, SectionHeader, SectionTitle } from "../section/index.ts";
import { person } from "./person.ts";

/** Render each person of the space with their links. */
export default function People(): JSX.Element {
    const client = useClient({ person });
    const people = useQuery(() => client.person.findMany({ orderBy: { name: "asc" } }));

    return (
        <Page>
            <PageMain>
                <For each={people()} keyed={(each) => each.id}>
                    {(each) => (
                        <Section
                            aria-label={each().name}
                            ref={place(() =>
                                Place.current(person.reference(each().scope, each().id)),
                            )}
                        >
                            <SectionHeader>
                                <SectionTitle>{each().name}</SectionTitle>
                                <ActionMenuButton />
                            </SectionHeader>
                            <InspectorLinks
                                references={[person.reference(each().scope, each().id)]}
                            />
                        </Section>
                    )}
                </For>
            </PageMain>
        </Page>
    );
}
