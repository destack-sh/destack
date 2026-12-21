import { argument, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Search } from "@destack/db";
import { type Choice, type ObjectType, relationship } from "@destack/object";
import { JsonValue } from "@destack/schema";
import { Mention } from "@destack/object/markdown";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    useActions,
    useLocale,
    useLookup,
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
} from "../text-editor/index.ts";
import { ListBoxGroup, ListBoxGroupLabel } from "../list-box/index.ts";

/** The most objects an @ offers: as many as a short list shows without scrolling. */
export const MENTIONS = 8;

/** Render the people and objects the text after an @ finds, mentioning one. */
export function ObjectTextMentions(properties: {
    /** The text's object type. */
    readonly object: ObjectType;
    /** The text's object scope. */
    readonly scope: string;
    /** The identifier of the text's object, never offered. */
    readonly id: string;
}): JSX.Element {
    // list the people of the person's spaces
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const principals = usePrincipals();
    const members = createMemo(principals);

    // read who reads this object
    const readers = useSubjects(
        () => properties.object.reference(properties.scope, properties.id),
        () => "read",
    );

    // add the readers the spaces leave out, such as a guest of this object
    const lookup = useLookup();
    const everyone = createMemo(async () => {
        // find the people and agents outside the list
        const listed = members();
        const keys = new Set(
            listed.map((choice) => ObjectReference.key(Subject.parse(choice.value))),
        );
        const kinds = new Set<string>([principal.user.name, principal.agent.name]);
        const missing = readers().filter(
            (reader) => kinds.has(reader.type) && !keys.has(ObjectReference.key(reader)),
        );

        // title them in the person's language
        const titled = missing.length === 0 ? [] : await lookup.host().choices(missing, locale());

        return [...listed, ...titled];
    });
    const readerKeys = createMemo(
        () => new Set(readers().map((each) => ObjectReference.key(each))),
    );
    const isReader = (choice: Choice) => {
        // count a group as a reader, as its notices check each member
        const subject = Subject.parse(choice.value);

        return subject.relation !== undefined || readerKeys().has(ObjectReference.key(subject));
    };

    // offer to share with a mentioned person without access
    const actions = useActions();
    const toaster = useToast();
    const client = useClient({ relationship });
    const isManaged = useQuery(() =>
        client.relationship.check({
            object: properties.object.reference(properties.scope, properties.id),
            permission: "manage",
        }),
    );
    const offer = (choice: Choice) => {
        // name the person who cannot see the object
        const subject = Subject.parse(choice.value);
        const title = locale().render(t.context("title")`${argument("name")} can't see this`, {
            name: choice.title,
        });

        // grant the viewer role, where the person manages the object
        const target = properties.object.reference(properties.scope, properties.id);
        const share = () =>
            actions.start(
                properties.object.action("grant"),
                null,
                JsonValue.object({ target, relation: "viewer", subject }),
            );
        const isShared = properties.object.roles !== undefined && isManaged();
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

    // group the found objects by type
    const found = useSearch(search, { limit: MENTIONS + 1 });
    const objects = () =>
        Map.groupBy(
            (found.choices() ?? [])
                .filter((choice) => Subject.parse(choice.value).id !== properties.id)
                .slice(0, MENTIONS),
            (choice) => ObjectTypeReference.key(Subject.parse(choice.value)),
        );

    return (
        <TextEditorMenu
            trigger="@"
            aria-label={locale().render(t.context("title")`Mentions`)}
            onSearch={setSearch}
        >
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
                                        // offer to share with a principal without access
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
        </TextEditorMenu>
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
            {choice().title}
            <TextEditorMenuItemDescription>
                {properties.isReader
                    ? choice().identifier
                    : locale().render(t.context("label")`No access`)}
            </TextEditorMenuItemDescription>
        </TextEditorMenuItem>
    );
}
