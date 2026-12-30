import { AsyncBoundary } from "../boundary/index.ts";
import { Comment, comment } from "@destack/object";
import {
    createEffect,
    createMemo,
    createSignal,
    handle,
    type JSX,
    type LookupObject,
    untrack,
    useClient,
    useQuery,
    useSelection,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { THREAD_HUE } from "../activity/index.ts";
import { type ObjectCommentDraft, ObjectCommentPopover } from "../object-activity/index.ts";
import type { AnchorBox } from "../position/index.ts";
import {
    commentText,
    type TextEditorRange,
    TextEditorHighlights,
    useTextEditor,
} from "../text-editor/index.ts";

/** The properties of an object text's comments. */
export interface ObjectTextCommentsProperties {
    /** The object. */
    readonly object: LookupObject;
    /** The text field the comments select in. */
    readonly field: string;
}

/** Highlight the open threads on an object's text, and start one on the selected text. */
export function ObjectTextComments(properties: ObjectTextCommentsProperties): JSX.Element {
    // follow the object's comments
    const editor = useTextEditor();
    const client = useClient({ comment });
    const parent = () => ({
        packageId: properties.object.type.package.id,
        type: properties.object.type.name,
        id: properties.object.row.id,
    });
    const comments = useQuery(() =>
        client.comment.findMany({ where: { parent: parent() }, orderBy: { createdAt: "asc" } }),
    );

    // highlight each open thread that selects text in this field
    const ranges = createMemo(() =>
        comments().flatMap((row): TextEditorRange[] => {
            // list a first comment, open, on text in this field
            const selection = row.selection;
            const isOpen = row.thread === null && row.resolvedAt === null;
            const words = row.body.map((span) => ("text" in span ? span.text : "")).join("");

            return !Comment.isText(selection) || selection.field !== properties.field || !isOpen
                ? []
                : [
                      {
                          key: row.id,
                          anchor: selection.anchor,
                          head: selection.head,
                          kind: selection.kind,
                          color: THREAD_HUE,
                          title: words,
                      },
                  ];
        }),
    );

    // point the entry at the thread under the caret
    const selection = useSelection();
    const point = (key: string | undefined) => {
        const rows = untrack(comments);
        const row = key === undefined ? undefined : rows.find((each) => each.id === key);
        selection.focus(row === undefined ? null : comment.reference(row.scope, row.id));
    };

    // start a thread on the selected text with the comment action
    const [draft, setDraft] = createSignal<ObjectCommentDraft | undefined>(undefined, {
        ownedWrite: true,
    });
    const [box, setBox] = createSignal<AnchorBox | undefined>(undefined, { ownedWrite: true });
    const attach = handle(commentText, {
        run: () => {
            // open the field below the selected text, blocks or cells
            const selected = { field: properties.field, ...editor.edges() };
            const around =
                selected.kind === "text"
                    ? editor.box(editor.state.from(), editor.state.to())
                    : editor.selectedBox();
            setBox(() => around);
            setDraft(() => ({ selection: selected, body: [] }));
        },
        isEnabled: () =>
            editor.edges().kind !== "text" || editor.state.from() !== editor.state.to(),
    });
    createEffect(editor.content, (element) => {
        if (element !== undefined) {
            attach(element);
        }
    });

    // return focus to the text and its selection
    const changeDraft = (next: ObjectCommentDraft | undefined) => {
        setDraft(() => next);
        if (next === undefined) {
            editor.focus();
        }
    };

    return (
        <>
            {/* Open threads over the text */}
            <AsyncBoundary fallback={null}>
                <TextEditorHighlights ranges={ranges()} onActiveChange={point} />
            </AsyncBoundary>

            {/* The first comment of a new thread, the caret after its text once sent */}
            <ObjectCommentPopover
                object={properties.object}
                anchor={box()}
                draft={draft()}
                onDraftChange={changeDraft}
                onSend={() => editor.state.select(editor.state.to())}
            />
        </>
    );
}

/** Render the bubble's button that starts a thread on the selected text. */
export function ObjectTextCommentButton(): JSX.Element {
    return (
        <ActionButton
            action={commentText}
            icon="message-square"
            isIconOnly
            size="sm"
            variant="ghost"
        />
    );
}
