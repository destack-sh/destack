import { t } from "@destack/locale";
import { revision, type ObjectRow, type ObjectType } from "@destack/object";
import { comment } from "@destack/object";
import {
    createMemo,
    type JSX,
    LayoutCatalog,
    Show,
    useClient,
    useEnvironment,
    useLocale,
    useQuery,
} from "@destack/view";
import { Activity, ActivityComposer, ActivityTimeline } from "../activity/index.ts";
import { Section, SectionHeader, SectionTitle } from "../section/index.ts";

/** The properties of one object's activity. */
export interface ObjectActivityProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render one object's comments and changes, then a field to comment while it takes changes. */
export function ObjectActivity(properties: ObjectActivityProperties): JSX.Element {
    // follow the object's comments and change sessions, oldest first
    const locale = useLocale();
    const { clock } = useEnvironment();
    const client = useClient({ comment, revision });
    const id = createMemo(() => properties.row.id);
    const ofObject = () => ({ parent: { id: id() } });
    const comments = useQuery(() =>
        client.comment.findMany({ where: ofObject(), orderBy: { createdAt: "asc" } }),
    );
    const sessions = useQuery(() =>
        client.revision.findMany({ where: ofObject(), orderBy: { startedAt: "asc" } }),
    );

    // name and draw the changes of the type's properties, as its catalog reads them
    const catalog = createMemo(() => new LayoutCatalog(properties.object));

    // take comments where the type does, while the object takes changes
    const isCommentable = () =>
        properties.object.attaches(comment) &&
        !properties.object.lifecycle.isLocked(properties.row, clock.now());
    const send = (words: string) =>
        void client.comment.create({
            parent: {
                packageId: properties.object.package.id,
                type: properties.object.name,
                id: id(),
            },
            body: [{ text: words }],
        });

    return (
        <Section>
            <SectionHeader>
                <SectionTitle>{locale().render(t.context("title")`Activity`)}</SectionTitle>
            </SectionHeader>
            <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                <ActivityTimeline
                    object={properties.object}
                    comments={comments()}
                    sessions={sessions()}
                    properties={catalog().properties()}
                />
            </Activity>
            <Show when={isCommentable()}>
                <ActivityComposer onComment={send} />
            </Show>
        </Section>
    );
}
