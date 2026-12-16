import { t } from "@destack/locale";
import { BacklinkVia } from "@destack/object/client";
import type { ObjectReference } from "@destack/sync";
import { For, type JSX, Loading, Show, useBacklinks, useLocale } from "@destack/view";
import { LinkList, ObjectLinkItem } from "../link-list/index.ts";
import { Section, SectionCount, SectionHeader, SectionTitle } from "../section/index.ts";

/** The properties of an object's backlinks. */
export interface ObjectBacklinksProperties {
    /** The object the backlinks point to. */
    readonly reference: ObjectReference;
}

/** Render the objects that link to or mention an object, nothing while there are none. */
export function ObjectBacklinks(properties: ObjectBacklinksProperties): JSX.Element {
    return (
        <Loading>
            <Backlinks {...properties} />
        </Loading>
    );
}

/** Render the backlinks once their first answer arrives. */
function Backlinks(properties: ObjectBacklinksProperties): JSX.Element {
    const locale = useLocale();
    const found = useBacklinks(() => properties.reference);

    return (
        <Show when={found()}>
            {(backlinks) => (
                <Show when={backlinks().total > 0}>
                    <Section>
                        {/* Title and count, open-ended past the scan bound */}
                        <SectionHeader>
                            <SectionTitle>
                                {locale().render(t.context("title")`Backlinks`)}
                            </SectionTitle>
                            <SectionCount>
                                {backlinks().isComplete
                                    ? locale().number(backlinks().total)
                                    : `${locale().number(backlinks().total)}+`}
                            </SectionCount>
                        </SectionHeader>

                        {/* Sources, titled by how they refer */}
                        <LinkList>
                            <For each={backlinks().backlinks}>
                                {(backlink) => (
                                    <ObjectLinkItem
                                        title={BacklinkVia.title(backlink.via)}
                                        reference={backlink.source.reference}
                                    />
                                )}
                            </For>
                        </LinkList>
                    </Section>
                </Show>
            )}
        </Show>
    );
}
