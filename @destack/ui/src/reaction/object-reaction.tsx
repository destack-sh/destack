import { t } from "@destack/locale";
import { type FindResult, type ObjectType, reaction } from "@destack/object";
import * as style from "@destack/style";
import { ObjectReference } from "@destack/sync";
import { space } from "@destack/theme/tokens.stylex";
import {
    createContext,
    createDeferred,
    createMemo,
    createSignal,
    For,
    type JSX,
    mapArray,
    Show,
    untrack,
    useActions,
    useClient,
    useContext,
    useLocale,
    useMount,
    useObjectAppearance,
    useAction,
    useQuery,
    useView,
} from "@destack/view";
import { Button } from "../button/index.ts";
import {
    EmojiPicker,
    EmojiPickerActive,
    EmojiPickerCategories,
    EmojiPickerContent,
    EmojiPickerFooter,
    EmojiPickerSearch,
    EmojiPickerSkinToneSelector,
} from "../emoji-picker/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Reaction, ReactionGroup } from "./reaction.tsx";
import { inset } from "../position/inset.stylex.ts";

/** The most people a reaction's tooltip lists by name. */
const NAMES = 5;

/** The styles of the reactions' parts. */
const styles = style.create({
    picker: {
        [inset.size]: space[3],
    },
});

/** A reaction as its query finds it. */
type ReactionRow = FindResult<typeof reaction, typeof reaction>;

/** The reactions to objects of one type, read together, and the verb that changes one's own. */
interface ObjectReactionState {
    /** The objects' type. */
    readonly type: ObjectType;
    /** The reactions to objects of another type around these, null for none. */
    readonly outer: ObjectReactionState | null;
    /** List the reactions to an object, oldest first. */
    readonly of: (id: string) => readonly ReactionRow[];
    /** Add the person's reaction with an emoji to an object, or take it back. */
    readonly toggle: (object: ObjectReference, emoji: string) => void;
}

/** The reactions of the nearest provider, null where the objects take none. */
const ObjectReactionContext = createContext<ObjectReactionState | null>(null);

/** Read the nearest reactions to objects of an object's type, null where they take none. */
function useObjectReactions(object: () => ObjectReference): () => ObjectReactionState | null {
    const nearest = useContext(ObjectReactionContext);

    return () => {
        // look outward for the object's type
        let state = nearest;
        while (state !== null && !state.type.isTypeOf(object())) {
            state = state.outer;
        }

        return state;
    };
}

/** Follow whether the person may react to an object. */
export function useReactPermission(object: () => ObjectReference): () => boolean {
    const adding = useAction(() => ({
        action: reaction.action("create"),
        given: { parent: object() },
        isFollowed: false,
    }));

    return () => adding.isPermitted() === true;
}

/** Read the reactions to objects of one type in one query, for the reactions shown inside. */
export function ObjectReactionProvider(properties: {
    /** The objects' type. */
    readonly object: ObjectType;
    /** The objects' ids. */
    readonly ids: readonly string[];
    /** What shows the objects. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read none where the type takes no reactions, or the view does not open them
    const mount = useMount();
    const isOpen = () =>
        properties.object.attaches(reaction) &&
        mount().relations.objects.some((type) => type.same(reaction));

    return (
        <Show when={isOpen()} fallback={properties.children}>
            <ObjectReactionReader object={properties.object} ids={properties.ids}>
                {properties.children}
            </ObjectReactionReader>
        </Show>
    );
}

/** Follow the reactions to objects of a type that takes them. */
function ObjectReactionReader(properties: Parameters<typeof ObjectReactionProvider>[0]) {
    // follow the reactions, by the object they are on
    const type = untrack(() => properties.object);
    const outer = useContext(ObjectReactionContext);
    const client = useClient({ reaction });
    const rows = useQuery(() =>
        client.reaction.findMany({
            where: {
                parent: {
                    packageId: properties.object.package.id,
                    type: properties.object.name,
                    // ask the same question whatever order the objects are in
                    id: { in: properties.ids.toSorted() },
                },
            },
            orderBy: { createdAt: "asc" },
        }),
    );
    const byObject = createMemo(() => Map.groupBy(rows(), (row) => row.parent.id));

    // add the person's reaction, or take it back
    const view = useView();
    const actions = useActions();
    const toggle = (object: ObjectReference, emoji: string): void => {
        const own = byObject()
            .get(object.id)
            ?.find((row) => row.emoji === emoji && row.author.id === view().user.id);
        const submission =
            own === undefined
                ? client.reaction.create({ parent: object, emoji })
                : client.reaction.delete({ id: own.id });
        submission.then(undefined, (error: unknown) =>
            actions.fail(
                {
                    key: `reaction-${object.id}`,
                    message: (which) =>
                        reaction.message(
                            own === undefined ? "create" : "delete",
                            which,
                            reaction.amount(1),
                        ),
                },
                error,
            ),
        );
    };

    return (
        <ObjectReactionContext
            value={{ type, outer, of: (id) => byObject().get(id) ?? [], toggle }}
        >
            {properties.children}
        </ObjectReactionContext>
    );
}

/** Render the reactions to an object, once it has some, with a button adding another. */
export function ObjectReactions(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // gather the reactions by emoji, in the order each came first
    const reactions = useObjectReactions(() => properties.reference);
    const groups = () => [
        ...Map.groupBy(reactions()?.of(properties.reference.id) ?? [], (row) => row.emoji),
    ];
    const isReacting = useReactPermission(() => properties.reference);

    return (
        <Show when={groups().length > 0 ? reactions() : null}>
            {(state) => (
                <ReactionGroup>
                    <For each={groups()} keyed={([emoji]) => emoji}>
                        {(group) => (
                            <ObjectReaction
                                emoji={group()[0]}
                                rows={group()[1]}
                                disabled={!isReacting()}
                                onToggle={() => state().toggle(properties.reference, group()[0])}
                            />
                        )}
                    </For>
                    <ObjectReactionButton reference={properties.reference} />
                </ReactionGroup>
            )}
        </Show>
    );
}

/** Render one emoji's reactions with who gave them, pressed while one's own is among them. */
function ObjectReaction(properties: {
    /** The emoji. */
    readonly emoji: string;
    /** The reactions with it. */
    readonly rows: readonly ReactionRow[];
    /** Whether the person may not react. */
    readonly disabled: boolean;
    /** Add the person's reaction, or take it back. */
    readonly onToggle: () => void;
}): JSX.Element {
    // read the names of the first people, which its tooltip waits for
    const view = useView();
    const people = mapArray(
        () => properties.rows.slice(0, NAMES),
        (row) => useObjectAppearance(() => row.author),
    );
    const names = () => people().flatMap((person) => person()?.title ?? []);

    return (
        <Reaction
            emoji={properties.emoji}
            count={properties.rows.length}
            people={names()}
            disabled={properties.disabled}
            pressed={properties.rows.some((row) => row.author.id === view().user.id)}
            onPressedChange={() => properties.onToggle()}
        />
    );
}

/** Render the button that picks an emoji to react to an object with, nothing where none fit. */
export function ObjectReactionButton(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** Whether it only starts the reactions, hidden once there are some. */
    readonly isFirst?: boolean;
}): JSX.Element {
    // close the picker with the emoji picked
    const locale = useLocale();
    const reactions = useObjectReactions(() => properties.reference);
    const isReacting = useReactPermission(() => properties.reference);

    // hide the first one until the reactions are known
    const count = createDeferred(() => reactions()?.of(properties.reference.id).length, {
        loadingValue: undefined,
    });
    const isShown = () => isReacting() && (properties.isFirst !== true || count() === 0);
    const [isOpen, setOpen] = createSignal(false);

    return (
        <Show when={isShown() ? reactions() : null}>
            {(state) => (
                <Popover open={isOpen()} onOpenChange={(next) => void setOpen(next)}>
                    <PopoverTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                variant="quiet"
                                size="sm"
                                isIconOnly
                                aria-label={locale().render(t.context("action")`Add reaction`)}
                            >
                                <Icon icon="smile-plus" />
                            </Button>
                        )}
                    />
                    <PopoverContent width="fit" align="end" xstyle={styles.picker}>
                        <EmojiPicker
                            onEmojiSelect={({ emoji }) => {
                                setOpen(false);
                                state().toggle(properties.reference, emoji);
                            }}
                        >
                            <EmojiPickerSearch />
                            <EmojiPickerCategories />
                            <EmojiPickerContent />
                            <EmojiPickerFooter>
                                <EmojiPickerActive />
                                <EmojiPickerSkinToneSelector />
                            </EmojiPickerFooter>
                        </EmojiPicker>
                    </PopoverContent>
                </Popover>
            )}
        </Show>
    );
}
