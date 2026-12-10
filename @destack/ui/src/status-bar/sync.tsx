import { plural, t } from "@destack/locale";
import { defineAction } from "@destack/object";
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

/** Dismiss a change its home refused. */
export const dismissRefusal = defineAction({
    name: "sync.dismiss",
    title: t.context("action")`Dismiss`,
    icon: "x",
    category: t.context("title")`Sync`,
    input: { id: schema.uuidv7() },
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
    const rowOf = (refusal: FrameRefusal): StatusRow => ({
        text: refusal.title,
        detail: locale.render(ViewState.describe(ViewState.of(refusal.error)).title),
        icon: "triangle-alert",
        tone: "danger",
        action: dismissRefusal.reference,
        input: { id: refusal.id },
    });

    // tell of the changes refused, the changes waiting while offline, the first answer awaited,
    //  or the changes on their way
    const content = (): StatusContent => {
        // count the changes waiting, in words
        const count = viewSync.waiting();
        const changes = locale.render(
            t`${plural(count, { one: "# unsynced change", other: "# unsynced changes" })}`,
        );
        const offline = locale.render(t.context("label")`Offline`);
        const refused = viewSync.refusals();
        const connection = viewSync.connection();

        // refused, with a row for each to dismiss
        if (refused.length > 0) {
            return {
                text: locale.render(
                    t`${plural(refused.length, { one: "# change refused", other: "# changes refused" })}`,
                ),
                icon: "triangle-alert",
                tone: "danger",
                rows: refused.map(rowOf),
            };
        }
        // offline, with the changes waiting
        else if (connection === "offline") {
            return {
                text: count === 0 ? offline : `${offline} · ${changes}`,
                icon: "cloud-off",
                tone: "warning",
            };
        }
        // connecting
        else if (connection === "connecting") {
            return {
                text: locale.render(t.context("label")`Connecting…`),
                progress: "indeterminate",
            };
        }
        // online, with the changes on their way
        else if (count > 0) {
            return { text: changes, icon: "cloud-upload" };
        }
        // online, all synced
        else {
            return { text: locale.render(t.context("label")`Synced`), icon: "cloud-check" };
        }
    };

    return <StatusItem status={sync} content={content()} />;
}
