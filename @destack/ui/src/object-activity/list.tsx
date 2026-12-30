import { t } from "@destack/locale";
import { comment, type ObjectRow, type ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import {
    createContext,
    createMemo,
    createSignal,
    type JSX,
    Show,
    untrack,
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
import { useCommentable, useObjectThreads } from "./object-activity.tsx";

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

    // open one field at a time
    const [open, setOpen] = createSignal<string | undefined>();
    const state: ObjectCommentState = {
        type,
        of: (id) => byObject().get(id) ?? [],
        open,
        setOpen: (id) => void setOpen(id),
    };

    return (
        <ObjectCommentContext value={state}>
            <ObjectReactionProvider object={comment} ids={rows().map((row) => row.id)}>
                {properties.children}
            </ObjectReactionProvider>
        </ObjectCommentContext>
    );
}

/** Render the comments on an object, and the field its button opens. */
export function ObjectCommentList(properties: {
    /** The object. */
    readonly row: ObjectRow;
}): JSX.Element {
    // read the comments around
    const locale = useLocale();
    const state = present(useContext(ObjectCommentContext), "the provider of an object's comments");
    const threads = useObjectThreads(() => ({ type: state.type, row: properties.row }));

    // offer mentions in its field
    const mentions = () => (
        <ObjectMentionMenu
            object={state.type}
            scope={properties.row.scope}
            id={properties.row.id}
        />
    );

    return (
        <ActivityMentionMenuContext value={mentions}>
            <ActivityCommentList
                comments={state.of(properties.row.id)}
                isCommentable={threads.isAnswerable()}
                isCommenting={state.open() === properties.row.id}
                label={locale().render(t.context("label")`Comment`)}
                onComment={async (body) => await threads.start(body)}
                onClose={() => state.setOpen(undefined)}
            />
        </ActivityMentionMenuContext>
    );
}

/** Render the button that opens an object's comment field, nothing where the person may not. */
export function ObjectCommentButton(properties: {
    /** The object. */
    readonly row: ObjectRow;
}): JSX.Element {
    // read whether the person may comment
    const locale = useLocale();
    const state = present(useContext(ObjectCommentContext), "the provider of an object's comments");
    const isCommentable = useCommentable(() => ({ type: state.type, row: properties.row }));

    return (
        <Show when={isCommentable()}>
            <Button
                size="sm"
                variant="quiet"
                isIconOnly
                aria-label={locale().render(t.context("action")`Comment`)}
                onClick={() => state.setOpen(properties.row.id)}
            >
                <Icon icon="message-square" />
            </Button>
        </Show>
    );
}
