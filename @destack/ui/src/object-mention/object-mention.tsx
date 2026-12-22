import { argument, t } from "@destack/locale";
import { principal, Role } from "@destack/access";
import { Search } from "@destack/db";
import { Choice, type ObjectType, relationship } from "@destack/object";
import { JsonValue, present } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import {
    type Accessor,
    createMemo,
    createSignal,
    For,
    type JSX,
    mapArray,
    Show,
    useActions,
    useLocale,
    useObjectAppearance,
    usePrincipals,
    useSubjects,
    useSearch,
    useClient,
    useQuery,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { useToast } from "../toast/index.ts";
import {
    TextEditorMenu,
    TextEditorMenuItem,
    TextEditorMenuItemDescription,
    TextEditorMenuItemTitle,
} from "../text-editor/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";
import { LineText } from "../line-text/index.ts";

/** The most objects an @ offers, a short list's height. */
export const MENTIONS = 8;

/** The most objects an @ searches, as those only naming it in their text drop out. */
const SEARCHED = 5 * MENTIONS;

/** Render the people and objects an @ finds. */
export function ObjectMentionMenu(properties: {
    /** The text's object type. */
    readonly object: ObjectType;
    /** The text's object scope. */
    readonly scope: string;
    /** The identifier of the text's object, never offered. */
    readonly id: string;
}): JSX.Element {
    // read whom to offer only while the menu is open
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    return (
        <TextEditorMenu
            trigger="@"
            aria-label={locale().render(t.context("title")`Mentions`)}
            onSearch={setSearch}
        >
            {/* Choices, once a search opens */}
            <Show when={search() !== undefined}>
                <ObjectMentionChoices {...properties} search={search} />
            </Show>
        </TextEditorMenu>
    );
}

/** Render the people, agents, groups and objects a mention's search finds. */
function ObjectMentionChoices(properties: {
    /** The text's object type. */
    readonly object: ObjectType;
    /** The text's object scope. */
    readonly scope: string;
    /** The identifier of the text's object, never offered. */
    readonly id: string;
    /** The search text. */
    readonly search: Accessor<string | undefined>;
}): JSX.Element {
    // list the people of the person's spaces
    const locale = useLocale();
    const { search } = properties;
    const principals = usePrincipals();
    const members = createMemo(principals);

    // read who reads this object
    const readers = useSubjects(
        () => properties.object.reference(properties.scope, properties.id),
        () => "read",
    );

    // find the people and agents outside the spaces
    const missing = createMemo(() => {
        const keys = new Set(
            members().map((choice) => ObjectReference.key(Subject.parse(choice.value))),
        );
        const kinds = new Set<string>([principal.user.name, principal.agent.name]);

        return readers().filter(
            (reader) => kinds.has(reader.type) && !keys.has(ObjectReference.key(reader)),
        );
    });

    // title each through its appearance
    const outside = mapArray(
        missing,
        (reader) => ({ reader, appearance: useObjectAppearance(reader) }),
        { keyed: (reader: ObjectReference) => ObjectReference.key(reader) },
    );
    const everyone = createMemo(() => [
        ...members(),
        ...outside().flatMap(({ reader, appearance }) => {
            const shown = appearance();

            return shown === undefined ? [] : [Choice.object(reader(), shown)];
        }),
    ]);
    const readerKeys = createMemo(
        () => new Set(readers().map((each) => ObjectReference.key(each))),
    );
    const isReader = (choice: Choice) => {
        // count groups as readers
        const subject = Subject.parse(choice.value);

        return subject.relation !== undefined || readerKeys().has(ObjectReference.key(subject));
    };

    // offer to share
    const actions = useActions();
    const toaster = useToast();
    const client = useClient({ relationship });
    const isSharer = useQuery(() =>
        client.relationship.check({
            object: properties.object.reference(properties.scope, properties.id),
            permission: present(
                properties.object.policy.definition.grantedBy,
                `the sharing permission of ${properties.object.name}`,
            ),
        }),
    );
    const offer = (choice: Choice) => {
        // name the person without access
        const subject = Subject.parse(choice.value);
        const title = locale().render(t.context("title")`${argument("name")} cannot see this`, {
            name: choice.title,
        });

        // grant the viewer role on the object
        const object = properties.object.reference(properties.scope, properties.id);
        const role = Role.VIEWER;
        const share = () =>
            actions.start(
                relationship.action("create"),
                null,
                JsonValue.object({ object, role, subject }),
            );
        const isShared = properties.object.roles !== undefined && isSharer();
        toaster.info(
            title,
            isShared
                ? { action: { label: locale().render(t.context("action")`Share`), onClick: share } }
                : {},
        );
    };

    // match principals of one type by title
    const matching = (kind: string) => {
        const typed = search();
        const text = Search.of(typed ?? "");

        return typed === undefined
            ? []
            : everyone()
                  .filter((choice) => Subject.parse(choice.value).type === kind)
                  .filter((choice) => text.isIn([choice.title]))
                  .slice(0, MENTIONS);
    };

    // list people, then agents, then groups
    const sections = () => [
        {
            title: locale().render(t.context("title")`People`),
            choices: matching(principal.user.name),
        },
        {
            title: locale().render(t.context("title")`Agents`),
            choices: matching(principal.agent.name),
        },
        {
            title: locale().render(t.context("title")`Groups`),
            choices: matching(principal.group.name),
        },
    ];

    // group the objects found by title or key by type, as a match in their text names none of them
    const found = useSearch(search, { limit: SEARCHED });
    const objects = () => {
        const text = Search.of(search() ?? "");
        const named = (found.choices() ?? []).filter(
            (choice) =>
                Subject.parse(choice.value).id !== properties.id &&
                text.isIn([choice.title, choice.identifier ?? ""]),
        );

        return Map.groupBy(named.slice(0, MENTIONS), (choice) =>
            ObjectTypeReference.key(Subject.parse(choice.value)),
        );
    };

    return (
        <>
            {/* People, agents and groups */}
            <For each={sections().filter((section) => section.choices.length > 0)}>
                {(section) => (
                    <ListBoxGroup>
                        <ListBoxGroupLabel>{section.title}</ListBoxGroupLabel>
                        <For each={section.choices}>
                            {(choice) => (
                                <ObjectTextMention
                                    choice={choice}
                                    isReader={isReader(choice)}
                                    onChoose={() => {
                                        // offer to share
                                        if (!isReader(choice)) {
                                            offer(choice);
                                        }
                                    }}
                                />
                            )}
                        </For>
                    </ListBoxGroup>
                )}
            </For>

            {/* Objects by type */}
            <For each={[...objects()]}>
                {([, choices]) => (
                    <ListBoxGroup>
                        <ListBoxGroupLabel>{choices[0]?.typePlural}</ListBoxGroupLabel>
                        <For each={choices}>
                            {(choice) => <ObjectTextMention choice={choice} isReader />}
                        </For>
                    </ListBoxGroup>
                )}
            </For>
        </>
    );
}

/** Render one @ menu item. */
function ObjectTextMention(properties: {
    /** The person or object. */
    readonly choice: Choice;
    /** Whether the principal reads the text's object. */
    readonly isReader: boolean;
    /** Run after the mention is in the text. */
    readonly onChoose?: () => void;
}): JSX.Element {
    const choice = () => properties.choice;
    const locale = useLocale();

    return (
        <TextEditorMenuItem
            onSelect={(menu) => {
                menu.choose(Mention.node(Subject.parse(choice().value)));
                properties.onChoose?.();
            }}
            textValue={choice().title}
        >
            <ChoiceIcon choice={choice()} />
            <TextEditorMenuItemTitle>
                <LineText text={choice().title} />
            </TextEditorMenuItemTitle>
            <TextEditorMenuItemDescription>
                {properties.isReader
                    ? choice().identifier
                    : locale().render(t.context("label")`No access`)}
            </TextEditorMenuItemDescription>
        </TextEditorMenuItem>
    );
}
