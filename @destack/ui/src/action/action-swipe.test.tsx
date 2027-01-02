import { principal, through } from "@destack/access";
import { t } from "@destack/locale";
import {
    type Action,
    archivable,
    defineAction,
    defineObject,
    field,
    Place,
    selected,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { ActionRegistry, flush, onCleanup, useActions } from "@destack/view";
import { render, wait } from "@destack/view/test";
import { ActionSwipeMark, type ActionSwipeSides, useActionSwipe } from "./index.ts";

/** A chore people finish and archive. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        icon: "circle",
        title: t`chores`,
        scope: [principal.space],
        actions: ["finish"],
        fields: { title: field.string(schema.string().max(100)).labeled(t`title`) },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [archivable({ by: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update(), delete: method.delete() }),
);

/** Rename the selected chores as finished. */
const finish = defineAction({
    name: "chore.finish",
    title: t`Finish`,
    icon: "circle-check",
    input: { chores: selected(chore) },
    call: ({ chores }) => chores.prepare("update", { title: "Finished" }),
});

/** Draw a chore's row that a pointer swipes, recording the actions it runs. */
function drawChore(
    sides?: ActionSwipeSides,
    listed: readonly Action[] = [chore.action("archive"), finish],
) {
    // draw the row with an action of the app and the engine's archiving
    const ran: string[] = [];
    const actions = new ActionRegistry();
    const reference = chore.reference("space-1", "chore-1");
    const Row = () => {
        const swipe = useActionSwipe(sides);
        const registry = useActions();
        for (const action of listed) {
            onCleanup(registry.handle(action, { run: () => void ran.push(action.name) }));
        }

        return (
            <div
                ref={(row) => void registry.place(() => Place.selected([reference]), row)}
                {...swipe.attributes()}
            >
                <ActionSwipeMark swipe={swipe} />
            </div>
        );
    };
    const { container } = render(() => <Row />, { actions });
    flush();
    const row = present(container.querySelector("div"), "the row");

    // press, wait for the row's actions, move sideways and let go
    const swipe = async (distance: number, pointerType = "touch") => {
        const send = (type: string, clientX: number) => {
            row.dispatchEvent(
                new PointerEvent(type, { bubbles: true, clientX, pointerId: 1, pointerType }),
            );
            flush();
        };
        send("pointerdown", 200);
        await wait(0);
        send("pointermove", 200 + distance / 2);
        send("pointermove", 200 + distance);
        const mark = row.querySelector<HTMLElement>("[data-slot=action-swipe-mark]");
        const shown = [mark?.textContent, mark?.dataset["ready"]];
        await wait(200);
        send("pointermove", 200 + distance);
        send("pointerup", 200 + distance);
        await wait(0);

        return [...shown, ran.splice(0)];
    };

    return swipe;
}

test("run a row's first main action to the left and the second to the right", async () => {
    // swipe far to each side, a little, and with a mouse
    const swipe = drawChore();
    const right = await swipe(100);
    const left = await swipe(-100);
    const short = await swipe(30);
    const mouse = await swipe(100, "mouse");

    expect({ right, left, short, mouse }).toEqual({
        right: ["Archive", "", ["chore.archive"]],
        left: ["Finish", "", ["chore.finish"]],
        short: ["Archive", undefined, []],
        mouse: [undefined, undefined, []],
    });
});

test("run no deletion for a swipe", async () => {
    // swipe far to each side of a row with archive and delete
    const swipe = drawChore(undefined, [chore.action("archive"), chore.action("delete")]);
    const right = await swipe(100);
    const left = await swipe(-100);

    expect({ right, left }).toEqual({
        right: [undefined, undefined, []],
        left: ["Archive", "", ["chore.archive"]],
    });
});

test("run the actions a row states for its sides", async () => {
    // swap the two sides
    const swipe = drawChore({ right: finish, left: chore.action("archive") });
    const right = await swipe(100);
    const left = await swipe(-100);

    expect({ right, left }).toEqual({
        right: ["Finish", "", ["chore.finish"]],
        left: ["Archive", "", ["chore.archive"]],
    });
});
