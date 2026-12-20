import { t } from "@destack/locale";
import { type ObjectRow, type ObjectType, update } from "@destack/object";
import { Hue } from "@destack/style";
import { type JSX, Show, useClient, useLocale, useQuery } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import {
    ActivityActor,
    ActivityCommentBody,
    ActivityLine,
    ActivityTime,
} from "../activity/index.ts";
import { Badge } from "../badge/index.ts";
import { Card, CardContent } from "../card/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    ObjectChip,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { Section, SectionActions, SectionHeader, SectionTitle } from "../section/index.ts";

/** The properties of an object's newest update. */
export interface ObjectUpdateProperties {
    /** The object's type, which attaches updates. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render an object's newest update: its health, author, time and note, and a way to post one. */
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
            {(row) => {
                // read the health as its field titles and colors it
                const health = () => update.fields.health.choice(row().health, locale());

                return (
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

                        {/* Health, author and time, then the note */}
                        <Card>
                            <CardContent>
                                <ActivityLine>
                                    <Badge variant="soft" color={Hue.parse(health().color)}>
                                        <ChoiceIcon choice={health()} />
                                        {health().title}
                                    </Badge>
                                    <ActivityActor>
                                        <ObjectChip reference={row().author}>
                                            <ObjectChipTrigger variant="plain">
                                                <ObjectChipTitle />
                                            </ObjectChipTrigger>
                                            <ObjectChipPreview />
                                        </ObjectChip>
                                    </ActivityActor>
                                    <ActivityTime>
                                        <RelativeTime value={row().createdAt} length="narrow" />
                                    </ActivityTime>
                                </ActivityLine>
                                <ActivityCommentBody body={row().body} />
                            </CardContent>
                        </Card>
                    </Section>
                );
            }}
        </Show>
    );
}
