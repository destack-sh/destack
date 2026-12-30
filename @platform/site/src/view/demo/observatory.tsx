import { t } from "@destack/locale";
import { PlainTime } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { radius, space, weight } from "@destack/theme/tokens.stylex";
import { Backdrop } from "@destack/ui/backdrop";
import { Icon } from "@destack/ui/icon";
import { Sky } from "@destack/ui/sky";
import { Slider } from "@destack/ui/slider";
import { createMemo, createSignal, For, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Event, Sighting } from "./object";
import { ObjectRow, part, RowGroup } from "./part";

/** The time the night starts at, just after dusk in winter. */
const DUSK = PlainTime.parse("17:00");

/** The hours the slider spans, from dusk to dawn. */
const NIGHT = 14;

/** The hour after dusk the sky opens at. */
const OPENING = 5;

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** The views of Observatory. */
const VIEWS: readonly AppView[] = [
    { name: "tonight", icon: "moon-star", title: t.context("title")`Tonight` },
];

/** Draw Observatory, the app your agent built: the sky over you, and what to look for. */
export function Observatory() {
    // read the sky at the hour chosen
    const demo = useDemo();
    const locale = useLocale();
    const [hour, setHour] = createSignal(OPENING);
    const time = () => demo().story.at(0, DUSK) + hour() * HOUR;
    const painter = createMemo(() => {
        const { plate } = Sky.of(demo().story.zone);
        const shown = time();

        return {
            ...plate,
            name: "sky-night",
            paint: (...[context, size, , colors]: Parameters<typeof plate.paint>) =>
                plate.paint(context, size, shown, colors),
        };
    });

    // write a time of the night
    const clock = (at: number, options: Intl.DateTimeFormatOptions = {}) =>
        locale().date(at, {
            hour: "numeric",
            minute: "2-digit",
            timeZone: demo().story.zone,
            ...options,
        });

    // log a sighting at the hour, with its event in the calendar
    const create = () => {
        // fill the sighting
        const { space: store } = demo();
        const at = time();
        const sighting: Sighting = {
            type: "sighting",
            id: store.newId(),
            title: locale().render(t.context("title")`New sighting`),
            note: locale().render(t.context("label")`bare eyes`),
            at,
        };
        const event: Event = {
            type: "event",
            id: store.newId(),
            title: sighting.title,
            color: "cyan",
            span: { start: at, end: at + HOUR },
        };
        store.sightings.add(sighting);
        store.events.add(event);
        store.link(sighting.id, event.id);
        store.log(sighting.id, "florian", locale().render(t.context("label")`created this`));
        demo().open(sighting);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New sighting`, run: create }}
            types={["sighting"]}
        >
            <div {...style.attrs(styles.observatory)}>
                {/* Sky at the hour chosen */}
                <Backdrop painter={painter()} xstyle={styles.sky}>
                    <div {...style.attrs(styles.night)}>
                        <span {...style.attrs(text.lg, styles.clock)}>{clock(time())}</span>
                        <Slider
                            data-note="night"
                            aria-label={locale().render(t.context("label")`Time of night`)}
                            min={0}
                            max={NIGHT}
                            step={0.25}
                            value={[hour()]}
                            onValueChange={([value]) => setHour(value ?? OPENING)}
                        />
                    </div>
                </Backdrop>

                {/* What to look for */}
                <div>
                    <RowGroup count={demo().space.sightings.all().length}>
                        {locale().render(t.context("title")`Sightings`)}
                    </RowGroup>
                    <For each={demo().space.sightings.all()} keyed={({ id }) => id}>
                        {(sighting) => (
                            <ObjectRow object={sighting()}>
                                <Icon icon="telescope" xstyle={part.quiet} />
                                <span {...style.attrs(part.fixed, styles.name)}>
                                    {sighting().title}
                                </span>
                                <span {...style.attrs(text.xs, part.line, part.quiet)}>
                                    {sighting().note}
                                </span>
                                <span {...style.attrs(text.xs, part.quiet, part.fixed, part.end)}>
                                    {clock(sighting().at, { weekday: "short" })}
                                </span>
                            </ObjectRow>
                        )}
                    </For>
                </div>
            </div>
        </AppFrame>
    );
}

/** The styles of Observatory. */
const styles = style.create({
    observatory: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[2],
        minHeight: 0,
        overflowY: "auto",
        padding: space[2],
    },
    sky: {
        // stretch the content over the picture
        display: "grid",
        borderRadius: radius[4],
        flexGrow: 1,
        minBlockSize: "13rem",
        overflow: "hidden",
    },
    // set the hour at the foot of the sky, light over the night
    night: {
        alignItems: "center",
        color: "white",
        colorScheme: "dark",
        display: "flex",
        gap: space[4],
        insetBlockEnd: space[4],
        insetInline: space[4],
        position: "absolute",
    },
    clock: {
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.semibold,
        minInlineSize: "4.75rem",
    },
    name: { fontWeight: weight.medium },
});
