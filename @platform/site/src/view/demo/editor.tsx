import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import type { TextNodeProperties } from "@destack/ui/text";
import {
    TEXT_EDITOR_BLOCKS,
    TEXT_EDITOR_MARKS,
    TextEditor,
    TextEditorBubble,
    TextEditorBubbleActions,
    TextEditorContent,
    TextEditorMenu,
    TextEditorMenuBlocks,
    TextEditorMenuItem,
} from "@destack/ui/text-editor";
import { For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { ObjectMention } from "./mention";
import type { SpaceObject } from "./object";
import { ObjectChip } from "./part";

/** Draw the text of an object to edit in place, the same editor for every type. */
export function ObjectEditor(properties: {
    /** The object. */
    readonly object: SpaceObject;
    /** The size of the text, a page's by default. */
    readonly size?: "base" | "sm";
}) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <div data-note="text" {...style.attrs(properties.size === "sm" && text.sm)}>
            <TextEditor
                text={properties.object.body}
                kinds={TEXT_EDITOR_BLOCKS}
                marks={TEXT_EDITOR_MARKS}
            >
                <TextEditorContent
                    size={properties.size ?? "base"}
                    aria-label={locale().render(t.context("label")`Text`)}
                    placeholder={locale().render(t`Write, or press / for blocks`)}
                    components={{ nodes: { mention: ObjectMentionChip } }}
                />

                {/* Blocks */}
                <TextEditorMenu
                    trigger="/"
                    aria-label={locale().render(t.context("title")`Blocks`)}
                >
                    <TextEditorMenuBlocks />
                </TextEditorMenu>

                {/* Objects, which a mention links */}
                <TextEditorMenu
                    trigger="@"
                    aria-label={locale().render(t.context("title")`Objects`)}
                >
                    <For each={demo().space.objects()}>
                        {(object) => (
                            <TextEditorMenuItem
                                textValue={object.title}
                                onSelect={(menu) => {
                                    menu.choose(ObjectMention.node(object));
                                    demo().space.link(properties.object.id, object.id);
                                }}
                            >
                                {object.title}
                            </TextEditorMenuItem>
                        )}
                    </For>
                </TextEditorMenu>

                {/* Marks */}
                <TextEditorBubble>
                    <TextEditorBubbleActions />
                </TextEditorBubble>
            </TextEditor>
        </div>
    );
}

/** Draw a mention of an object as its chip. */
function ObjectMentionChip(properties: TextNodeProperties) {
    const demo = useDemo();

    return (
        <Show when={demo().space.find(ObjectMention.id(properties.value))}>
            {(object) => <ObjectChip object={object()} />}
        </Show>
    );
}
