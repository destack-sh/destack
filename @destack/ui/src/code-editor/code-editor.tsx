import type { Grammar } from "@destack/code";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, font, radius, space, stroke } from "@destack/theme/tokens.stylex";
import type { TextBuffer } from "@destack/object";
import { createMemo, type JSX, omit, untrack } from "@destack/view";
import { type TextBlockProperties, TextCode } from "../text/index.ts";
import {
    TextEditorContent,
    type TextEditorContentProperties,
    TextEditorRoot,
    TextEditorControl,
    useTextEditor,
    useTextEditorGroup,
} from "../text-editor/index.ts";

/** The styles of a code editor. */
const styles = style.create({
    // a frame around the row numbers and the code
    editor: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        backgroundColor: color.muted,
        fontFamily: font.code,
        overflow: "hidden",
    },
    // the code
    code: {
        borderWidth: 0,
        borderRadius: 0,
        backgroundColor: "transparent",
    },
    // the row numbers, muted and right aligned
    gutter: {
        paddingBlock: space[3],
        paddingInlineStart: space[3],
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        textAlign: "end",
        userSelect: "none",
        whiteSpace: "pre",
    },
});

/** Edit a text field as code. */
export function CodeEditor(properties: {
    /** The text field, read once. */
    readonly text: TextBuffer;
    /** The editor's children, such as its content. */
    readonly children: JSX.Element;
}): JSX.Element {
    // join the surrounding group, if any
    const control = new TextEditorControl(
        untrack(() => properties.text),
        { kinds: [], marks: [] },
        "code",
    );
    useTextEditorGroup()?.add(control);

    return <TextEditorRoot control={control}>{properties.children}</TextEditorRoot>;
}

/** Render editable code with numbered rows, colored by a grammar. */
export function CodeEditorContent(
    properties: Omit<TextEditorContentProperties, "components" | "grammars"> & {
        /** The grammar, undefined for plain text. */
        readonly grammar?: Grammar;
    },
): JSX.Element {
    // count the rows and render the line as code
    const control = useTextEditor();
    const rows = createMemo(() => {
        const length = control.rope().length;

        return control.state.characters(0, length).split("\n").length;
    });
    const numbers = () => Array.from({ length: rows() }, (_, index) => String(index + 1));
    const code = (block: TextBlockProperties) => (
        <TextCode block={block.block} grammar={properties.grammar} xstyle={styles.code} />
    );

    return (
        <div {...style.attrs(styles.editor)}>
            {/* Row numbers */}
            <div
                aria-hidden="true"
                data-slot="code-editor-gutter"
                {...style.attrs(text.sm, styles.gutter)}
            >
                {numbers().join("\n")}
            </div>

            {/* Code */}
            <TextEditorContent
                {...omit(properties, "grammar")}
                components={{ blocks: { paragraph: code } }}
            />
        </div>
    );
}
