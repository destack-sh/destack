import { type Message, t } from "@destack/locale";
import { link } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { type Accessor, For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { LinkListItemActions, ObjectLinkItem } from "./link-list.tsx";

/** The kinds of a link, as the field stores them. */
type LinkKind = "direct" | "mention" | "embed";

/** The title of a link from the object holding it, by kind. */
const OUTGOING_TITLES: { readonly [Kind in LinkKind]: Message } = {
    direct: t.context("option")`Related to`,
    mention: t.context("option")`Mentions`,
    embed: t.context("option")`Embeds`,
};

/** The title of a link from the object it leads to, by kind. */
const INCOMING_TITLES: { readonly [Kind in LinkKind]: Message } = {
    direct: t.context("option")`Related to`,
    mention: t.context("option")`Mentioned in`,
    embed: t.context("option")`Embedded in`,
};

/** One link as an object shows it: its title from that side and the object at the other end. */
export interface ObjectLink {
    /** The row's key. */
    readonly key: string;
    /** The link's kind, titled from this side, such as "Mentioned in". */
    readonly title: Message;
    /** The object at the other end. */
    readonly reference: ObjectReference;
    /** The link's ends and kind, which remove it, none for a link its text makes. */
    readonly direct:
        | { readonly parent: ObjectReference; readonly target: ObjectReference }
        | undefined;
}

/** Follow an object's links both ways, the ones it holds first. */
export function useObjectLinks(object: Accessor<ObjectReference>): Accessor<readonly ObjectLink[]> {
    // follow the links the object holds and the links leading to it
    const client = useClient({ link });
    const outgoing = useQuery(() => client.link.findMany({ where: { parent: object() } }));
    const incoming = useQuery(() => client.link.findMany({ where: { target: object() } }));

    return () => [
        ...outgoing().map((each) => {
            const target = ObjectReference.parse(each.target);

            return {
                key: `out:${each.id}`,
                title: OUTGOING_TITLES[each.kind],
                reference: target,
                direct: each.kind === "direct" ? { parent: object(), target } : undefined,
            };
        }),
        ...incoming().map((each) => {
            const parent = ObjectReference.parse(each.parent);

            return {
                key: `in:${each.id}`,
                title: INCOMING_TITLES[each.kind],
                reference: parent,
                direct: each.kind === "direct" ? { parent, target: object() } : undefined,
            };
        }),
    ];
}

/** The properties of an object's links as rows. */
export interface ObjectLinkItemsProperties {
    /** The links, as an object shows them. */
    readonly links: readonly ObjectLink[];
    /** Whether the object refuses changes, which leaves out removing. */
    readonly isLocked?: boolean;
}

/** Render an object's links as rows of a list of links, each direct one with a remove button. */
export function ObjectLinkItems(properties: ObjectLinkItemsProperties): JSX.Element {
    return (
        <For each={properties.links} keyed={(each) => each.key}>
            {(each) => (
                <ObjectLinkItem title={each().title} reference={each().reference}>
                    {/* Remove a direct link */}
                    <Show when={properties.isLocked !== true && each().direct}>
                        {(direct) => (
                            <LinkListItemActions>
                                <ActionButton
                                    action={link.action("unlink")}
                                    given={{ ...direct(), kind: "direct" }}
                                    icon="x"
                                    isIconOnly
                                    variant="ghost"
                                    size="sm"
                                />
                            </LinkListItemActions>
                        )}
                    </Show>
                </ObjectLinkItem>
            )}
        </For>
    );
}
