import type { Message } from "@destack/locale";
import { type FieldChoice, file, link, type ObjectType } from "@destack/object";
import { nth } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createMemo,
    For,
    type JSX,
    Show,
    useClient,
    useObjectTypes,
    useQuery,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { LinkListItemActions, ObjectLinkItem } from "./link-list.tsx";

/** One link as an object shows it: its title from that side and the object at the other end. */
export interface ObjectLink {
    /** The row's key. */
    readonly key: string;
    /** The link's kind, titled from this side, such as "Mentioned in". */
    readonly title: Message | string;
    /** The object at the other end. */
    readonly reference: ObjectReference;
    /** The link's ends and kind, which remove it, none for a link its text makes. */
    readonly direct:
        | {
              readonly parent: ObjectReference;
              readonly target: ObjectReference;
              readonly kind: string;
          }
        | undefined;
}

/** Follow an object's links both ways, the ones it holds first, each kind to an object once. */
export function useObjectLinks(object: Accessor<ObjectReference>): Accessor<readonly ObjectLink[]> {
    // follow the links the object holds and the links leading to it
    const client = useClient({ link });
    const rows = useQuery(() => client.link.findMany({ where: { parent: object() } }));
    const incoming = useQuery(() => client.link.findMany({ where: { target: object() } }));

    // leave out the files the object's text shows, as its files list them
    const outgoing = createMemo(() =>
        rows().filter(
            ({ kind, target }) =>
                kind !== "embed" || ObjectReference.parse(target).type !== file.name,
        ),
    );

    // read the types of the objects holding the links, whose kinds title them
    const holders = createMemo(() => [
        object(),
        ...incoming().map((each) => ObjectReference.parse(each.parent)),
    ]);
    const types = useObjectTypes(holders, () => object().scope);

    return () => {
        const links = [
            ...outgoing().map((each) => {
                const target = ObjectReference.parse(each.target);
                const { title } = kindOf(nth(types(), 0), each.kind);

                return {
                    key: `out:${each.kind}:${ObjectReference.key(target)}`,
                    title: title ?? each.kind,
                    reference: target,
                    direct:
                        each.field === null
                            ? { parent: object(), target, kind: each.kind }
                            : undefined,
                };
            }),
            ...incoming().map((each, index) => {
                const parent = ObjectReference.parse(each.parent);
                const { title, inverse } = kindOf(nth(types(), index + 1), each.kind);

                return {
                    key: `in:${each.kind}:${ObjectReference.key(parent)}`,
                    title: inverse ?? title ?? each.kind,
                    reference: parent,
                    direct:
                        each.field === null
                            ? { parent, target: object(), kind: each.kind }
                            : undefined,
                };
            }),
        ];

        // join the links several texts of an object make
        const joined = Map.groupBy(links, ({ key }) => key);

        return [...joined.values()].map(
            (same) => same.find(({ direct }) => direct !== undefined) ?? nth(same, 0),
        );
    };
}

/** Find a kind of link on the type holding it, untitled where the type adds it no more. */
function kindOf(type: ObjectType, kind: string): FieldChoice {
    return type.kinds(link).find(({ value }) => value === kind) ?? { value: kind };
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
                                    given={{ ...direct() }}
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
