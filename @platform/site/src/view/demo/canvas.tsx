import { t } from "@destack/locale";
import { Submission } from "@destack/object/client";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { brand } from "@destack/theme/brand.stylex";
import { planet, type PlanetSize } from "@destack/theme/planet";
import { swatches } from "@destack/theme/swatch";
import { color, motion, radius, space, weight } from "@destack/theme/tokens.stylex";
import {
    Canvas,
    type CanvasChange,
    CanvasFooter,
    CanvasSelection,
    type CanvasShape,
    CanvasShapes,
    CanvasToolbar,
    CanvasViewport,
} from "@destack/ui/canvas";
import { Emblem } from "@destack/ui/emblem";
import { createUniqueId, For, Show, useLocale } from "@destack/view";
import bull from "../../../content/blog/00-introducing-destack/picasso-bull.jpg?url";
import type { App } from "./app";
import { bufferOf, emblemOf, PLANETS } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Drawing, Task } from "./object";
import { ObjectFollowing } from "./peek";
import { ContactFace, part, People, StateIcon } from "./part";

/** Who draws on the canvas with you. */
const DRAWING = [
    { person: "mia", path: "note" },
    { person: "claude", path: "wide" },
    { person: "chatgpt", path: "task" },
] as const;

/** Draw Canvas: the list of your canvases beside the one open, every tool at hand. */
export function Canvases() {
    // open the first canvas at first
    const demo = useDemo();
    const locale = useLocale();
    const canvases = () => demo().space.canvases.all();
    const canvas = () => canvases().find(({ id }) => id === demo().opened()) ?? canvases()[0];
    const views = (): readonly AppView[] =>
        canvases().map(({ id, title }) => ({ name: id, icon: "palette", title, object: id }));

    // create an empty canvas and open it
    const create = () => {
        // name it
        const { space: store } = demo();
        const created: Drawing = {
            type: "canvas",
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New canvas`),
        };

        // add and open it
        store.canvases.add(created);
        store.log(
            created.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );
        demo().open(created);
    };

    return (
        <AppFrame
            views={views()}
            trail={[locale().render(t.context("title")`Canvas`), canvas()?.title ?? ""]}
            heading={t.context("title")`Canvases`}
            create={{ label: t.context("action")`New canvas`, run: create }}
            actions={
                <>
                    <Show when={canvas()}>{(shown) => <ObjectFollowing id={shown().id} />}</Show>
                    <People ids={DRAWING.map(({ person }) => person)} />
                </>
            }
        >
            <Show when={canvas()?.id} keyed>
                {(id) => <Sheet canvas={id} />}
            </Show>
        </AppFrame>
    );
}

/** Draw the shapes of a canvas, which you draw on. */
function Sheet(properties: { readonly canvas: string }) {
    // apply each change to the space's shapes
    const demo = useDemo();
    const prefix = () => `${properties.canvas}/`;
    const change = (made: CanvasChange) => {
        demo().space.shapes.change((shapes) => changed(shapes, made));

        return new Submission(Promise.resolve(), Promise.resolve());
    };

    // find the task of a card
    const taskOf = ({ form }: CanvasShape) =>
        form.kind === "embed" ? demo().space.tasks.find(form.object.id) : undefined;

    return (
        <Canvas
            shapes={demo()
                .space.shapes.all()
                .filter(({ id }) => id.startsWith(prefix()))}
            name={properties.canvas}
            newId={() => `${prefix()}${demo().space.newId()}`}
            onShapesChange={change}
            xstyle={part.fill}
        >
            <CanvasViewport>
                <CanvasShapes>
                    {(shape) => (
                        <>
                            <Show when={taskOf(shape())}>
                                {(task) => <TaskCard task={task()} />}
                            </Show>
                            <Show when={planetOf(shape())}>
                                {(drawing) => <Drawn size={drawing().size} />}
                            </Show>
                            <Show when={appIn(shape())}>
                                {(app) => (
                                    <span data-emblem={app().name} {...style.attrs(styles.emblem)}>
                                        <Emblem icon={app().icon} color={app().color} />
                                    </span>
                                )}
                            </Show>
                            <Show when={isBull(shape())}>
                                <img src={bull} alt="" {...style.attrs(styles.bull)} />
                            </Show>
                        </>
                    )}
                </CanvasShapes>
                <CanvasSelection />
            </CanvasViewport>
            <Pointers />
            <CanvasFooter data-note="tools">
                <CanvasToolbar />
            </CanvasFooter>
        </Canvas>
    );
}

/** Draw the pointers of the others on the canvas, each under a name in its hue. */
function Pointers() {
    const demo = useDemo();

    return (
        <div aria-hidden="true" {...style.attrs(styles.pointers)}>
            <For each={DRAWING}>
                {({ person, path }) => (
                    <Show when={demo().space.contacts.find(person)}>
                        {(contact) => (
                            <span {...style.attrs(styles.pointer, paths[path])}>
                                <svg viewBox="0 0 20 20" {...style.attrs(styles.arrow)}>
                                    <path
                                        d="M4 2.5v14.5l4-4 2.8 6 2.6-1.2-2.8-5.8H16z"
                                        fill={swatches[contact().hue].solid}
                                        stroke={color.background}
                                        stroke-width="1.5"
                                        stroke-linejoin="round"
                                    />
                                </svg>
                                <span
                                    {...style.attrs(
                                        text.xs,
                                        styles.name(
                                            swatches[contact().hue].solid,
                                            swatches[contact().hue].label,
                                        ),
                                    )}
                                >
                                    {contact().title}
                                </span>
                            </span>
                        )}
                    </Show>
                )}
            </For>
        </div>
    );
}

/** Find the drawing of the planet a shape embeds. */
function planetOf({ form }: CanvasShape) {
    return form.kind === "embed"
        ? PLANETS.find(({ size }) => form.object.id === `planet-${size}`)
        : undefined;
}

/** Find the app whose emblem a shape embeds. */
function appIn({ form }: CanvasShape): App | undefined {
    return form.kind === "embed" ? emblemOf(form.object.id) : undefined;
}

/** Report whether a shape embeds Picasso's bull, from the essay. */
function isBull({ form }: CanvasShape): boolean {
    return form.kind === "embed" && form.object.id === "bull";
}

/** Draw the planet as it shows at a size. */
export function Drawn(properties: { readonly size: PlanetSize }) {
    const id = createUniqueId();
    const drawing = () =>
        planet.draw({
            size: properties.size,
            place: "alone",
            state: "whole",
            ring: "currentColor",
            globe: brand.signal,
            night: brand.space,
            id,
        });

    return <svg viewBox="0 0 32 32" innerHTML={drawing()} {...style.attrs(styles.planet)} />;
}

/** Draw a task as a card on the canvas, live as in every app. */
function TaskCard(properties: { readonly task: Task }) {
    return (
        <div data-chip={properties.task.id} {...style.attrs(text.sm, styles.card)}>
            <span {...style.attrs(styles.title)}>
                <span data-note="card">{properties.task.title}</span>
            </span>
            <span {...style.attrs(styles.meta)}>
                <StateIcon state={properties.task.state} />
                <span {...style.attrs(text.xs, part.quiet, part.grow)}>{properties.task.id}</span>
                <ContactFace id={properties.task.assignee} />
            </span>
        </div>
    );
}

/** Apply a change to shapes: the ones drawn, edited, moved, then removed. */
function changed(shapes: readonly CanvasShape[], change: CanvasChange): readonly CanvasShape[] {
    // add and edit
    const edits = new Map(change.updated.map((edit) => [edit.id, edit]));
    let next = [...shapes, ...change.added].map((shape) => ({ ...shape, ...edits.get(shape.id) }));

    // put each moved shape after its sibling, first for none
    for (const { id, after } of change.moves) {
        const moved = present(
            next.find((shape) => shape.id === id),
            `shape '${id}'`,
        );
        const rest = next.filter((shape) => shape.id !== id);
        const index = after === null ? 0 : rest.findIndex((shape) => shape.id === after) + 1;
        next = rest.toSpliced(index, 0, moved);
    }

    // remove shapes and the shapes inside them
    const removed = new Set(change.removed);

    return next.filter(
        ({ id, parent }) => !removed.has(id) && (parent === null || !removed.has(parent)),
    );
}

/** Move a pointer around the planets, resting at each. */
const wide = style.keyframes({
    "0%, 12%": { insetBlockStart: "22%", insetInlineStart: "52%" },
    "30%, 44%": { insetBlockStart: "58%", insetInlineStart: "60%" },
    "60%, 76%": { insetBlockStart: "40%", insetInlineStart: "74%" },
    "100%": { insetBlockStart: "22%", insetInlineStart: "52%" },
});

/** Move a pointer between the last planet and the note under it. */
const note = style.keyframes({
    "0%, 34%": { insetBlockStart: "72%", insetInlineStart: "83%" },
    "50%, 66%": { insetBlockStart: "46%", insetInlineStart: "86%" },
    "80%, 88%": { insetBlockStart: "62%", insetInlineStart: "70%" },
    "100%": { insetBlockStart: "72%", insetInlineStart: "83%" },
});

/** Move a pointer around the task and the headline. */
const task = style.keyframes({
    "0%, 20%": { insetBlockStart: "80%", insetInlineStart: "22%" },
    "38%, 58%": { insetBlockStart: "24%", insetInlineStart: "26%" },
    "74%, 90%": { insetBlockStart: "66%", insetInlineStart: "32%" },
    "100%": { insetBlockStart: "80%", insetInlineStart: "22%" },
});

/** A reader who prefers reduced motion. */
const REDUCED = "@media (prefers-reduced-motion: reduce)";

/** The path of each pointer. */
const paths = style.create({
    wide: {
        animationDuration: `calc(25 * ${motion.durationLong})`,
        animationName: { default: wide, [REDUCED]: "none" },
        animationTimingFunction: motion.easingStandard,
        insetBlockStart: "22%",
        insetInlineStart: "52%",
    },
    note: {
        animationDuration: `calc(29 * ${motion.durationLong})`,
        animationName: { default: note, [REDUCED]: "none" },
        animationTimingFunction: motion.easingStandard,
        insetBlockStart: "72%",
        insetInlineStart: "83%",
    },
    task: {
        animationDuration: `calc(34 * ${motion.durationLong})`,
        animationName: { default: task, [REDUCED]: "none" },
        animationTimingFunction: motion.easingStandard,
        insetBlockStart: "80%",
        insetInlineStart: "22%",
    },
});

/** The styles of the canvas. */
const styles = style.create({
    bull: { blockSize: "100%", display: "block", inlineSize: "100%", objectFit: "cover" },
    emblem: {
        blockSize: "100%",
        borderRadius: "24%",
        display: "block",
        inlineSize: "100%",
    },
    planet: { blockSize: "100%", display: "block", inlineSize: "100%", overflow: "visible" },
    pointers: { inset: 0, overflow: "clip", pointerEvents: "none", position: "absolute" },
    pointer: { animationIterationCount: "infinite", position: "absolute" },
    arrow: { blockSize: "1.25rem", display: "block", inlineSize: "1.25rem" },
    name: (fill: string, label: string) => ({
        backgroundColor: fill,
        borderRadius: radius.full,
        color: label,
        display: "block",
        marginInlineStart: "0.875rem",
        paddingBlock: "1px",
        paddingInline: space[2],
        whiteSpace: "nowrap",
    }),
    card: {
        blockSize: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: space[3],
    },
    title: { fontWeight: weight.medium },
    meta: { alignItems: "center", display: "flex", gap: space[2] },
});
