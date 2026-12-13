import { Locale, Localization } from "@destack/locale";
import { Errored, LocaleContext } from "@destack/view";
import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import {
    Progress,
    ProgressCircle,
    ProgressRange,
    ProgressLabel,
    ProgressTrack,
    ProgressValue,
} from "./index.ts";

test("report value and state", () => {
    const { container } = render(() => (
        <>
            <Progress value={30} aria-label="Upload">
                <ProgressTrack>
                    <ProgressRange />
                </ProgressTrack>
            </Progress>
            <Progress value={140} max={140} aria-label="Import" />
            <Progress aria-label="Sync" />
        </>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="30" aria-valuetext="30%" data-progressing="" data-value="30" data-max="100" aria-label="Upload"><div data-slot="progress-track"><div data-slot="progress-range" style="--x-transform: translateX(-70%);" data-progressing="" data-value="30" data-max="100"></div></div></div>' +
            '<div data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="140" aria-valuenow="140" aria-valuetext="100%" data-complete="" data-value="140" data-max="140" aria-label="Import"><div data-slot="progress-track"><div data-slot="progress-range" style="--x-transform: translateX(-0%);" data-complete="" data-value="140" data-max="140"></div></div></div>' +
            '<div data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" data-indeterminate="" data-max="100" aria-label="Sync"><div data-slot="progress-track"><div data-slot="progress-range" data-indeterminate="" data-max="100"></div></div></div>',
    );
});

test("draw a circle's arc, a quarter while indeterminate", () => {
    const { container } = render(() => (
        <>
            <Progress value={3} max={4} aria-label="Launch">
                <ProgressCircle />
            </Progress>
            <Progress aria-label="Sync">
                <ProgressCircle />
            </Progress>
        </>
    ));
    const arcs = [...container.querySelectorAll("[data-slot=progress-circle-range]")].map((arc) =>
        arc.getAttribute("style"),
    );

    expect(arcs).toEqual([
        "--x-strokeDashoffset: calc(1 - 0.75);",
        "--x-strokeDashoffset: calc(1 - 0.25);",
    ]);
});

test("refuse a non-positive maximum", () => {
    const { container } = render(() => (
        <Errored fallback={(error) => String(error())}>
            <Progress value={0} max={0} aria-label="Upload" />
        </Errored>
    ));

    expect(container.textContent).toBe(
        "RangeError: a progress bar's maximum must be above its minimum, not '0'",
    );
});

test("format and label the bar", () => {
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of(Locale.parse("de"), [], { timeZone: "UTC" })}>
            <Progress value={30}>
                <ProgressLabel>Hochladen</ProgressLabel>
                <ProgressValue />
            </Progress>
            <Progress value={15} min={10} max={20} format={{ minimumFractionDigits: 1 }}>
                <ProgressValue>
                    {(written, value) => `${written ?? ""}|${String(value)}`}
                </ProgressValue>
            </Progress>
        </LocaleContext>
    ));
    const bars = [...container.querySelectorAll("[role=progressbar]")].map((bar) => [
        container.querySelector(`#${bar.getAttribute("aria-labelledby") ?? "none"}`)?.textContent,
        bar.getAttribute("aria-valuetext"),
        bar.querySelector("[data-slot=progress-value]")?.textContent,
    ]);

    expect(bars).toEqual([
        ["Hochladen", "30\u00a0%", "30\u00a0%"],
        [undefined, "15,0", "15,0|15"],
    ]);
});
