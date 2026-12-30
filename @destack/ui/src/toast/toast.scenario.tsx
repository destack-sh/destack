import { defineScenario } from "@destack/scenario";
import {
    createSignal,
    For,
    type JSX,
    onSettled,
    type ReloadRelease,
    ReloadReleasesContext,
} from "@destack/view";
import { t } from "@destack/locale";
import { Button } from "../button/index.ts";
import { Cluster } from "../cluster/index.ts";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "../dialog/index.ts";
import { Stack } from "../stack/index.ts";
import { Toaster, useToast } from "./toast.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The members of the workspace the members dialog lists. */
const MEMBERS = ["Ada Lovelace", "Jonas Weber", "Mia Sørensen"] as const;

/** A release of an app. */
const CANVAS: ReloadRelease = {
    package: { title: t.context("title")`Canvas`, icon: "palette", color: "purple" },
    version: "2026.12.14",
};

/** Releases of three apps. */
const APPS: readonly ReloadRelease[] = [
    CANVAS,
    {
        package: { title: t.context("title")`Pages`, icon: "file-text", color: "blue" },
        version: "2026.12.9",
    },
    {
        package: { title: t.context("title")`Tasks`, icon: "circle-check", color: "green" },
        version: "2026.12.21",
    },
];

/** A button that archives a note with an undo action. */
export const toasterDefault = defineScenario({
    of: Toaster,
    name: "default",
    render: (properties) => (
        <Toaster {...properties}>
            <Archive />
        </Toaster>
    ),
});

/** Buttons that save, fail and warn, a toast of each kind. */
export const toasterKinds = defineScenario({
    of: Toaster,
    name: "kinds",
    render: (properties) => (
        <Toaster {...properties}>
            <Kinds />
        </Toaster>
    ),
});

/** A lost connection's toast that stays while it retries, then turns into one that it is back. */
export const toasterLoading = defineScenario({
    of: Toaster,
    name: "loading",
    render: (properties) => (
        <Toaster {...properties}>
            <Connection />
        </Toaster>
    ),
});

/** A toast shown with its undo action until someone dismisses it. */
export const toasterOpen = defineScenario({
    of: Toaster,
    name: "open",
    render: (properties) => (
        <Toaster {...properties}>
            <Archived />
        </Toaster>
    ),
});

/** Three toasts in a stack, with a long error in front. */
export const toasterStacked = defineScenario({
    of: Toaster,
    name: "stacked",
    render: (properties) => (
        <Toaster {...properties}>
            <Stacked />
        </Toaster>
    ),
});

/** A members dialog whose removals toast an undo that works while the dialog stays open. */
export const toasterInDialog = defineScenario({
    of: Toaster,
    name: "inDialog",
    render: (properties) => (
        <Toaster {...properties}>
            <Members />
        </Toaster>
    ),
});

/** Render a button that archives a note. */
function Archive(): JSX.Element {
    const toast = useToast();

    return (
        <Button
            onClick={() =>
                toast.show("Note archived", {
                    icon: "archive",
                    action: { label: "Undo", onClick: () => void toast.show("Note restored") },
                })
            }
        >
            Archive
        </Button>
    );
}

/** Render a button per kind of toast. */
function Kinds(): JSX.Element {
    const toast = useToast();

    return (
        <Cluster>
            <Button onClick={() => toast.success("Note saved")}>Save</Button>
            <Button variant="outline" onClick={() => toast.error("Upload failed")}>
                Upload
            </Button>
            <Button variant="outline" onClick={() => toast.warning("Storage almost full")}>
                Check storage
            </Button>
        </Cluster>
    );
}

/** Render buttons that lose a connection and bring it back. */
function Connection(): JSX.Element {
    const toast = useToast();

    return (
        <Cluster>
            <Button
                variant="outline"
                onClick={() =>
                    toast.loading("Connection lost", {
                        id: "connection",
                        description: "Retrying…",
                    })
                }
            >
                Lose connection
            </Button>
            <Button
                variant="outline"
                onClick={() => toast.success("Back online", { id: "connection" })}
            >
                Reconnect
            </Button>
        </Cluster>
    );
}

/** Show a toast of an archived note once mounted. */
function Archived(): JSX.Element {
    const toast = useToast();
    onSettled(() => {
        toast.show("Note archived", {
            icon: "archive",
            isLasting: true,
            action: { label: "Undo", onClick: () => void toast.show("Note restored") },
        });
    });

    return null;
}

/** Show three toasts once mounted, the last one long. */
function Stacked(): JSX.Element {
    const toast = useToast();
    onSettled(() => {
        toast.success("Note saved", { isLasting: true });
        toast.show("Moved to Trips", {
            icon: "folder-input",
            isLasting: true,
            action: { label: "Undo", onClick: () => void toast.show("Moved back") },
        });
        toast.error("Upload failed", {
            description:
                "The file quarterly-report-final-version-2026.pdf is 214 MB. A file may have up to 100 MB in this space.",
            action: { label: "Try again", onClick: () => void toast.show("Uploading") },
        });
    });

    return null;
}

/** Render a members dialog whose removals toast an undo. */
function Members(): JSX.Element {
    // remove a member, and put them back in place on undo
    const toast = useToast();
    const [members, setMembers] = createSignal<readonly string[]>(MEMBERS);
    const remove = (name: string) => {
        setMembers((current) => current.filter((member) => member !== name));
        toast.show(`Removed ${name}`, {
            icon: "x",
            action: {
                label: "Undo",
                onClick: () =>
                    void setMembers((current) =>
                        MEMBERS.filter((member) => member === name || current.includes(member)),
                    ),
            },
        });
    };

    return (
        <Dialog>
            <DialogTrigger render={(attributes) => <Button {...attributes} variant="outline" />}>
                Members
            </DialogTrigger>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Members</DialogTitle>
                </DialogHeader>
                <Stack>
                    <For each={members()}>
                        {(name) => (
                            <Cluster data-slot="member">
                                {name}
                                <Button variant="ghost" size="sm" onClick={() => remove(name)}>
                                    Remove
                                </Button>
                            </Cluster>
                        )}
                    </For>
                </Stack>
            </DialogContent>
        </Dialog>
    );
}

/** Move the focus to the toasts with their shortcut. */
export const toasterFocusWithShortcut = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "focusWithShortcut",
    from: toasterDefault,
    parameters: {},
    when: [
        { click: { role: "button", name: "Archive" }, then: [{ focused: {}, is: "Archive" }] },
        { press: "F6", then: [{ focused: {}, is: "Notifications" }] },
    ],
});

/** The one toast shown. */
const toast = { css: "[data-slot=toast]:not([data-leaving], [data-limited])" };

/** Swipe a toast away with a finger. */
export const toasterSwipeAway = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "swipeAway",
    from: toasterDefault,
    globals: { pointer: "touch" },
    parameters: {},
    when: [
        { click: { role: "button", name: "Archive" }, then: [{ count: toast, is: 1 }] },
        { pointerMove: toast, position: { x: 40, y: 20 } },
        { pointerDown: {} },
        {
            pointerMove: toast,
            position: { x: 40, y: 50 },
            then: [{ attribute: "data-swiping", of: toast, is: "" }],
        },
        { pointerUp: {}, then: [{ count: toast, is: 0 }] },
    ],
});

/** Undo a removal from a toast while the dialog that removed it stays open. */
export const toasterUndoInDialog = defineScenario({
    of: Toaster,
    interaction: viewInteraction,
    name: "undoInDialog",
    from: toasterInDialog,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Members" },
            then: [{ count: { css: "[data-slot=member]" }, is: 3 }],
        },
        {
            click: { css: "[data-slot=member]:first-child button" },
            then: [
                { count: { css: "[data-slot=member]" }, is: 2 },
                { count: toast, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Undo" },
            then: [
                { count: { css: "[data-slot=member]" }, is: 3 },
                { visible: { role: "dialog", name: "Members" }, is: true },
            ],
        },
    ],
});

/** The release of an app, which a reload brings. */
export const toasterRelease = defineScenario({
    of: Toaster,
    name: "release",
    render: (properties) => (
        <ReloadReleasesContext value={() => [CANVAS]}>
            <Toaster {...properties} />
        </ReloadReleasesContext>
    ),
});

/** The releases of three apps in one toast. */
export const toasterReleases = defineScenario({
    of: Toaster,
    name: "releases",
    render: (properties) => (
        <ReloadReleasesContext value={() => APPS}>
            <Toaster {...properties} />
        </ReloadReleasesContext>
    ),
});

/** The release of Destack, which a reload brings. */
export const toasterDestack = defineScenario({
    of: Toaster,
    name: "destack",
    render: (properties) => (
        <ReloadReleasesContext value={() => [{ package: null, version: "2026.12.30" }]}>
            <Toaster {...properties} />
        </ReloadReleasesContext>
    ),
});
