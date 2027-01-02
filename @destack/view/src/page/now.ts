import { type Accessor, createSignal, onCleanup, isHydrating } from "solid-js";
import { isServer } from "@solidjs/web";
import { Duration, TimeZone } from "@destack/schema";
import { makeEventListener } from "../primitives/event-listener.ts";
import { createEffect } from "../solid/effect.ts";
import { useEnvironment } from "./context.ts";
import { useLocale } from "./locale.ts";

/** How often the time a view reads moves on: each second, finer than any relative time it shows. */
const NOW_INTERVAL: Duration = { seconds: 1 };

/** Follow the time at each interval or day, absent before mounting. */
export function useNow(interval: Duration | "day" = NOW_INTERVAL): Accessor<number | undefined> {
    // read no time on the server and while hydrating, so both render the same, else the clock's
    const { clock } = useEnvironment();
    const isDeferred = isServer || isHydrating();
    const [now, setNow] = createSignal<number | undefined>(isDeferred ? undefined : clock.now(), {
        ownedWrite: true,
    });
    if (isServer) {
        return now;
    }

    // read a deferred time after hydration
    const first = isDeferred ? clock.setTimeout(() => setNow(clock.now()), 0) : undefined;
    onCleanup(() => clock.clearTimeout(first));

    // move on at midnight and as the page shows
    if (interval === "day") {
        const locale = useLocale();
        createEffect(
            () => TimeZone.next(locale().timeZone, ["00:00"], now() ?? clock.now()),
            (midnight) => {
                // reach midnight even where the timer runs early
                const timer = clock.setTimeout(
                    () => setNow(Math.max(midnight, clock.now())),
                    midnight - clock.now(),
                );

                return () => clock.clearTimeout(timer);
            },
        );
        makeEventListener(document, "visibilitychange", () => {
            setNow(clock.now());
        });
    }
    // move on at each interval
    else {
        const handle = clock.setInterval(
            () => setNow(clock.now()),
            Duration.milliseconds(interval),
        );
        onCleanup(() => clock.clearInterval(handle));
    }

    return now;
}
