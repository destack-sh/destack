import { Home } from "../page/home";
import type { IslandHydration } from "@destack/view/static";

/** Hydrate near the screen. */
export const hydration: IslandHydration = "visible";

/** Render the home page, whose figures play throughout. */
export default function HomeIsland() {
    return <Home />;
}
