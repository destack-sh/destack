import { t } from "@destack/locale";
import { comment, type ObjectType, type TextAnchor } from "@destack/object";
import {
    createEffect,
    createMemo,
    createSignal,
    handle,
    type JSX,
    Show,
    useClient,
    useLocale,
    useActions,
    useQuery,
    untrack,
    useSelection,
} from "@destack/view";
import type { AnchorBox } from "../position/index.ts";
import { ActionButton } from "../action/index.ts";
import {
    Composer,
    ComposerFooter,
    ComposerFrame,
    ComposerInput,
    ComposerSubmit,
} from "../composer/index.ts";
import { THREAD_HUE } from "../activity/index.ts";
import { COMMENT_CHANGE } from "../object-activity/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import {
    commentText,
    type TextEditorRange,
    TextEditorHighlights,
    useTextEditor,
} from "../text-editor/index.ts";

/** The name of the comment's words in its form. */
const COMMENT_FIELD = "comment";

/** The properties of an object text's comments. */
export interface ObjectTextCommentsProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's identifier. */
    readonly id: string;
    /** The text field the comments select in. */
    readonly field: string;
}

/** A thread the person is starting: the selected text's edges and where it shows. */
interface ObjectTextDraft {
    /** The edge the selection started at. */
    readonly anchor: TextAnchor;
    /** The edge with the caret. */
    readonly head: TextAnchor;
    /** The selected text's box, which the composer opens below. */
    readonly box: AnchorBox | undefined;
    /** The words written so far, given back after a refusal. */
    readonly words: string;
}

/** Highlight the open threads on an object's text, and start one on the selected text. */
export function ObjectTextComments(properties: ObjectTextCommentsProperties): JSX.Element {
    // follow the object's comments
    const editor = useTextEditor();
    const locale = useLocale();
    const actions = useActions();
    const client = useClient({ comment });
    const parent = () => ({
        packageId: properties.object.package.id,
        type: properties.object.name,
        id: properties.id,
    });
    const comments = useQuery(() =>
        client.comment.findMany({ where: { parent: parent() }, orderBy: { createdAt: "asc" } }),
    );

    // highlight each open thread that selects text in this field
    const ranges = createMemo(() =>
        comments().flatMap((row): TextEditorRange[] => {
            // take a first comment, open, on text in this field
            const selection = row.selection;
            const isOpen = row.thread === null && row.resolvedAt === null;
            const isHere = selection?.field === properties.field && selection.kind === "text";
            const words = row.body.map((span) => ("text" in span ? span.text : "")).join("");

            return selection === null || !isOpen || !isHere
                ? []
                : [
                      {
                          key: row.id,
                          anchor: selection.anchor,
                          head: selection.head,
                          color: THREAD_HUE,
                          title: words,
                      },
                  ];
        }),
    );

    // point the entry at the thread under the caret, or at none once it leaves all threads
    const selection = useSelection();
    const point = (key: string | undefined) => {
        const rows = untrack(comments);
        const row = key === undefined ? undefined : rows.find((each) => each.id === key);
        selection.focus(row === undefined ? null : comment.reference(row.scope, row.id));
    };

    // start a thread on the selected text with the comment action
    const [draft, setDraft] = createSignal<ObjectTextDraft | undefined>(undefined, {
        ownedWrite: true,
    });
    const attach = handle(commentText, {
        run: () => {
            const { anchor, head } = editor.edges();
            const box = editor.box(editor.state.from(), editor.state.to());
            setDraft(() => ({ anchor, head, box, words: "" }));
        },
        isEnabled: () => editor.state.from() !== editor.state.to(),
    });
    createEffect(editor.content, (element) => {
        if (element !== undefined) {
            attach(element);
        }
    });

    // go back to the text, its selection kept
    const close = () => {
        setDraft(undefined);
        editor.focus();
    };
    const send = (event: SubmitEvent) => {
        // read the words from the form
        const started = draft();
        const form = event.currentTarget;
        const input =
            form instanceof HTMLFormElement ? form.elements.namedItem(COMMENT_FIELD) : null;
        if (started === undefined || !(input instanceof HTMLTextAreaElement)) {
            throw new TypeError("a comment draft needs its selection and its text area");
        }

        // create the thread's first comment on the selected text, unless blank
        const words = input.value.trim();
        if (words !== "") {
            const created = client.comment.create({
                parent: parent(),
                body: [{ text: words }],
                selection: {
                    field: properties.field,
                    anchor: started.anchor,
                    head: started.head,
                    kind: "text",
                },
            });

            // tell the person of a refusal, and give the words back to send again
            created.then(undefined, (error: unknown) => {
                actions.fail(COMMENT_CHANGE, error);
                setDraft(() => ({ ...started, words }));
            });
        }

        // put the caret after the commented text
        editor.state.select(editor.state.to());
        close();
    };

    return (
        <>
            {/* Open threads over the text */}
            <TextEditorHighlights ranges={ranges()} onActiveChange={point} />

            {/* The first comment of a new thread, below the selected text */}
            <Popover
                open={draft() !== undefined}
                onOpenChange={(isOpen) => {
                    // drop the draft once dismissed
                    if (!isOpen) {
                        close();
                    }
                }}
            >
                <PopoverContent
                    anchor={draft()?.box}
                    side="bottom"
                    align="start"
                    aria-label={locale().render(t.context("label")`Comment`)}
                >
                    {/* A fresh composer per draft, holding its words */}
                    <Show when={draft()} keyed>
                        {(started) => (
                            <Composer onSubmit={send}>
                                <ComposerFrame size="sm">
                                    <ComposerInput
                                        name={COMMENT_FIELD}
                                        ref={(element: HTMLTextAreaElement) =>
                                            void (element.value = started.words)
                                        }
                                        autofocus
                                        aria-label={locale().render(t.context("label")`Comment`)}
                                        placeholder={locale().render(
                                            t.context("label")`Leave a comment…`,
                                        )}
                                    />
                                    <ComposerFooter>
                                        <ComposerSubmit />
                                    </ComposerFooter>
                                </ComposerFrame>
                            </Composer>
                        )}
                    </Show>
                </PopoverContent>
            </Popover>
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
