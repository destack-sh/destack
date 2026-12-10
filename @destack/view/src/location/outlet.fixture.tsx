import { t } from "@destack/locale";
import { defineScreen, defineView } from "../declare/view.ts";
import { framedMount } from "../frame/shell.fixture.tsx";
import { FALLBACKS } from "../page/fallback.tsx";
import { MountRoot } from "../page/mount.ts";
import { Outlet } from "./outlet.tsx";

/** The view of notes, the app's main one, its start screen shown in its outlet before a sibling. */
const notes = defineView({
    name: "notes",
    title: t.context("title")`Notes`,
    categories: ["main"],
    screens: [defineScreen("/", { component: async () => ({ default: () => <p>Start</p> }) })],
    component: async () => ({
        default: () => (
            <>
                <Outlet view={notes} />
                <p>After</p>
            </>
        ),
    }),
});

/** The loaded root of the view of notes. */
const Notes = await notes.load(FALLBACKS);

/** Show the view's start screen in a page a shell opens as its main part. */
export function Framed() {
    return (
        <MountRoot mount={framedMount("main")}>
            <Notes />
        </MountRoot>
    );
}
