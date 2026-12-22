import type { Message } from "@destack/locale";
import { type FieldChoice, link, type ObjectType } from "@destack/object";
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

/** The kinds of link an object's text makes. */
const TEXT_KINDS: ReadonlySet<string> = new Set(["mention", "embed"]);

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

/** Follow an object's links both ways, the ones it holds first. */
export function useObjectLinks(object: Accessor<ObjectReference>): Accessor<readonly ObjectLink[]> {
    // follow the links the object holds and the links leading to it
    const client = useClient({ link });
    const outgoing = useQuery(() => client.link.findMany({ where: { parent: object() } }));
    const incoming = useQuery(() => client.link.findMany({ where: { target: object() } }));

    // read the types of the objects holding the links, whose kinds title them
    const holders = createMemo(() => [
        object(),
        ...incoming().map((each) => ObjectReference.parse(each.parent)),
    ]);
    const types = useObjectTypes(holders, () => object().scope);

    return () => [
        ...outgoing().map((each) => {
            const target = ObjectReference.parse(each.target);
            const { title } = kindOf(nth(types(), 0), each.kind);

            return {
                key: `out:${each.id}`,
                title: title ?? each.kind,
                reference: target,
                direct: directOf(each.kind, object(), target),
            };
        }),
        ...incoming().map((each, index) => {
            const parent = ObjectReference.parse(each.parent);
            const { title, inverse } = kindOf(nth(types(), index + 1), each.kind);

            return {
                key: `in:${each.id}`,
                title: inverse ?? title ?? each.kind,
                reference: parent,
                direct: directOf(each.kind, parent, object()),
            };
        }),
    ];
}

/** Find a kind of link on the type holding it, untitled where the type adds it no more. */
function kindOf(type: ObjectType, kind: string): FieldChoice {
    return type.kinds(link).find(({ value }) => value === kind) ?? { value: kind };
}

/** Read what removes a link a person made, none for one from text. */
function directOf(
    kind: string,
    parent: ObjectReference,
    target: ObjectReference,
): ObjectLink["direct"] {
    return TEXT_KINDS.has(kind) ? undefined : { parent, target, kind };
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
