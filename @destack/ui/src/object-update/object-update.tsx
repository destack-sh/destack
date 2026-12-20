import { t } from "@destack/locale";
import { type ObjectRow, type ObjectType, update } from "@destack/object";
import { type JSX, Show, useClient, useLocale, useQuery } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { ActivityUpdateCard } from "../activity/index.ts";
import {
    Section,
    SectionActions,
    SectionDescription,
    SectionHeader,
    SectionTitle,
} from "../section/index.ts";

/** The properties of an object's newest update. */
export interface ObjectUpdateProperties {
    /** The object's type, which attaches updates. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's newest update, or that none came yet, and a way to post one. */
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
        <Section>
            {/* Title and posting */}
            <SectionHeader>
                <SectionTitle>{locale().render(t.context("title")`Latest update`)}</SectionTitle>
                <SectionActions>
                    <ActionButton
                        action={update.action("create", properties.object)}
                        icon="megaphone"
                        variant="ghost"
                        size="sm"
                    />
                </SectionActions>
            </SectionHeader>

            {/* Author, health and time, then the note, else that none came yet */}
            <Show
                when={newest()[0]}
                fallback={
                    <SectionDescription>
                        {locale().render(t.context("title")`No updates`)}
                    </SectionDescription>
                }
            >
                {(row) => <ActivityUpdateCard update={row()} />}
            </Show>
        </Section>
    );
}
