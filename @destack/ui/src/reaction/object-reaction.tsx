import { t } from "@destack/locale";
import { type FindResult, type ObjectType, reaction } from "@destack/object";
import * as style from "@destack/style";
import type { ObjectReference } from "@destack/sync";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createDeferred,
    createSignal,
    For,
    type JSX,
    lazy,
    mapArray,
    Show,
    useActions,
    useClient,
    useLocale,
    useObjectAppearance,
    useAction,
    useQuery,
    useView,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { contentOr } from "../render/index.ts";
import { Reaction, ReactionGroup } from "./reaction.tsx";
import { inset } from "../position/inset.stylex.ts";

/** The most people a reaction's tooltip lists by name. */
const NAMES = 5;

/** The styles of the reactions' parts. */
const styles = style.create({
    // mute the button that adds one
    add: {
        color: color.mutedForeground,
    },
    picker: {
        [inset.size]: space[3],
    },
});

/** A reaction as its query finds it. */
export type ReactionRow = FindResult<typeof reaction, typeof reaction>;

/** The reactions to one object. */
export interface ObjectReactionsProperties {
    /** The object. */
    readonly reference: ObjectReference;
    /** The reactions to it, oldest first. */
    readonly reactions: readonly ReactionRow[];
}

/** Follow the reactions to one object, undefined until known and where its type takes none. */
export function useObjectReactions(
    object: ObjectType,
    id: Accessor<string>,
): Accessor<readonly ReactionRow[] | undefined> {
    // read none where the type takes no reactions
    if (!object.attaches(reaction)) {
        return () => undefined;
    }

    // follow them, oldest first
    const client = useClient({ reaction });
    const rows = useQuery(() =>
        client.reaction.findMany({
            where: { parent: { packageId: object.package.id, type: object.name, id: id() } },
            orderBy: { createdAt: "asc" },
        }),
    );

    return createDeferred(rows, { loadingValue: undefined });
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

/** Add the person's reaction with an emoji to an object, or take it back. */
function useReactionToggle(properties: ObjectReactionsProperties): (emoji: string) => void {
    // write as the person
    const view = useView();
    const actions = useActions();
    const client = useClient({ reaction });

    return (emoji) => {
        // take back a reaction with the emoji, else add one
        const { reference, reactions } = properties;
        const own = reactions.find(
            (row) => row.emoji === emoji && row.author.id === view().user.id,
        );
        const submission =
            own === undefined
                ? client.reaction.create({ parent: reference, emoji })
                : client.reaction.delete({ id: own.id });

        // report a refused change
        submission.then(undefined, (error: unknown) =>
            actions.fail(
                {
                    key: `reaction-${reference.id}`,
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
}

/** Render the reactions to an object, once it has some, with a button adding another. */
export function ObjectReactions(
    properties: ObjectReactionsProperties & {
        /** What stands after them, a button adding another by default. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    // gather the reactions by emoji, in the order each came first
    const groups = () => [...Map.groupBy(properties.reactions, (row) => row.emoji)];
    const isReacting = useReactPermission(() => properties.reference);
    const toggle = useReactionToggle(properties);

    return (
        <Show when={groups().length > 0}>
            <ReactionGroup>
                <For each={groups()} keyed={([emoji]) => emoji}>
                    {(group) => (
                        <ObjectReaction
                            emoji={group()[0]}
                            rows={group()[1]}
                            disabled={!isReacting()}
                            onToggle={() => toggle(group()[0])}
                        />
                    )}
                </For>
                {contentOr(properties, () => (
                    <ObjectReactionButton
                        reference={properties.reference}
                        reactions={properties.reactions}
                    />
                ))}
            </ReactionGroup>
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

/** Load the emoji picker when a person opens the reaction popover. */
const ReactionEmojiPicker = lazy(async () => {
    const {
        EmojiPicker,
        EmojiPickerActive,
        EmojiPickerCategories,
        EmojiPickerContent,
        EmojiPickerFooter,
        EmojiPickerSearch,
        EmojiPickerSkinToneSelector,
    } = await import("../emoji-picker/index.ts");

    return {
        default: (properties: { readonly onSelect: (emoji: string) => void }) => (
            <EmojiPicker onEmojiSelect={({ emoji }) => properties.onSelect(emoji)}>
                <EmojiPickerSearch />
                <EmojiPickerCategories />
                <EmojiPickerContent />
                <EmojiPickerFooter>
                    <EmojiPickerActive />
                    <EmojiPickerSkinToneSelector />
                </EmojiPickerFooter>
            </EmojiPicker>
        ),
    };
});

/** Render the button that picks an emoji to react to an object with, nothing where none fit. */
export function ObjectReactionButton(
    properties: ObjectReactionsProperties & {
        /** Whether it only starts the reactions, hidden once there are some. */
        readonly isFirst?: boolean;
        /** The text beside its icon, the icon alone by default. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    // close the picker with the emoji picked
    const locale = useLocale();
    const isReacting = useReactPermission(() => properties.reference);
    const toggle = useReactionToggle(properties);
    const isShown = () =>
        isReacting() && (properties.isFirst !== true || properties.reactions.length === 0);
    const [isOpen, setOpen] = createSignal(false);

    return (
        <Show when={isShown()}>
            <Popover open={isOpen()} onOpenChange={(next) => void setOpen(next)}>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            size="sm"
                            xstyle={styles.add}
                            isIconOnly={properties.children === undefined}
                            aria-label={locale().render(t.context("action")`Add reaction`)}
                        >
                            <Icon icon="smile-plus" />
                            {properties.children}
                        </Button>
                    )}
                />
                <PopoverContent width="fit" align="end" xstyle={styles.picker}>
                    <Show when={isOpen()}>
                        <ReactionEmojiPicker
                            onSelect={(emoji) => {
                                setOpen(false);
                                toggle(emoji);
                            }}
                        />
                    </Show>
                </PopoverContent>
            </Popover>
        </Show>
    );
}
