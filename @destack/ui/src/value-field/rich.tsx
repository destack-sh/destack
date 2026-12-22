import { TaskGroup } from "@destack/environment";
import { t } from "@destack/locale";
import { type ActionType, LocalTextBuffer, TextSpan, TextState } from "@destack/object";
import { schema } from "@destack/schema";
import { createEffect, createSignal, type JSX, onCleanup, untrack, useLocale } from "@destack/view";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    TEXT_EDITOR_BLOCKS,
    TEXT_EDITOR_MARKS,
    TextEditor,
    TextEditorBubble,
    TextEditorBubbleActions,
    TextEditorContent,
    TextEditorMenu,
    TextEditorMenuBlocks,
} from "../text-editor/index.ts";
import { mixedOf } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of a rich text input. */
const styles = style.create({
    text: {
        minBlockSize: `calc(${space[6]} * 3)`,
        marginInline: 0,
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[2],
    },
});

/** The type of a text stored as spans. */
export type RichTextType = Extract<ActionType, { readonly form: "spans" }>;

/** The properties of a rich text input. */
export interface RichTextInputProperties extends ValueInputProperties<RichTextType> {
    /** What the empty text asks for, "Write" by default. */
    readonly placeholder?: string | undefined;
    /** Styles of the text, such as to draw it without its box. */
    readonly xstyle?: style.Styles;
}

/** Render a rich text input: a text editor over a text in memory. */
export function RichTextInput(properties: RichTextInputProperties): JSX.Element {
    // start the text at the given spans
    const locale = useLocale();
    const text = new LocalTextBuffer(untrack(() => properties.type.schema));
    const given = untrack(() => properties.value);
    if (given !== undefined && given !== null) {
        new TextState(text).insert(schema.array(TextSpan).parse(given));
    }

    // give its spans after each edit, none once blank
    const [rope, setRope] = createSignal(text.read(), { ownedWrite: true, equals: false });
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    TaskGroup.detached(controller.signal).run(async (signal) => {
        for await (const next of text.watch(signal)) {
            setRope(next);
        }
    });
    createEffect(rope, (next) => {
        const read = next.read();
        const isBlank = read.text().trim() === "";
        properties.onValueChange(isBlank ? undefined : read.spans(text.schema));
    });

    return (
        <TextEditor text={text} kinds={TEXT_EDITOR_BLOCKS} marks={TEXT_EDITOR_MARKS}>
            {/* Text */}
            <TextEditorContent
                aria-label={properties["aria-label"]}
                placeholder={
                    mixedOf(properties.mixed, locale) ??
                    properties.placeholder ??
                    locale().render(t.context("label")`Write`)
                }
                xstyle={[styles.text, properties.xstyle]}
            />

            {/* Blocks and marks */}
            <TextEditorMenu trigger="/" aria-label={locale().render(t.context("title")`Blocks`)}>
                <TextEditorMenuBlocks />
            </TextEditorMenu>
            <TextEditorBubble>
                <TextEditorBubbleActions />
            </TextEditorBubble>
        </TextEditor>
    );
}
