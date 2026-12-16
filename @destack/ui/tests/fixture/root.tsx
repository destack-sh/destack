import { type JSX, Outlet } from "@destack/view";
import { wiki } from "./wiki.ts";

/** Render the wiki's screens. */
export default function Root(): JSX.Element {
    return <Outlet view={wiki} />;
}
