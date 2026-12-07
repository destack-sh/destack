import { PlainDate, TimeZone } from "@destack/schema";
import { createSignal, onSettled, untrack, useEnvironment } from "@destack/view";
import { Metadata } from "@destack/view/document";

import { Engine } from "../home/engine/engine";
import { Stack } from "../home/stack/stack";
import { Story, StoryContext } from "../home/stack/story";
import { Interval } from "../layout/sheet";
import "../home/figure/figure.css";

/** Render the public Destack homepage, its story told from a day in a time zone. */
export function Home(properties: { readonly today: PlainDate; readonly zone: string }) {
    // tell the story from the day the page was rendered, then from the reader's week
    const environment = useEnvironment();
    const [story, setStory] = createSignal(
        untrack(() => Story.of(properties.today, properties.zone)),
    );
    onSettled(() => {
        const today = TimeZone.date(environment.timeZone, environment.clock.now());
        const reader = Story.of(today, environment.timeZone);
        if (!PlainDate.equals(reader.monday, story().monday) || reader.zone !== story().zone) {
            setStory(reader);
        }
    });

    return (
        <StoryContext value={story}>
            <Metadata alternates={{ canonical: "/" }} />
            <Stack />
            <Interval />
            <Engine />
            <Interval />
        </StoryContext>
    );
}
