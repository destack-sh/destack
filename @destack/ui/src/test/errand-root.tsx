import { type JSX, Outlet } from "@destack/view";
import { errands } from "./errand.ts";

/** Render the route of the errands. */
export default function ErrandRoot(): JSX.Element {
    return <Outlet view={errands} />;
}
