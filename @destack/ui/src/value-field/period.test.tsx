import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { type ActionType, defineObject, field, shareable, timed } from "@destack/object";
import { type JsonValue, PlainDate, type PlainTime, present, TimeZone } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import { ValueInput } from "./index.ts";

/** Meetings, at a time in a zone or on whole days. */
const meeting = defineObject({
    name: "meeting",
    plural: "meetings",
    title: t`${plural(argument("count"), { one: "meeting", other: "meetings" })}`,
    scope: [principal.space],
    fields: {
        when: field.variant({
            timed: {
                title: t`At a time`,
                members: {
                    startsAt: field.time(),
                    endsAt: field.time(),
                    zone: field.string(TimeZone),
                    endZone: field.string(TimeZone),
                },
            },
            days: {
                title: t`All day`,
                members: { startsOn: field.date(), endsOn: field.date() },
            },
        }),
    },
    traits: [
        shareable({}),
        timed({
            in: "when",
            kinds: {
                timed: { start: "startsAt", end: "endsAt", zone: "zone", endZone: "endZone" },
                days: { start: "startsOn", end: "endsOn" },
            },
        }),
    ],
});

/** Draw the input of a value, recording what it gives. */
function draw(type: ActionType, start: JsonValue) {
    const given: (JsonValue | undefined)[] = [];
    const [value, setValue] = createSignal<JsonValue | undefined>(start);
    const { container } = render(() => (
        <ValueInput
            aria-label="When"
            type={type}
            mixed={false}
            value={value()}
            disabled={false}
            onValueChange={(next) => {
                given.push(next);
                setValue(() => next);
            }}
        />
    ));

    return { container, given };
}

/** Read the instant of a time in Zurich in October 2026. */
function zurich(day: number, time: PlainTime): number {
    return TimeZone.instant("Europe/Zurich", PlainDate.of(2026, 10, day), time);
}

test("edit a period's times, days and kind", () => {
    // draw a meeting from ten to twelve in Zurich
    stubPopovers();
    const zones = { zone: "Europe/Zurich", endZone: "Europe/Zurich" };
    const { type } = meeting.fields.when.actionInput("when", "required", meeting.valueType("when"));
    const { container, given } = draw(type, {
        kind: "timed",
        startsAt: zurich(7, "10:00"),
        endsAt: zurich(7, "12:00"),
        ...zones,
    });
    const choose = (index: number, text: string): void => {
        const triggers = container.querySelectorAll<HTMLElement>(
            "[data-slot=dropdown-menu-trigger]",
        );
        present(triggers[index], "the list").click();
        flush();
        const items = [...document.querySelectorAll<HTMLElement>("[data-slot=dropdown-menu-item]")];
        present(
            items.findLast((each) => each.textContent.startsWith(text)),
            `'${text}' in the list`,
        ).click();
        flush();
    };

    // start later, which moves the end, then last eight hours, and take whole days
    choose(0, "10:30 PM");
    choose(1, "6:30 AM");
    present(container.querySelector<HTMLElement>("[role=switch]"), "the switch").click();
    flush();

    expect(given).toEqual([
        { kind: "timed", startsAt: zurich(7, "22:30"), endsAt: zurich(8, "00:30"), ...zones },
        { kind: "timed", startsAt: zurich(7, "22:30"), endsAt: zurich(8, "06:30"), ...zones },
        { kind: "days", startsOn: "2026-10-07", endsOn: "2026-10-08" },
    ]);
});

test("offer the half hours of the last day to a period of days", () => {
    // draw a fair from Wednesday at ten to Friday at noon
    stubPopovers();
    const zones = { zone: "Europe/Zurich", endZone: "Europe/Zurich" };
    const { type } = meeting.fields.when.actionInput("when", "required", meeting.valueType("when"));
    const start = { kind: "timed", startsAt: zurich(7, "10:00"), ...zones };
    const { container, given } = draw(type, { ...start, endsAt: zurich(9, "12:00") });

    // end it half an hour later
    const triggers = container.querySelectorAll<HTMLElement>("[data-slot=dropdown-menu-trigger]");
    present(triggers[1], "the list of ends").click();
    flush();
    const items = [...document.querySelectorAll<HTMLElement>("[data-slot=dropdown-menu-item]")];
    present(
        items.findLast((each) => each.textContent === "12:30 PM"),
        "half past twelve",
    ).click();
    flush();

    expect({ count: items.length, given }).toEqual({
        count: 48,
        given: [{ ...start, endsAt: zurich(9, "12:30") }],
    });
});
