import { t } from "@destack/locale";
import { comment, type ObjectType, type TextSpan } from "@destack/object";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import {
    createContext,
    createMemo,
    createSignal,
    type JSX,
    Show,
    untrack,
    useAction,
    useActions,
    useClient,
    useContext,
    useLocale,
    useQuery,
} from "@destack/view";
import {
    ActivityCommentList,
    type ActivityCommentRow,
    ActivityMentionMenuContext,
} from "../activity/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectMentionMenu } from "../object-mention/index.ts";
import { ObjectReactionProvider } from "../reaction/index.ts";
import { COMMENT_CHANGE } from "./object-activity.tsx";

/** The comments on objects of one type, read together, and the one the person comments on. */
interface ObjectCommentState {
    /** The objects' type. */
    readonly type: ObjectType;
    /** List the comments on an object, oldest first. */
    readonly of: (id: string) => readonly ActivityCommentRow[];
    /** The id of the object whose field is open, undefined for none. */
    readonly open: () => string | undefined;
    /** Open the field of an object, or close it with undefined. */
    readonly setOpen: (id: string | undefined) => void;
    /** Comment on an object, failing on a refusal. */
    readonly send: (object: ObjectReference, body: readonly TextSpan[]) => Promise<void>;
}

/** The comments of the nearest provider, null outside one. */
const ObjectCommentContext = createContext<ObjectCommentState | null>(null);

/** Read the comments on objects of one type in one query, for the lists inside. */
export function ObjectCommentProvider(properties: {
    /** The objects' type. */
    readonly object: ObjectType;
    /** The objects' ids. */
    readonly ids: readonly string[];
    /** What shows the objects. */
    readonly children: JSX.Element;
}): JSX.Element {
    // follow the comments, by the object they are on
    const type = untrack(() => properties.object);
    const client = useClient({ comment });
    const rows = useQuery(() =>
        client.comment.findMany({
            where: {
                parent: {
                    packageId: type.package.id,
                    type: type.name,
                    // sort the ids, so equal lists share one query
                    id: { in: properties.ids.toSorted() },
                },
            },
            orderBy: { createdAt: "asc" },
        }),
    );
    const byObject = createMemo(() => Map.groupBy(rows(), (row) => row.parent.id));

    // comment, reporting a refusal through the person's failed actions
    const actions = useActions();
    const send = async (object: ObjectReference, body: readonly TextSpan[]): Promise<void> => {
        try {
            const { packageId, type: name, id } = object;
            await client.comment.create({ parent: { packageId, type: name, id }, body: [...body] });
        } catch (error) {
            actions.fail(COMMENT_CHANGE, error);
            throw error;
        }
    };

    // open one field at a time
    const [open, setOpen] = createSignal<string | undefined>();
    const state: ObjectCommentState = {
        type,
        of: (id) => byObject().get(id) ?? [],
        open,
        setOpen: (id) => void setOpen(id),
        send,
    };

    return (
        <ObjectCommentContext value={state}>
            <ObjectReactionProvider object={comment} ids={rows().map((row) => row.id)}>
                {properties.children}
            </ObjectReactionProvider>
        </ObjectCommentContext>
    );
}

/** Follow whether the person may comment on an object. */
function useCommentPermission(object: () => ObjectReference): () => boolean {
    const adding = useAction(() => ({
        action: comment.action("create"),
        given: { parent: object() },
        isFollowed: false,
    }));

    return () => adding.isPermitted() === true;
}

/** Render the comments on an object, and the field its button opens. */
export function ObjectCommentList(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // read the comments around
    const locale = useLocale();
    const state = present(useContext(ObjectCommentContext), "the provider of an object's comments");
    const isCommentable = useCommentPermission(() => properties.reference);

    // offer mentions in its field
    const mentions = () => (
        <ObjectMentionMenu
            object={state.type}
            scope={properties.reference.scope}
            id={properties.reference.id}
        />
    );

    return (
        <ActivityMentionMenuContext value={mentions}>
            <ActivityCommentList
                comments={state.of(properties.reference.id)}
                isCommentable={isCommentable()}
                isCommenting={state.open() === properties.reference.id}
                label={locale().render(t.context("label")`Comment`)}
                onComment={async (body) => await state.send(properties.reference, body)}
                onClose={() => state.setOpen(undefined)}
            />
        </ActivityMentionMenuContext>
    );
}

/** Render the button that opens an object's comment field, nothing where the person may not. */
export function ObjectCommentButton(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    // read whether the person may comment
    const locale = useLocale();
    const state = present(useContext(ObjectCommentContext), "the provider of an object's comments");
    const isCommentable = useCommentPermission(() => properties.reference);

    return (
        <Show when={isCommentable()}>
            <Button
                size="sm"
                variant="quiet"
                isIconOnly
                aria-label={locale().render(t.context("action")`Comment`)}
                onClick={() => state.setOpen(properties.reference.id)}
            >
                <Icon icon="message-square" />
            </Button>
        </Show>
    );
}
