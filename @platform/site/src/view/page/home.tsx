import { Metadata } from "@destack/view/document";

import { Stack } from "../home/stack/stack";
import { Story, StoryContext } from "../demo/story";
import "../home/figure/figure.css";

/** Render the public Destack homepage. */
export function Home() {
    const story = new Story();

    return (
        <StoryContext value={() => story}>
            <Metadata alternates={{ canonical: "/" }} />
            <Stack />
        </StoryContext>
    );
}
