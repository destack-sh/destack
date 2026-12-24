import { Locale, Localization } from "@destack/locale";
import { type PartialDate, PlainDate, TimeZone } from "@destack/schema";
import { expect, test } from "@destack/test";
import { flush, type JSX, LocaleContext, useEnvironment } from "@destack/view";
import { markup, press, render } from "@destack/view/test";
import { Field, FieldDescription, FieldLabel } from "../field/index.ts";
import { DateField } from "./index.ts";

/** Render an element in a locale. */
function drawIn(tag: string, element: () => JSX.Element): HTMLElement {
    return render(() => (
        <LocaleContext value={() => Localization.of(Locale.parse(tag), [], { timeZone: "UTC" })}>
            {element()}
        </LocaleContext>
    )).container;
}

/** Focus the segment of a part in a container. */
function focus(container: Element, kind: string): void {
    container.querySelector<HTMLElement>(`[data-segment=${kind}]`)?.focus();
}

/** Press keys on the focused element in turn. */
function type(...keys: string[]): void {
    for (const key of keys) {
        press(key);
        flush();
    }
}

/** Read the part the focused segment edits. */
function focusedSegment(): string | undefined {
    return document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset["segment"]
        : undefined;
}

/** The markup of an empty segment of a part, named and bounded. */
function emptySegment(kind: string, name: string, max: number, placeholder: string): string {
    return (
        `<span role="spinbutton" tabindex="0" contenteditable="true" inputmode="numeric" enterkeyhint="next" spellcheck="false" autocorrect="off" autocapitalize="none" aria-label="${name}" aria-valuemin="1" aria-valuemax="${String(max)}" aria-valuetext="Empty" ` +
        `data-slot="segment" data-segment="${kind}" data-placeholder="">${placeholder}</span>`
    );
}

/** The markup of a literal between segments. */
function literal(text: string): string {
    return `<span aria-hidden="true" data-slot="segment-literal">${text}</span>`;
}

test("lay out segments by locale", () => {
    const american = drawIn("en-US", () => <DateField aria-label="Due" />);
    const austrian = drawIn("de-AT", () => <DateField aria-label="Due" />);
    expect([markup(american), markup(austrian)]).toEqual([
        '<div role="group" data-slot="date-field" aria-label="Due">' +
            emptySegment("month", "Month", 12, "mm") +
            literal("/") +
            emptySegment("day", "Day", 31, "dd") +
            literal("/") +
            emptySegment("year", "Year", 9999, "yyyy") +
            "</div>",
        '<div role="group" data-slot="date-field" aria-label="Due">' +
            emptySegment("day", "Day", 31, "dd") +
            literal(".") +
            emptySegment("month", "Month", 12, "mm") +
            literal(".") +
            emptySegment("year", "Year", 9999, "yyyy") +
            "</div>",
    ]);
});

test("take a day without its year where the year is optional", () => {
    // type the leap day, then its year, then clear the year
    const changes: (PartialDate | undefined)[] = [];
    const container = drawIn("en-US", () => (
        <DateField
            isYearOptional
            aria-label="Birthday"
            onValueChange={(value) => changes.push(value)}
        />
    ));
    focus(container, "month");
    type("2", "2", "9", "1", "9", "8", "8", "Backspace");
    const year = container.querySelector("[data-segment=year]");

    expect([changes, container.textContent, year?.getAttribute("aria-label")]).toEqual([
        ["02-29", "1988-02-29", "02-29"],
        "02/29/yyyy",
        "Year (optional)",
    ]);
});

test("type a date digit by digit", () => {
    const changes: (PlainDate | undefined)[] = [];
    const container = drawIn("en-US", () => (
        <DateField aria-label="Due" onValueChange={(value) => changes.push(value)} />
    ));
    focus(container, "month");
    type("1");
    const afterOne = focusedSegment();
    type("0", "7", "2", "0", "2");
    const beforeLast = [...changes];
    type("6");
    const month = container.querySelector("[data-segment=month]");
    expect([
        afterOne,
        beforeLast,
        changes,
        focusedSegment(),
        month?.getAttribute("aria-valuenow"),
        month?.getAttribute("aria-valuetext"),
        container.textContent,
    ]).toEqual(["month", [], ["2026-10-07"], "year", "10", "October", "10/07/2026"]);
});

test("step segments with arrows", () => {
    const changes: (PlainDate | undefined)[] = [];
    const container = drawIn("en-US", () => (
        <DateField
            aria-label="Due"
            defaultValue={"2026-12-31"}
            onValueChange={(value) => changes.push(value)}
        />
    ));
    focus(container, "month");
    type("ArrowUp", "ArrowDown", "ArrowDown");
    const impossible = container.textContent;
    focus(container, "day");
    type("Backspace");
    expect([changes, impossible, container.textContent]).toEqual([
        ["2026-01-31", "2026-12-31", undefined],
        "11/31/2026",
        "11/dd/2026",
    ]);
});

test("move segments right to left", () => {
    const container = drawIn("he-IL", () => <DateField aria-label="Due" />);
    const order = [...container.querySelectorAll<HTMLElement>("[role=spinbutton]")].map(
        (segment) => segment.dataset["segment"],
    );
    focus(container, "day");
    type("ArrowLeft");
    const left = focusedSegment();
    type("ArrowLeft", "ArrowRight", "ArrowRight");
    expect([order, left, focusedSegment()]).toEqual([["day", "month", "year"], "month", "day"]);
});

test("label the group by its field", () => {
    const container = drawIn("en-US", () => (
        <Field invalid>
            <FieldLabel>Due</FieldLabel>
            <DateField />
            <FieldDescription>The day the task is due.</FieldDescription>
        </Field>
    ));
    const label = container.querySelector("[data-slot=field-label]");
    const group = container.querySelector("[role=group][data-slot=date-field]");
    const description = container.querySelector("[data-slot=field-description]");
    expect([
        group?.getAttribute("aria-labelledby") === label?.id,
        label?.hasAttribute("for"),
        group?.getAttribute("aria-describedby") === description?.id,
        group?.getAttribute("aria-invalid"),
    ]).toEqual([true, false, true, "true"]);
});

test("finish a short segment on blur", () => {
    const changes: (PlainDate | undefined)[] = [];
    const container = drawIn("en-US", () => (
        <DateField
            aria-label="Due"
            defaultValue={"2026-10-07"}
            onValueChange={(value) => changes.push(value)}
        />
    ));
    focus(container, "month");
    type("1");
    const typing = [...changes];
    focus(container, "day");
    flush();
    expect([typing, changes]).toEqual([[], ["2026-01-07"]]);
});

test("type a day as a word", () => {
    // type a word, then a digit
    const changes: (PlainDate | undefined)[] = [];
    let tomorrow: PlainDate | undefined;
    const container = drawIn("en-US", () => {
        const today = TimeZone.date("UTC", useEnvironment().clock.now());
        tomorrow = PlainDate.add(today, { days: 1 });

        return (
            <DateField
                aria-label="Due"
                defaultValue={"2020-10-07"}
                onValueChange={(value) => changes.push(value)}
            />
        );
    });
    focus(container, "month");
    type("t", "o", "m", "o", "r", "r", "o", "w");
    expect([changes, focusedSegment()]).toEqual([[tomorrow], "month"]);
});
