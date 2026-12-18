import { t } from "@destack/locale";
import type { LogPosition } from "@destack/db";
import type { ObjectType } from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { Subject } from "@destack/sync";
import {
    createSignal,
    For,
    type JSX,
    Show,
    untrack,
    useLocale,
    useSearch,
    useTextField,
} from "@destack/view";
import { ChoiceIcon } from "../choice-icon/index.ts";
import {
    TextEditor,
    TEXT_EDITOR_BLOCKS,
    TextEditorBubble,
    TextEditorBubbleActions,
    TextEditorContent,
    TextEditorHandle,
    TEXT_EDITOR_MARKS,
    TextEditorMenu,
    TextEditorMenuBlocks,
    TextEditorMenuItem,
} from "../text-editor/index.ts";

/** The most objects an @ offers: as many as a short list shows without scrolling. */
const MENTIONS = 8;

/** The properties of an object's text. */
export interface ObjectTextProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
    /** The text field it shows and writes. */
    readonly field: string;
    /** What shows while the text is empty, such as Add a description…. */
    readonly placeholder: string;
    /** The log position to show the text at, read-only, the live text when absent. */
    readonly at?: LogPosition | undefined;
    /** Whether people only read the text, as a preview shows it. */
    readonly readonly?: boolean;
}

/** Edit an object's text field in place, live, or show it read-only as it stood at a position. */
export function ObjectText(properties: ObjectTextProperties): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field, at } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
        at: properties.at,
    }));

    // read it live, else as it stood
    const text = useTextField(object, id, field, {
        scope: () => properties.scope,
        ...(at === undefined ? {} : { at }),
    });
    const locale = useLocale();
    const isReadonly = () => at !== undefined || properties.readonly === true;
    const label = object.field(field)?.label ?? field;

    return (
        // build an editor per opened buffer
        <Show when={text()} keyed>
            {(buffer) => (
                <TextEditor text={buffer} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
                    {/* Offers */}

                    {/* Text */}
                    <TextEditorContent
                        aria-label={locale().capitalize(locale().render(label))}
                        placeholder={properties.placeholder}
                        readonly={isReadonly()}
                    />

                    {/* Menus, bubble and handle, for editing */}
                    <Show when={!isReadonly()}>
                        <TextEditorMenu
                            trigger="/"
                            aria-label={locale().render(t.context("title")`Blocks`)}
                        >
                            <TextEditorMenuBlocks />
                        </TextEditorMenu>
                        <ObjectTextMentions id={id} />
                        <TextEditorBubble>
                            <TextEditorBubbleActions />
                        </TextEditorBubble>
                        <TextEditorHandle />
                    </Show>
                </TextEditor>
            )}
        </Show>
    );
}

/** Render the objects of the space an @ finds by their text, inserting a mention of one. */
function ObjectTextMentions(properties: {
    /** The identifier of the object whose text it is, which it never offers. */
    readonly id: string;
}): JSX.Element {
    // search every searchable object of the space for the text after the @, one more for its own
    const locale = useLocale();
    const [search, setSearch] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const found = useSearch(search, { limit: MENTIONS + 1 });
    const choices = () =>
        (found.choices() ?? [])
            .filter((choice) => Subject.parse(choice.value).id !== properties.id)
            .slice(0, MENTIONS);

    return (
        <TextEditorMenu
            trigger="@"
            aria-label={locale().render(t.context("title")`Mentions`)}
            onSearch={setSearch}
        >
            <For each={choices()}>
                {(choice) => (
                    <TextEditorMenuItem
                        node={Mention.node(Subject.parse(choice.value))}
                        textValue={choice.title}
                    >
                        <ChoiceIcon choice={choice} />
                        {choice.title}
                    </TextEditorMenuItem>
                )}
            </For>
        </TextEditorMenu>
    );
}
