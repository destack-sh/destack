import { nth } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createMemo, For, type JSX } from "@destack/view";
import { ObjectReactions, type ReactionRow } from "../reaction/index.ts";
import type { CanvasPoint } from "./action.ts";
import { pixels } from "./pixels.ts";
import { type CanvasShape, CanvasState, useCanvas } from "./state.ts";

/** The styles of the reactions on a canvas. */
const styles = style.create({
    overlay: {
        position: "absolute",
        insetBlockStart: 0,
        insetInlineStart: 0,
        transformOrigin: "0 0",
        // place the reactions on their shapes in a language written from the right
        direction: "ltr",
        pointerEvents: "none",
    },
    // draw canvas units where the camera stands
    camera: (transform: string) => ({ transform }),
    // hang at the lower left corner of the shape
    reactions: (left: string, top: string) => ({
        position: "absolute",
        insetInlineStart: left,
        insetBlockStart: top,
        width: "max-content",
        marginBlockStart: space[2],
        pointerEvents: "auto",
    }),
});

/** Read the lower left corner of a shape on the canvas, below an arrow's label too. */
function cornerOf(canvas: CanvasState, shape: CanvasShape): CanvasPoint {
    // take the box of a shape without a label beside it
    const { x, y, height } = canvas.bounds(shape);
    if (shape.form.kind !== "arrow" || shape.label === "") {
        return { x, y: y + height };
    }

    // reach below the label where it is lower than the line
    const label = CanvasState.textHeight(shape.label, Infinity, shape.style.text);
    const { middle } = canvas.arrow(shape);

    return { x, y: Math.max(y + height, middle.y + label / 2) };
}

/** Render the reactions to each shape below it, except a note's, which stand in it. */
export function CanvasReactions(properties: {
    /** The reactions to the shapes, oldest first. */
    readonly reactions: readonly ReactionRow[];
}): JSX.Element {
    // list the shapes with reactions, without a deleted one and the notes
    const canvas = useCanvas();
    const groups = createMemo(() =>
        [...Map.groupBy(properties.reactions, ({ parent }) => parent.id)].flatMap(
            ([id, reactions]) => {
                const shape = canvas.byId().get(id);

                return shape === undefined || shape.form.kind === "note"
                    ? []
                    : [{ shape, reference: nth(reactions, 0).parent, reactions }];
            },
        ),
    );

    return (
        <div
            data-slot="canvas-reactions"
            {...style.attrs(styles.overlay, styles.camera(canvas.transform()))}
        >
            <For each={groups()} keyed={({ shape }) => shape.id}>
                {(group) => {
                    const at = () => cornerOf(canvas, group().shape);

                    return (
                        <div {...style.attrs(styles.reactions(pixels(at().x), pixels(at().y)))}>
                            <ObjectReactions
                                reference={group().reference}
                                reactions={group().reactions}
                            />
                        </div>
                    );
                }}
            </For>
        </div>
    );
}
