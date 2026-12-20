import { type Message, t } from "@destack/locale";
import { type Choice, type ObjectRow, type ObjectType, relationship } from "@destack/object";
import { schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useActions,
    useClient,
    useLocale,
    usePrincipals,
    useQuery,
} from "@destack/view";
import { ObjectAvatar, useObjectAppearance } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
} from "../combobox/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import {
    Popover,
    PopoverContent,
    PopoverDescription,
    PopoverHeader,
    PopoverTitle,
    PopoverTrigger,
} from "../popover/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import { Stack } from "../stack/index.ts";

/** The roles a share menu offers, highest first, as the shareable trait declares them. */
const ROLES = ["editor", "commenter", "viewer"] as const;

/** A role a share menu offers. */
type Role = (typeof ROLES)[number];

/** The words each role shows. */
const ROLE_TITLES: { readonly [Name in Role]: Message } = {
    editor: t.context("label")`Can edit`,
    commenter: t.context("label")`Can comment`,
    viewer: t.context("label")`Can view`,
};

/** A relationship the share menu lists: a subject related through a role. */
const SharedRelationship = schema.object({
    /** The relationship. */
    id: schema.string().min(1),
    /** The subject, subject set or wildcard. */
    subject: Subject,
    /** The role relation. */
    relation: schema.enum(ROLES),
});

/** A relationship the share menu lists. */
type SharedRelationship = schema.Infer<typeof SharedRelationship>;

/** The properties of an object's share menu. */
export interface ObjectShareProperties {
    /** The object's type, which takes the shareable trait through roles. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Render the Share button of a shareable object, which opens its share menu. */
export function ObjectShareButton(properties: ObjectShareProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={isShareable(properties.object)}>
            <Popover>
                <PopoverTrigger
                    render={(attributes) => <Button {...attributes} variant="ghost" size="sm" />}
                >
                    {locale().render(t.context("action")`Share`)}
                </PopoverTrigger>
                <ObjectShare object={properties.object} row={properties.row} />
            </Popover>
        </Show>
    );
}

/** Render an object's share menu: invite a person, and change or remove who has access. */
export function ObjectShare(properties: ObjectShareProperties): JSX.Element {
    // follow the object's relationships through roles
    const locale = useLocale();
    const actions = useActions();
    const client = useClient({ relationship });
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const rows = useQuery(() =>
        client.relationship.findMany({ where: { objectKey: ObjectReference.key(reference()) } }),
    );
    const relationships = createMemo(() =>
        rows()
            .filter((row) => ROLES.some((role) => role === row.relation))
            .map((row) => SharedRelationship.parse(row)),
    );

    // offer the principals who do not have access through the object yet
    const principals = createMemo(usePrincipals());
    const offered = () => {
        const keys = new Set(relationships().map((each) => Subject.key(each.subject)));

        return principals().filter((choice) => !keys.has(Subject.key(Subject.parse(choice.value))));
    };

    // keep the person and role an invitation takes
    const [chosen, setChosen] = createSignal<Choice | undefined>(undefined, { ownedWrite: true });
    const [role, setRole] = createSignal<Role>("editor", { ownedWrite: true });
    const chosenKey = () => {
        const person = chosen();

        return person === undefined ? undefined : choiceKey(person);
    };
    const [anchor, setAnchor] = createSignal<HTMLElement | null>(null, { ownedWrite: true });

    // grant or revoke as an action
    const run = async (method: string, given: Readonly<Record<string, unknown>>) => {
        await actions.run(properties.object.action(method), anchor(), {
            ...properties.object.target(properties.row),
            ...given,
        });
    };

    // invite the person chosen, then clear the choice
    const invite = async () => {
        // wait for a person
        const person = chosen();
        if (person === undefined) {
            return;
        }

        // grant the role chosen
        await run("grant", { relation: role(), subject: Subject.parse(person.value) });
        setChosen(undefined);
    };

    // change a role by granting the new one, then revoking the old
    const change = async (shared: SharedRelationship, next: Role) => {
        await run("grant", { relation: next, subject: shared.subject });
        await run("revoke", { relationshipId: shared.id });
    };

    return (
        <PopoverContent align="end" ref={setAnchor}>
            {/* Title */}
            <PopoverHeader>
                <PopoverTitle>{locale().render(t.context("title")`Share`)}</PopoverTitle>
                <PopoverDescription>
                    {locale().render(t.context("label")`Members of this space have access.`)}
                </PopoverDescription>
            </PopoverHeader>

            <Stack space="3">
                {/* Invite a person with a role */}
                <Cluster space="2">
                    <Combobox
                        value={chosenKey()}
                        onValueChange={(key) =>
                            setChosen(offered().find((choice) => choiceKey(choice) === key))
                        }
                    >
                        <ComboboxInput
                            aria-label={locale().render(t.context("label")`Person`)}
                            placeholder={locale().render(t.context("label")`Add people…`)}
                        />
                        <ComboboxContent>
                            <ComboboxEmpty>
                                {locale().render(t.context("title")`No people to add.`)}
                            </ComboboxEmpty>
                            <For each={offered()}>
                                {(choice) => (
                                    <ComboboxItem
                                        value={choiceKey(choice)}
                                        textValue={choice.title}
                                    >
                                        <ChoiceIcon choice={choice} />
                                        {choice.title}
                                    </ComboboxItem>
                                )}
                            </For>
                        </ComboboxContent>
                    </Combobox>
                    <RoleSelect value={role()} onValueChange={setRole} />
                    <Button
                        size="sm"
                        disabled={chosen() === undefined}
                        onClick={() => void invite()}
                    >
                        {locale().render(t.context("action")`Invite`)}
                    </Button>
                </Cluster>

                {/* Who has access through the object */}
                <For each={relationships()}>
                    {(shared) => (
                        <ObjectShareSubject
                            relationship={shared}
                            onRoleChange={(next) => void change(shared, next)}
                            onRemove={() => void run("revoke", { relationshipId: shared.id })}
                        />
                    )}
                </For>
            </Stack>
        </PopoverContent>
    );
}

/** Render one subject with access: its picture, title and role, and a button to remove it. */
function ObjectShareSubject(properties: {
    /** The relationship. */
    readonly relationship: SharedRelationship;
    /** Change the subject's role. */
    readonly onRoleChange: (role: Role) => void;
    /** Remove the subject's access. */
    readonly onRemove: () => void;
}): JSX.Element {
    // read the subject's title, a set or wildcard titled by what it is
    const locale = useLocale();
    const reference = () => ObjectReference.parse(properties.relationship.subject);
    const appearance = useObjectAppearance(reference);

    return (
        <Item size="sm">
            <ItemMedia>
                <ObjectAvatar reference={reference()} size="sm" />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>{appearance()?.title ?? ""}</ItemTitle>
                <ItemDescription>
                    {locale().render(ROLE_TITLES[properties.relationship.relation])}
                </ItemDescription>
            </ItemContent>
            <ItemActions>
                <RoleSelect
                    value={properties.relationship.relation}
                    onValueChange={properties.onRoleChange}
                />
                <Button variant="ghost" size="sm" onClick={properties.onRemove}>
                    {locale().render(t.context("action")`Remove`)}
                </Button>
            </ItemActions>
        </Item>
    );
}

/** Render a select of the roles a share menu offers. */
function RoleSelect(properties: {
    /** The role chosen. */
    readonly value: Role;
    /** Take the role a person chooses. */
    readonly onValueChange: (role: Role) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Select
            aria-label={locale().render(t.context("label")`Role`)}
            size="sm"
            value={properties.value}
            onValueChange={(value) => properties.onValueChange(schema.enum(ROLES).parse(value))}
        >
            <For each={ROLES}>
                {(each) => (
                    <SelectItem value={each}>{locale().render(ROLE_TITLES[each])}</SelectItem>
                )}
            </For>
        </Select>
    );
}

/** Report whether a type shares through roles, which a share menu offers. */
function isShareable(object: ObjectType): boolean {
    return Object.hasOwn(object.methods, "grant") && object.permissions.includes("manage");
}

/** Read the key of a principal a choice offers. */
function choiceKey(choice: Choice): string {
    return Subject.key(Subject.parse(choice.value));
}
