import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { expect, test } from "@destack/test";
import { Driver } from "@destack/test/scenario";
import { createSignal, onCleanup } from "../solid/reactive.ts";
import { defineAction } from "@destack/object";
import { useActions } from "../page/action.ts";
import { ViewDriver } from "./driver.ts";

/** A counter, a field and a scrolling list that record what a person does to them. */
function Panel() {
    const [count, setCount] = createSignal(0);
    const [events, setEvents] = createSignal<readonly string[]>([]);
    const note = (event: string) => setEvents((current) => [...current, event]);

    return (
        <div>
            <button
                type="button"
                onClick={() => setCount((current) => current + 1)}
                onContextMenu={() => note("menu")}
                onKeyDown={(event) => note(`key ${event.key}`)}
                onPointerDown={(event) => note(`down ${event.pointerType} ${String(event.button)}`)}
                onPointerUp={() => note("up")}
            >
                Count {count()}
            </button>
            <input
                aria-label="Name"
                onInput={(event) => note(`typed ${event.currentTarget.value}`)}
            />
            <ul
                aria-label="Lines"
                style={{ overflow: "auto", height: "40px" }}
                onScroll={(event) => note(`scrolled ${String(event.currentTarget.scrollTop)}`)}
                onWheel={(event) => note(`wheel ${String(event.deltaY)}`)}
            >
                <li>one</li>
                <li>two</li>
            </ul>
            <output>{events().join(", ")}</output>
        </div>
    );
}

/** Count up by one, from anywhere on the page. */
const bump = defineAction({
    name: "bump",
    title: t`Bump`,
    icon: "circle",
    keybinding: "mod+j",
    focus: "any",
});

/** A count the bump action raises, and a control that runs it. */
function Bumper() {
    const [count, setCount] = createSignal(0);
    const actions = useActions();
    onCleanup(actions.handle(bump, { run: () => void setCount((current) => current + 1) }));

    return (
        <button
            type="button"
            data-action={bump.name}
            onClick={(event) => actions.start(bump, event.currentTarget)}
        >
            Bumped {count()}
        </button>
    );
}

/** The bumper as a scenario a driver starts. */
const bumper = defineScenario({
    of: Bumper,
    name: "bumper",
    render: () => <Bumper />,
});

/** The panel as a scenario a driver starts. */
const panel = defineScenario({
    of: Panel,
    name: "panel",
    render: () => <Panel />,
});

test("play scenario steps", async () => {
    // click the counter, press a key on it, fill the field, hold the secondary button and turn the wheel
    await using driver = await Driver.start(panel, ViewDriver);
    const counter = { role: "button" };
    await driver.act({ click: counter });
    await driver.act({ press: "ArrowDown", target: counter });
    await driver.act({ fill: { label: "Name" }, value: "Ada" });
    await driver.act({ pointerMove: counter });
    await driver.act({ pointerDown: { button: "secondary" } });
    await driver.act({ pointerUp: {} });
    await driver.act({ pointerMove: { text: "one" } });
    await driver.act({ wheel: { deltaY: 30 } });

    expect({
        name: driver.observe({ name: counter }),
        value: driver.observe({ value: { label: "Name" } }),
        events: driver.observe({ text: { css: "output" } }),
    }).toEqual({
        name: "Count 1",
        value: "Ada",
        events: "down mouse 0, up, key ArrowDown, typed Ada, down mouse 2, up, menu, wheel 30, scrolled 30",
    });
});

test("press as pen or finger", async () => {
    // press the counter with each kind of pointer
    const events: unknown[] = [];
    for (const pointer of ["pen", "touch"] as const) {
        await using driver = await Driver.start({ ...panel, globals: { pointer } }, ViewDriver);
        await driver.act({ click: { role: "button" } });
        events.push(driver.observe({ text: { css: "output" } }));
    }

    expect(events).toEqual(["down pen 0, up", "down touch 0, up"]);
});

test("run actions by key, control and call", async () => {
    // run the bump once in each way the page runs actions
    const names: unknown[] = [];
    for (const action of ["key", "control", "call"] as const) {
        await using driver = await Driver.start({ ...bumper, globals: { action } }, ViewDriver);
        await driver.act({ run: "bump" });
        names.push(driver.observe({ name: { role: "button" } }));
    }

    expect(names).toEqual(["Bumped 1", "Bumped 1", "Bumped 1"]);
});

test("refuse running an action the page lacks", async () => {
    await using driver = await Driver.start(bumper, ViewDriver);

    await expect(driver.act({ run: "lost" })).rejects.toThrow(
        new TypeError("the page runs '0' actions 'lost' there"),
    );
});

test("refuse reading where elements sit", async () => {
    await using driver = await Driver.start(panel, ViewDriver);

    expect(() => driver.observe({ starts: { role: "button" } })).toThrow(
        new TypeError(
            "observation 'starts' is invalid: only .browser.scenario.tsx files lay out the page",
        ),
    );
});
