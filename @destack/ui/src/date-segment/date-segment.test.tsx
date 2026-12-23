import { SimulatedClock } from "@destack/environment/simulation";
import { Locale, Localization } from "@destack/locale";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { press, render } from "@destack/view/test";
import {
    DateFormat,
    DateSegmentGroup,
    type DateSegmentLayout,
    type DateSegmentKind,
    type DateSegmentValues,
} from "./index.ts";

/** A clock of hours and minutes, which steps an empty segment from 9:30. */
const CLOCK: DateSegmentLayout = {
    layout: [
        { type: "hour", value: "" },
        { type: "literal", value: ":" },
        { type: "minute", value: "" },
    ],
    limits: (kind) => (kind === "hour" ? [0, 23] : [0, 59]),
    text: (_kind, value) => String(value).padStart(2, "0"),
    valueText: (kind, value) => `${String(value)} ${kind}`,
    name: (kind) => kind,
    now: (kind) => (kind === "hour" ? 9 : 30),
    dayOf: () => undefined,
};

/** A step of a walk through the segments: the key, the values after it and the focused segment. */
interface Step {
    /** The key pressed. */
    readonly key: string;
    /** The values after the key. */
    readonly values: DateSegmentValues;
    /** Whether the focused segment still takes more digits. */
    readonly isTyping: boolean;
    /** The segment with the focus after the key. */
    readonly focused: string | undefined;
}

/** Render a clock from values, focus a segment and press keys in turn, reading each step. */
function walk(start: DateSegmentValues, kind: DateSegmentKind, keys: readonly string[]): Step[] {
    // render the clock over values it follows
    const [values, setValues] = createSignal(start);
    let isTyping = false;
    const { container } = render(() => (
        <DateSegmentGroup
            aria-label="Time"
            format={CLOCK}
            values={values()}
            onValuesChange={(next, typing) => {
                setValues(next);
                isTyping = typing;
            }}
        />
    ));
    container.querySelector<HTMLElement>(`[data-segment=${kind}]`)?.focus();

    // press each key on the focused segment
    return keys.map((key) => {
        press(key);
        flush();
        const focused = document.activeElement;

        return {
            key,
            values: values(),
            isTyping,
            focused: focused instanceof HTMLElement ? focused.dataset["segment"] : undefined,
        };
    });
}

test("step an empty segment from now", () => {
    expect(walk({ minute: 59 }, "hour", ["ArrowUp", "ArrowDown", "Tab"])).toEqual([
        { key: "ArrowUp", values: { minute: 59, hour: 9 }, isTyping: false, focused: "hour" },
        { key: "ArrowDown", values: { minute: 59, hour: 8 }, isTyping: false, focused: "hour" },
        { key: "Tab", values: { minute: 59, hour: 8 }, isTyping: false, focused: "hour" },
    ]);
    expect(walk({ hour: 23, minute: 0 }, "hour", ["ArrowUp", "ArrowRight", "ArrowDown"])).toEqual([
        { key: "ArrowUp", values: { minute: 0, hour: 0 }, isTyping: false, focused: "hour" },
        { key: "ArrowRight", values: { minute: 0, hour: 0 }, isTyping: false, focused: "minute" },
        { key: "ArrowDown", values: { hour: 0, minute: 59 }, isTyping: false, focused: "minute" },
    ]);
});

test("type digits into a segment", () => {
    expect(walk({}, "hour", ["1", "4", "7", "ArrowLeft", "2", "5"])).toEqual([
        { key: "1", values: { hour: 1 }, isTyping: true, focused: "hour" },
        { key: "4", values: { hour: 14 }, isTyping: false, focused: "minute" },
        { key: "7", values: { hour: 14, minute: 7 }, isTyping: false, focused: "minute" },
        { key: "ArrowLeft", values: { hour: 14, minute: 7 }, isTyping: false, focused: "hour" },
        { key: "2", values: { minute: 7, hour: 2 }, isTyping: true, focused: "hour" },
        { key: "5", values: { minute: 7, hour: 5 }, isTyping: false, focused: "minute" },
    ]);
});

test("clear a segment on Backspace", () => {
    expect(walk({ hour: 9, minute: 30 }, "minute", ["Backspace", "4", "ArrowLeft"])).toEqual([
        { key: "Backspace", values: { hour: 9 }, isTyping: false, focused: "minute" },
        { key: "4", values: { hour: 9, minute: 4 }, isTyping: true, focused: "minute" },
        { key: "ArrowLeft", values: { hour: 9, minute: 4 }, isTyping: false, focused: "hour" },
    ]);
});

test("expose a segment as a spinbutton", () => {
    const { container } = render(() => (
        <DateSegmentGroup
            aria-label="Time"
            format={CLOCK}
            values={{ hour: 7 }}
            onValuesChange={() => undefined}
        />
    ));
    const segments = [...container.querySelectorAll("[role=spinbutton]")].map((segment) => [
        segment.textContent,
        segment.getAttribute("aria-valuenow"),
        segment.getAttribute("aria-valuetext"),
        segment.getAttribute("aria-valuemax"),
    ]);

    expect(segments).toEqual([
        ["07", "7", "7 hour", "23"],
        ["––", null, "Empty", "59"],
    ]);
});

test("read a day from a word", () => {
    // read day words in several languages
    const environment = {
        clock: new SimulatedClock(Date.UTC(2026, 9, 7, 12)),
        timeZone: "UTC",
    };
    const read = (tag: string, words: readonly string[]) => {
        const locale = Localization.of(Locale.parse(tag), [], { timeZone: "UTC" });
        const format = new DateFormat(locale);

        return words.map((word) => format.valueOf(format.dayOf(word, environment) ?? {}));
    };

    expect({
        english: read("en-US", ["t", "tod", "TOM", "friday", "wed", "yes", "never"]),
        german: read("de-DE", ["heute", "morgen", "mi", "gestern"]),
        french: read("fr-FR", ["aujourd'hui", "demain", "vendredi"]),
        portuguese: read("pt-PT", ["amanha", "terça-feira"]),
    }).toEqual({
        english: [
            undefined,
            "2026-10-07",
            "2026-10-08",
            "2026-10-09",
            "2026-10-07",
            "2026-10-06",
            undefined,
        ],
        german: ["2026-10-07", "2026-10-08", "2026-10-07", "2026-10-06"],
        french: ["2026-10-07", "2026-10-08", "2026-10-09"],
        portuguese: ["2026-10-08", "2026-10-13"],
    });
});
