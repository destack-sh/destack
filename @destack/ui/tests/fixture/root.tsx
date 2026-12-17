import { type JSX, Outlet } from "@destack/view";
import { wiki } from "./wiki.ts";

/** Render the wiki's routes. */
export default function Root(): JSX.Element {
    return <Outlet view={wiki} />;
}
