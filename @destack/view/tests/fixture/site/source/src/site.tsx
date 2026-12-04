import { type JSX, Outlet } from "@destack/view";
import { site } from "./view.ts";

/** Render the page the site's address shows. */
export default function Site(): JSX.Element {
    return <Outlet view={site} />;
}
