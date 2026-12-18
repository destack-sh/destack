import { type JSX, Outlet } from "@destack/view";
import { ActionDialog } from "../../src/action/index.ts";
import { wiki } from "./wiki.ts";

/** Render the wiki's routes, and ask for what their actions still need. */
export default function Root(): JSX.Element {
    return (
        <>
            {/* Routes */}
            <Outlet view={wiki} />

            {/* Input the actions ask for */}
            <ActionDialog />
        </>
    );
}
