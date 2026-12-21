import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionRegistry, flush, For } from "@destack/view";
import { render } from "@destack/view/test";
import { importShapes } from "./action.ts";
import { Canvas, CanvasViewport } from "./canvas.tsx";
import { type CanvasChange, type CanvasShape, CanvasState } from "./state.ts";

/** A box at the top of the canvas, at a left edge. */
function boxAt(x: number): CanvasShape {
    return {
        id: "box",
        parent: null,
        x,
        y: 0,
        rotation: 0,
        isLocked: false,
        style: { color: "gray", fill: "none", dash: "solid", stroke: "medium", text: "medium" },
        label: "box",
        form: { kind: "box", width: 40, height: 40, outline: "rectangle" },
    };
}

test("show a shape written again over its removal while the owner settles both", async () => {
    // hold each write's answer until the test gives it, the owner keeping its box at 0
    const answers: (() => void)[] = [];
    const writes: CanvasChange[] = [];
    let canvas: CanvasState | undefined;
    const { container } = render(() => {
        canvas = new CanvasState({
            shapes: [boxAt(0)],
            name: "Plan",
            newId: () => "copy",
            onShapesChange: (change) => {
                const { promise, resolve } = Promise.withResolvers<void>();
                writes.push(change);
                answers.push(resolve);

                return promise;
            },
        });

        return (
            <For each={canvas.shapes()}>{(shape) => <i>{`${shape.id} ${String(shape.x)}`}</i>}</For>
        );
    });
    const shown = [container.textContent];
    const state = present(canvas, "the canvas");

    // remove the box, then write it again before either write settles
    state.remove(["box"]);
    flush();
    shown.push(container.textContent);
    state.change(boxAt(10));
    flush();
    shown.push(container.textContent);

    // settle the removal, then the write
    present(answers[0], "the removal's answer")();
    await Promise.resolve();
    flush();
    shown.push(container.textContent);
    present(answers[1], "the write's answer")();
    await Promise.resolve();
    flush();
    shown.push(container.textContent);

    // hide the box, show the written box until it settles, then the owner's
    expect([
        shown,
        writes.map(({ updated, removed }) => [updated.map(({ x }) => x), removed]),
    ]).toEqual([
        ["box 0", "", "box 10", "box 10", "box 0"],
        [
            [[], ["box"]],
            [[10], []],
        ],
    ]);
});

test("fail an import of a file that is not a canvas's JSON, drawing nothing", async () => {
    // choose a JSON file of something else at the picker
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function choose(
        this: HTMLInputElement,
    ) {
        const files = [new File(['{"shapes": 1}'], "notes.json", { type: "application/json" })];
        Object.defineProperty(this, "files", { configurable: true, value: files });
        this.dispatchEvent(new Event("change"));
    });
    onTestFinished(() => click.mockRestore());

    // import through the action on an editable canvas
    const actions = new ActionRegistry();
    const writes: CanvasChange[] = [];
    const { container } = render(
        () => (
            <Canvas
                shapes={[]}
                name="Plan"
                newId={() => "shape"}
                onShapesChange={(change) => {
                    writes.push(change);

                    return Promise.resolve();
                }}
            >
                <CanvasViewport />
            </Canvas>
        ),
        { actions },
    );
    const viewport = container.querySelector("[data-slot=canvas-viewport]");
    const failure = await actions.run(importShapes, viewport).catch(String);

    expect({ failure, writes }).toEqual({
        failure: "TypeError: file is invalid: not the JSON of a canvas",
        writes: [],
    });
});
