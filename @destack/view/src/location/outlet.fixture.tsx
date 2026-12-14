import { t } from "@destack/locale";
import { defineScreen, defineView } from "../declare/view.ts";
import { framedMount } from "../test/frame.ts";
import { MountRoot } from "../page/mount.ts";
import { Outlet } from "./outlet.tsx";
import { loadView } from "../page/mount.ts";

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
const Notes = await loadView(notes);

/** Show the view's start screen in a page a shell opens as its main part. */
export function Framed() {
    return (
        <MountRoot mount={framedMount(null)}>
            <Notes />
        </MountRoot>
    );
}
