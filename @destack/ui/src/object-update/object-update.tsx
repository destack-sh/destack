import { t } from "@destack/locale";
import { type ObjectRow, type ObjectType, update } from "@destack/object";
import { type JSX, Show, useClient, useLocale, useQuery } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { ActivityUpdateCard } from "../activity/index.ts";
import { Section, SectionActions, SectionHeader, SectionTitle } from "../section/index.ts";

/** The properties of an object's newest update. */
export interface ObjectUpdateProperties {
    /** The object's type, which attaches updates. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's newest update: its author, time, health and note, and a way to post one. */
export function ObjectUpdate(properties: ObjectUpdateProperties): JSX.Element {
    // follow the object's newest update, its key breaking ties as the health rollup does
    const locale = useLocale();
    const client = useClient({ update });
    const newest = useQuery(() =>
        client.update.findMany({
            where: {
                parent: {
                    packageId: properties.object.package.id,
                    type: properties.object.name,
                    id: properties.row.id,
                },
            },
            orderBy: { createdAt: "desc", id: "desc" },
            limit: 1,
        }),
    );

    return (
        <Show when={newest()[0]}>
            {(row) => (
                <Section>
                    {/* Title and posting */}
                    <SectionHeader>
                        <SectionTitle>
                            {locale().render(t.context("title")`Latest update`)}
                        </SectionTitle>
                        <SectionActions>
                            <ActionButton
                                action={update.action("create", properties.object)}
                                icon="megaphone"
                                variant="ghost"
                                size="sm"
                            />
                        </SectionActions>
                    </SectionHeader>

                    {/* Author and time, health, then the note */}
                    <ActivityUpdateCard update={row()} />
                </Section>
            )}
        </Show>
    );
}
