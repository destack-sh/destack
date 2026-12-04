import { TimeZone } from "@destack/schema";
import { useEnvironment } from "@destack/view";

import HomeIsland from "../islands/home";

/** Render the home page's island, its story told from today on the rendering machine's clock. */
export default function Front() {
    const { clock, timeZone } = useEnvironment();

    return <HomeIsland today={TimeZone.date(timeZone, clock.now())} zone={timeZone} />;
}
