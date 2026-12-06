import { t } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import { type JSX, Show, untrack, useLocale, useTextField } from "@destack/view";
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
} from "../text-editor/index.ts";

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
}

/** Edit an object's text field in place with the blocks and marks its schema allows, live. */
export function ObjectText(properties: ObjectTextProperties): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
    }));
    const text = useTextField(object, id, field, { scope: () => properties.scope });
    const locale = useLocale();
    const label = object.field(field)?.label ?? field;

    return (
        // build an editor per opened buffer
        <Show when={text()} keyed>
            {(buffer) => (
                <TextEditor text={buffer} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
                    {/* Offers */}

                    {/* Text */}
                    <TextEditorContent
                        aria-label={typeof label === "string" ? label : locale.render(label)}
                        placeholder={properties.placeholder}
                    />

                    {/* Menus, bubble and handle */}
                    <TextEditorMenu
                        trigger="/"
                        aria-label={locale.render(t.context("title")`Blocks`)}
                    >
                        <TextEditorMenuBlocks />
                    </TextEditorMenu>
                    <TextEditorBubble>
                        <TextEditorBubbleActions />
                    </TextEditorBubble>
                    <TextEditorHandle />
                </TextEditor>
            )}
        </Show>
    );
}
