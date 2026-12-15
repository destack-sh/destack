import { plural, t } from "@destack/locale";
import { defineAction, defineVariable } from "@destack/object";
import { schema } from "@destack/schema";
import {
    defineStatus,
    type JSX,
    onCleanup,
    type StatusContent,
    StatusItem,
    type StatusRow,
    useActions,
    useLocale,
    useSync,
} from "@destack/view";
import { ViewState } from "@destack/view/declare";
import type { FrameRefusal } from "@destack/view/frame";

/** The view's sync: whether its changes and its frames' reach their homes. */
export const sync = defineStatus({ name: "sync", title: t.context("title")`Sync`, priority: 100 });

/** The refused change a status row dismisses, by its mutation's id. */
export const refusal = defineVariable({ name: "refusal", value: schema.uuidv7() });

/** Dismiss a change its home refused. */
export const dismissRefusal = defineAction({
    name: "sync.dismiss",
    title: t.context("action")`Dismiss`,
    icon: "x",
    category: t.context("title")`Sync`,
    input: { id: refusal },
});

/** Show the view's sync in its status bar: refused changes to dismiss, else its connection. */
export function SyncStatus(): JSX.Element {
    // follow the view's sync, dismissing a refused change where it was made
    const locale = useLocale();
    const viewSync = useSync();
    const actions = useActions();
    onCleanup(
        actions.handle(dismissRefusal, { run: async ({ values: { id } }) => viewSync.dismiss(id) }),
    );

    // read a refused change as a row: what it did and why its home refused it, dismissed on a click
    const rowOf = (refused: FrameRefusal): StatusRow => ({
        text: refused.title,
        detail: locale().render(ViewState.describe(ViewState.of(refused.error)).title),
        icon: "triangle-alert",
        tone: "danger",
        action: dismissRefusal.reference,
        input: { id: refused.id },
    });

    // tell what needs the person in words, and a calm sync by its icon alone
    const content = (): StatusContent => {
        // read the changes refused and waiting, the queries pending, and the connection
        const state = viewSync.sync();
        const refused = state.push.refusals;
        const count = state.push.waiting.length;
        const connection = state.connection.status;

        // failed, with a row for each refused change to dismiss
        if (refused.length > 0) {
            return {
                text: locale().render(
                    t`${plural(refused.length, { one: "# failed", other: "# failed" })}`,
                ),
                icon: "triangle-alert",
                tone: "danger",
                rows: refused.map(rowOf),
            };
        }
        // offline, with changes waiting to sync
        else if (connection === "offline" && count > 0) {
            return {
                text: locale().render(
                    t`${plural(count, { one: "# waiting", other: "# waiting" })}`,
                ),
                icon: "cloud-off",
                tone: "warning",
            };
        }
        // offline
        else if (connection === "offline") {
            return {
                text: locale().render(t.context("label")`Offline`),
                icon: "cloud-off",
                tone: "warning",
            };
        }
        // connecting
        else if (connection === "connecting") {
            return {
                text: locale().render(t.context("label")`Connecting`),
                display: "icon",
                progress: "indeterminate",
            };
        }
        // syncing changes
        else if (count > 0) {
            return {
                text: locale().render(t.context("label")`Syncing`),
                icon: "cloud-upload",
                display: "icon",
            };
        }
        // syncing queries
        else if (state.pull.pending > 0) {
            return {
                text: locale().render(t.context("label")`Syncing`),
                icon: "cloud-download",
                display: "icon",
            };
        }
        // synced
        else {
            return {
                text: locale().render(t.context("label")`Synced`),
                icon: "cloud-check",
                display: "icon",
            };
        }
    };

    return <StatusItem status={sync} content={content()} />;
}
