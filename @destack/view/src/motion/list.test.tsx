import { createRoot, createSignal, flush } from "solid-js";
import { expect, onTestFinished, test } from "@destack/test";
import { wait } from "../test/index.ts";
import { ListTransition } from "./list.ts";

test("draw an item until its motions end", async () => {
    const { set, drawn, finish } = drawItems(["a", "b", "c"]);
    const steps = [drawn()];

    // drop the middle one, then end its motion
    set(["a", "c"]);
    steps.push(drawn());
    await finish("b");
    steps.push(drawn());

    // return it, then end its motion
    set(["a", "b", "c"]);
    steps.push(drawn());
    await finish("b");
    steps.push(drawn());

    expect(steps).toEqual(["a b c", "a b:leave:inert:marked c", "a c", "a b:join c", "a b c"]);
});

test("return an item that leaves", async () => {
    // return the item during its motion, then end both motions in order
    const { set, drawn, finish } = drawItems(["a", "b"]);
    set(["a"]);
    const leave = finish("b");
    set(["a", "b"]);
    await leave;
    const joining = drawn();
    await finish("b");

    expect([joining, drawn()]).toEqual(["a b:join", "a b"]);
});

test("end the motions of several items at once", async () => {
    // drop two items, whose motions end together
    const { set, drawn, finish } = drawItems(["a", "b", "c"]);
    set(["b"]);
    const leaving = drawn();
    await Promise.all([finish("a"), finish("c")]);

    expect([leaving, drawn()]).toEqual(["a:leave:inert:marked b c:leave:inert:marked", "b"]);
});

/** Draw a list of keys, with a motion of each element that a test ends. */
function drawItems(first: readonly string[]) {
    return createRoot((dispose) => {
        onTestFinished(dispose);

        // give each element a motion per change
        const [list, setList] = createSignal(first);
        const transition = new ListTransition(list, (key) => key);
        const motions = new Map<string, PromiseWithResolvers<void>>();
        const draw = (key: string) => {
            const element = document.createElement("span");
            Object.assign(element, {
                getAnimations: () => {
                    const motion = Promise.withResolvers<void>();
                    motions.set(key, motion);

                    return [{ finished: motion.promise }];
                },
            });
            transition.attributes(key).ref(element);
        };
        first.forEach(draw);
        flush();

        return {
            set: (keys: readonly string[]) => {
                keys.forEach(draw);
                setList(keys);
                flush();
            },
            drawn: () =>
                transition
                    .items()
                    .map((key) => {
                        // read the motion, and whether the element refuses input
                        const { inert, "data-leaving": leaving } = transition.attributes(key);
                        const marks = [inert ? "inert" : "", leaving === "" ? "marked" : ""];

                        return [key, transition.motion(key), ...marks].filter(Boolean).join(":");
                    })
                    .join(" "),
            finish: async (key: string) => {
                motions.get(key)?.resolve();
                await wait(0);
                flush();
            },
        };
    });
}
