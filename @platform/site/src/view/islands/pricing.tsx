import { Pricing } from "../page/pricing";
import type { IslandHydration } from "@destack/view/static";

/** Hydrate near the screen. */
export const hydration: IslandHydration = "visible";

/** Render the pricing page, whose plans and rates answer the visitor's choices. */
export default function PricingIsland() {
    return <Pricing />;
}
