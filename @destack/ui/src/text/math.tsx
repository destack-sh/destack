import * as style from "@destack/style";
import { type JsonValue, schema } from "@destack/schema";
import { color, font, radius, space, stroke, swatch } from "@destack/theme/tokens.stylex";
import { createEffect, createSignal, type JSX, Show, useContext } from "@destack/view";
import { TextContext, type TextBlockProperties } from "./context.ts";
import { TextLine } from "./flow.tsx";
import { plainOf } from "./span.tsx";

/** A math node's value: its TeX. */
const MathValue = schema.string();

/** The styles of formulas. */
const styles = style.create({
    // a centered formula
    block: {
        paddingBlock: space[3],
        fontFamily: "math",
        fontSize: "1.25em",
        overflowX: "auto",
        textAlign: "center",
    },
    // an inline formula in the math font
    inline: {
        fontFamily: "math",
    },
    // the TeX source, folded away while the caret is elsewhere
    folded: {
        blockSize: 0,
        paddingBlock: 0,
        borderWidth: 0,
        overflow: "hidden",
        visibility: "hidden",
    },
    // the TeX source above the formula
    source: {
        direction: "ltr",
        margin: 0,
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        backgroundColor: color.muted,
        fontFamily: font.code,
        textAlign: "left",
        unicodeBidi: "isolate",
        whiteSpace: "pre-wrap",
    },
});

/** Render a block formula as MathML, with its TeX above while the caret is in it. */
export function TextMathBlock(properties: TextBlockProperties): JSX.Element {
    // load temml on demand and typeset the block formula
    const { editing } = useContext(TextContext);
    const rendered = createMath(() => plainOf(properties.block.spans), true);
    const formula = (onMouseDown?: (event: MouseEvent) => void) => (
        <div
            data-decoration=""
            contenteditable="false"
            innerHTML={rendered()}
            onMouseDown={onMouseDown}
            {...style.attrs(styles.block)}
        />
    );

    // put the caret at the end of the TeX on a press on the formula
    const enter = (event: MouseEvent) => {
        event.preventDefault();
        editing.select(properties.block);
    };

    return (
        <Show when={editing.isEditing} fallback={formula()}>
            <div>
                <TextLine
                    block={properties.block}
                    element="pre"
                    xstyle={[styles.source, !editing.hasCaret(properties.block) && styles.folded]}
                />
                {formula(enter)}
            </div>
        </Show>
    );
}

/** Render an inline formula as MathML. */
export function TextMathNode(properties: {
    /** The TeX. */
    readonly value: JsonValue;
}): JSX.Element {
    const rendered = createMath(() => MathValue.parse(properties.value), false);

    return <span {...style.attrs(styles.inline)} innerHTML={rendered()} />;
}

/** Typeset TeX as MathML once temml loads; errors show in the destructive color. */
function createMath(read: () => string, isDisplay: boolean): () => string {
    const [markup, setMarkup] = createSignal("");
    createEffect(read, (tex) => {
        // load temml on demand and typeset while this effect is active
        let isActive = true;
        const load = async () => {
            const { default: temml } = await import("temml");
            if (!isActive) {
                return;
            }

            // typeset with trust off, so TeX writes neither links, styles nor attributes
            setMarkup(
                temml.renderToString(tex, {
                    displayMode: isDisplay,
                    throwOnError: false,
                    errorColor: swatch.destructiveText,
                }),
            );
        };
        load().catch((error: unknown) => reportError(error));

        return () => {
            isActive = false;
        };
    });

    return markup;
}
