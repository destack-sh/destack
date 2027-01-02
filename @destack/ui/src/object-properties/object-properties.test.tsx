import { none, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type ObjectRow, timed } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { Scope } from "@destack/sync";
import { present } from "@destack/schema";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { ActionHost, ActionRegistry, createSignal, flush, untrack } from "@destack/view";
import { render, wait } from "@destack/view/test";
import { ObjectDetailLines, ObjectProperty, ObjectPropertyLines } from "./index.ts";
import { PropertyLockContext } from "./object-properties.tsx";

/** A shape set by its position, size, turn, lock and name. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: Scope.universe.id,
        fields: {
            name: field.string().labeled(t`name`),
            x: field.number().labeled(t`x`),
            y: field.number().labeled(t`y`),
            width: field.number().labeled(t`width`),
            height: field.number().labeled(t`height`),
            rotation: field.number().labeled(t`rotation`),
            isLocked: field
                .boolean({
                    false: { title: t`Unlocked`, icon: "lock-open" },
                    true: { title: t`Locked`, icon: "lock" },
                })
                .labeled(t`locked`),
            isClosed: field.boolean().labeled(t`closed`),
            depth: field.number().labeled(t`depth`),
            fill: field.string().labeled(t`fill`),
            source: field
                .string()
                .optional()
                .immutable()
                .labeled(t`source`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

/** Attach a person to the actions, as every page does before it renders. */
function attach(): ActionRegistry {
    // let go of them with the test
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    const person = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000001",
    );
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: Scope.universe.id,
            person,
            installation: "installation-1",
        },
        attaching.signal,
    );

    return actions;
}

test("pair neighbouring small values into lines", () => {
    const lines = ObjectProperty.lines(shape, [
        "name",
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "isLocked",
        "isClosed",
        "depth",
    ]);

    // pair numbers and booleans with their own titles, and set every other field alone
    expect(lines).toEqual([
        ["name"],
        ["x", "y"],
        ["width", "height"],
        ["rotation", "isLocked"],
        ["isClosed"],
        ["depth"],
    ]);
});

test("set the fields on the rows it shows", async () => {
    const actions = attach();

    // draw a shape's lines with no place around them
    const row = { id: "shape-1", scope: Scope.universe.id, name: "Disc", fill: "red" };
    const { container } = render(() => <ObjectPropertyLines object={shape} rows={[row]} />, {
        actions,
    });
    await wait(0);

    // expect the fill's pill to set the shown shape
    const pill = container.querySelector("[data-slot=action-select]");
    expect(actions.targets(shape.setter("fill"), pill)).toEqual([
        shape.reference(Scope.universe.id, "shape-1"),
    ]);
});

test("show the values of the rows at once", async () => {
    // draw a filled shape beside an empty one, then both, on a page that reads no objects
    const row = { id: "shape-1", scope: Scope.universe.id, fill: "red" };
    const empty = { id: "shape-2", scope: Scope.universe.id, fill: null };
    const shown = [];
    for (const rows of [[row], [empty], [row, empty]]) {
        const { container } = render(() => <ObjectPropertyLines object={shape} rows={rows} />, {
            actions: attach(),
        });
        await wait(0);
        shown.push(container.querySelector("[data-slot=action-select]")?.textContent);
    }

    expect(shown).toEqual(["red", "Set", "Mixed"]);
});

test("list a property once it has a value", () => {
    // draw a shape without a depth
    const [row, setRow] = createSignal<ObjectRow>({
        id: "shape-1",
        scope: Scope.universe.id,
        fill: "red",
    });
    const { container } = render(() => <ObjectDetailLines object={shape} rows={[row()]} />, {
        actions: attach(),
    });
    const isListed = () =>
        [...container.querySelectorAll("[data-slot=object-properties-values] *")].some(
            (element) => element.textContent === "Depth",
        );

    // set the depth, then clear it
    const listed = [undefined, 3, null].map((depth) => {
        setRow({ ...untrack(row), ...(depth === undefined ? {} : { depth }) });
        flush();

        return isListed();
    });

    // expect the line to stay once emptied
    expect(listed).toEqual([false, true, true]);
});

test("leave out a field that nobody sets while no row has a value", () => {
    const labels = [null, "import"].map((source) => {
        const { container } = render(
            () => (
                <ObjectProperty
                    object={shape}
                    rows={[{ id: "shape-1", scope: Scope.universe.id, source }]}
                    name="source"
                />
            ),
            { actions: attach() },
        );

        return container.textContent;
    });

    expect(labels).toEqual(["", "Sourceimport"]);
});

/** Letters, waiting or sent. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: Scope.universe.id,
        fields: {
            state: field
                .variant({
                    waiting: { title: t`Waiting`, members: { reason: field.string().optional() } },
                    sent: { title: t`Sent`, members: { by: field.string().optional() } },
                })
                .labeled(t`state`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

test("write a variant's other kind whole", async () => {
    // draw a waiting letter's state, whose setter records what it takes
    const actions = attach();
    const given: unknown[] = [];
    const state = { kind: "waiting", reason: "no stamp" };
    const row = { id: "letter-1", scope: Scope.universe.id, state };
    const setter = letter.setter("state");
    onTestFinished(actions.handle(setter, { run: ({ values }) => void given.push(values) }));
    const { container } = render(() => <ObjectPropertyLines object={letter} rows={[row]} />, {
        actions,
    });
    await wait(0);

    // take the other kind
    [...container.querySelectorAll<HTMLElement>("[role=radio]")]
        .find((each) => each.textContent === "Sent")
        ?.click();
    await wait(0);

    // expect the kind alone, without the other's members cleared
    expect(given).toEqual([
        { id: [letter.reference(Scope.universe.id, "letter-1")], state: { kind: "sent" } },
    ]);
});

test("retain a number once the page ends", async () => {
    // draw a shape's width whose write fails
    const actions = attach();
    const [isEnded, setEnded] = createSignal(false);
    vi.spyOn(actions, "isEnded").mockImplementation(isEnded);
    const answer = Promise.withResolvers<void>();
    const writes: unknown[] = [];
    const run = ({ values }: { readonly values: JsonObject }) => {
        writes.push(values["width"]);

        return answer.promise;
    };
    onTestFinished(actions.handle(shape.setter("width"), { run }));
    const row = { id: "shape-1", scope: Scope.universe.id, width: 10 };
    const [rows, setRows] = createSignal([row]);
    const { container } = render(
        () => (
            <ObjectPropertyLines object={shape} rows={rows()} filter={(name) => name === "width"} />
        ),
        { actions },
    );
    await wait(0);
    const input = present(container.querySelector<HTMLInputElement>("input"), "the width");
    input.focus();
    input.value = "25";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await wait(0);
    setEnded(true);
    answer.reject(new DOMException("a later page leads", "AbortError"));
    await wait(0);
    flush();
    input.blur();
    await wait(0);
    const retained = { value: input.value, isReadonly: input.readOnly };

    // show another shape in the same field
    setRows([{ ...row, id: "shape-2", width: 40 }]);
    await wait(0);
    const other = container.querySelector("input")?.value;

    expect({ retained, other, writes }).toEqual({
        retained: { value: "25", isReadonly: true },
        other: "40",
        writes: [25],
    });
});

/** Rooms, whose fields a lock leaves as text. */
const room = defineObject(
    {
        name: "room",
        plural: "rooms",
        title: t`${plural(argument("count"), { one: "room", other: "rooms" })}`,
        scope: Scope.universe.id,
        fields: {
            kind: field
                .variant({
                    office: { title: t`Office`, members: {} },
                    hall: {
                        title: t`Hall`,
                        members: { seats: field.number().labeled(t`seats`) },
                    },
                })
                .labeled(t`kind`),
            floor: field.number().labeled(t`floor`),
            area: field.number().labeled(t`area`),
            door: field
                .enum({ open: { title: t`Open` }, shut: { title: t`Shut` } })
                .labeled(t`door`),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

test("show locked fields as text", async () => {
    // draw a hall alone, then inside a lock
    const row = {
        id: "room-1",
        scope: Scope.universe.id,
        kind: { kind: "hall", seats: 40 },
        floor: 2,
        area: 90,
        door: "open",
    };
    const shown = [];
    for (const isLocked of [false, true]) {
        const { container } = render(
            () => (
                <PropertyLockContext value={() => isLocked}>
                    <ObjectPropertyLines object={room} rows={[row]} />
                </PropertyLockContext>
            ),
            { actions: attach() },
        );
        await wait(0);
        shown.push({
            text: isLocked ? container.textContent : undefined,
            controls: container.querySelectorAll("button, input, [role=radio]").length > 0,
        });
    }

    expect(shown).toEqual([
        { text: undefined, controls: true },
        { text: "KindHall · Seats: 40Floor2Area90DoorOpen", controls: false },
    ]);
});

/** Meetings, at a time or on whole days. */
const meeting = defineObject(
    {
        name: "meeting",
        plural: "meetings",
        title: t`${plural(argument("count"), { one: "meeting", other: "meetings" })}`,
        scope: Scope.universe.id,
        fields: {
            when: field
                .variant({
                    timed: {
                        title: t`At a time`,
                        members: { startsAt: field.time(), endsAt: field.time() },
                    },
                    days: {
                        title: t`All day`,
                        members: { startsOn: field.date(), endsOn: field.date() },
                    },
                })
                .labeled(t`when`),
        },
        access: { permissions: { read: none(), write: none() } },
        traits: [
            timed({
                in: "when",
                kinds: {
                    timed: { start: "startsAt", end: "endsAt" },
                    days: { start: "startsOn", end: "endsOn" },
                },
            }),
        ],
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

test("turn a time into whole days", async () => {
    // draw a meeting's time on its page, whose setter records what it takes
    const actions = attach();
    const given: unknown[] = [];
    const when = { kind: "timed", startsAt: 0, endsAt: 3_600_000 };
    const row = { id: "meeting-1", scope: Scope.universe.id, when };
    const setter = meeting.setter("when");
    onTestFinished(actions.handle(setter, { run: ({ values }) => void given.push(values) }));
    const { container } = render(() => <ObjectPropertyLines object={meeting} rows={[row]} />, {
        actions,
    });
    await wait(0);

    // offer no time zone, as the meeting stores none
    expect(container.querySelector("[aria-label^='Time zone']")).toBeNull();

    // take whole days
    container.querySelector<HTMLElement>("[role=switch]")?.click();
    await wait(0);

    // expect the days alone, without the times cleared
    expect(given).toEqual([
        {
            id: [meeting.reference(Scope.universe.id, "meeting-1")],
            when: { kind: "days", startsOn: "1970-01-01", endsOn: "1970-01-01" },
        },
    ]);
});

/** Refer to a meeting as an action does. */
function reference(id: string) {
    return [meeting.reference(Scope.universe.id, id)];
}

/** Draw meetings at some times, whose setter records what it takes. */
async function drawMeetings(times: readonly JsonObject[]) {
    const actions = attach();
    const given: unknown[] = [];
    const rows = times.map((when, index) => ({
        id: `meeting-${index}`,
        scope: Scope.universe.id,
        when,
    }));
    const setter = meeting.setter("when");
    onTestFinished(actions.handle(setter, { run: ({ values }) => void given.push(values) }));
    const { container } = render(() => <ObjectPropertyLines object={meeting} rows={rows} />, {
        actions,
    });
    await wait(0);

    return { container, given };
}

test("leave each of several meetings its days as they turn to whole days", async () => {
    // draw meetings that share a start, and one of whole days already
    const day = Date.UTC(2026, 9, 7, 10);
    const { container, given } = await drawMeetings([
        { kind: "timed", startsAt: day, endsAt: day + 3_600_000 },
        { kind: "timed", startsAt: day, endsAt: day + 86_400_000 },
        { kind: "days", startsOn: "2026-10-12", endsOn: "2026-10-13" },
    ]);

    // open the fields, which writes nothing
    const mixed = container.querySelector<HTMLElement>("button");
    const label = mixed?.textContent;
    mixed?.click();
    await wait(0);
    const opened = [...given];

    // take whole days
    container.querySelector<HTMLElement>("[role=switch]")?.click();
    await wait(0);
    expect({ label, opened, given }).toEqual({
        label: "Mixed",
        opened: [],
        given: [
            {
                id: reference("meeting-0"),
                when: { kind: "days", startsOn: "2026-10-07", endsOn: "2026-10-07" },
            },
            {
                id: reference("meeting-1"),
                when: { kind: "days", startsOn: "2026-10-07", endsOn: "2026-10-08" },
            },
            {
                id: reference("meeting-2"),
                when: { kind: "days", startsOn: "2026-10-12", endsOn: "2026-10-13" },
            },
        ],
    });
});

test("turn several meetings of whole days to times", async () => {
    // draw two meetings of whole days, and open the fields of their kind
    const { container, given } = await drawMeetings([
        { kind: "days", startsOn: "2026-10-07", endsOn: "2026-10-07" },
        { kind: "days", startsOn: "2026-10-07", endsOn: "2026-10-09" },
    ]);
    container.querySelector<HTMLElement>("button")?.click();
    await wait(0);

    // turn whole days off, which starts each on its first day at nine
    const toggle = container.querySelector<HTMLElement>("[role=switch]");
    const isWhole = toggle?.getAttribute("aria-checked");
    toggle?.click();
    await wait(0);
    const startsAt = Date.UTC(2026, 9, 7, 9);
    const when = { kind: "timed", startsAt, endsAt: startsAt + 3_600_000 };
    expect({ isWhole, given }).toEqual({
        isWhole: "true",
        given: [
            { id: reference("meeting-0"), when },
            { id: reference("meeting-1"), when },
        ],
    });
});
