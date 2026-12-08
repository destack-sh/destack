import { expect, test } from "@destack/test";
import { MOTION_SCALE } from "@destack/theme";
import { startViewTransition } from "./index.ts";

test("morph elements in scope across a render", async () => {
    // give the scope a transition of its own, recording each step
    const scope = document.createElement("div");
    const items = [document.createElement("span"), document.createElement("span")];
    scope.append(...items);
    document.body.append(scope);
    const steps: string[] = [];
    const names = (): string =>
        items.map((item) => String(item.hasAttribute("data-view-transition-morph"))).join(",");
    Object.assign(scope, {
        startViewTransition: (update: () => void) => {
            steps.push(`start ${names()}`);
            update();

            return { ready: Promise.resolve(), finished: Promise.resolve() };
        },
    });
    Object.assign(document, { startViewTransition: () => steps.push("page") });

    // run a change that rewrites the elements' style, as a render does, then read the marks
    const update = (): void => {
        items.forEach((item) => item.setAttribute("style", "color: red"));
        steps.push(`update ${names()}`);
    };
    await startViewTransition(scope, update, items);
    steps.push(`finished ${names()}`);

    // the scope ran it, the elements marked to morph until it finished
    expect(steps).toEqual(["start true,true", "update true,true", "finished false,false"]);
    Reflect.deleteProperty(document, "startViewTransition");
    scope.remove();
});

test("morph the element showing a key into the one showing it after a change", async () => {
    // give the scope a transition of its own, a source and its preview after it showing one key
    const scope = document.createElement("div");
    const [source, preview, item] = [keyed("a"), keyed("a"), keyed("a")];
    scope.append(source, preview);
    document.body.append(scope);
    const steps: string[] = [];
    const named = (): string =>
        [source, preview, item]
            .map((each) => each.getAttribute("data-view-transition-group") ?? "-")
            .join(",");
    Object.assign(scope, {
        startViewTransition: (update: () => Promise<void>) => {
            steps.push(`start ${named()}`);
            const done = update().then(() => steps.push(`updated ${named()}`));

            return { ready: done, finished: done };
        },
    });
    Object.assign(document, { startViewTransition: () => steps.push("page") });

    // render the item in place of both, then read the names once it finishes
    await startViewTransition(scope, () => scope.replaceChildren(item), []);
    steps.push(`finished ${named()}`);

    // the preview, last in order, showed the key, its name going to the item and let go at the end
    expect(steps).toEqual([
        "start -,data-view-transition-group-0,-",
        "updated -,-,data-view-transition-group-0",
        "finished -,-,-",
    ]);
    Reflect.deleteProperty(document, "startViewTransition");
    scope.remove();
});

test("skip motion when reduced", async () => {
    const scope = document.createElement("div");
    scope.style.setProperty(MOTION_SCALE, "0");
    document.body.append(scope);
    const steps: string[] = [];
    Object.assign(scope, { startViewTransition: () => steps.push("transition") });
    Object.assign(document, { startViewTransition: () => steps.push("page") });

    await startViewTransition(scope, () => steps.push("update"), []);

    expect(steps).toEqual(["update"]);
    Reflect.deleteProperty(document, "startViewTransition");
    scope.remove();
});

/** Make an element showing a key. */
function keyed(key: string): HTMLElement {
    const element = document.createElement("span");
    element.setAttribute("data-view-transition-key", key);

    return element;
}
