import { plural, t } from "@destack/locale";
import { defineAction, definePlaceKey } from "@destack/object";
import { schema } from "@destack/schema";
import {
    defineStatus,
    type JSX,
    onCleanup,
    Show,
    type StatusContent,
    StatusItem,
    type StatusRow,
    useActions,
    useLocale,
    useSync,
} from "@destack/view";
import { ViewState } from "@destack/view/declare";
import type { FrameRefusal } from "@destack/view/frame";

/** The view's sync status. */
export const sync = defineStatus({ name: "sync", title: t.context("title")`Sync` });

/** The refused or failing change a status row acts on, by its mutation's id. */
export const refusal = definePlaceKey({ name: "refusal", schema: schema.uuidv7() });

/** Dismiss a change its home refused. */
export const dismissRefusal = defineAction({
    name: "sync.dismiss",
    title: t.context("action")`Dismiss`,
    icon: "x",
    category: t.context("title")`Sync`,
    input: { id: refusal },
});

/** Push the changes that keep failing again at once. */
export const retryChanges = defineAction({
    name: "sync.retry",
    title: t.context("action")`Retry unsaved changes`,
    icon: "rotate-cw",
    category: t.context("title")`Sync`,
});

/** Drop a change that keeps failing, as if the person never made it. */
export const discardChange = defineAction({
    name: "sync.discard",
    title: t.context("action")`Discard change`,
    icon: "trash",
    category: t.context("title")`Sync`,
    isDestructive: true,
    input: { id: refusal },
});

/** Show the view's sync on its place while it needs the person: refusals, else its connection. */
export function SyncStatus(): JSX.Element {
    // follow the view's sync
    const locale = useLocale();
    const viewSync = useSync();
    const actions = useActions();
    const failing = () => viewSync.sync().push.failing;
    const handlers = [
        actions.handle(dismissRefusal, { run: async ({ values: { id } }) => viewSync.dismiss(id) }),
        actions.handle(discardChange, { run: async ({ values: { id } }) => viewSync.dismiss(id) }),
        actions.handle(retryChanges, {
            run: async () => viewSync.retry(),
            isEnabled: () => failing() !== null,
        }),
    ];
    onCleanup(() => handlers.forEach((stop) => stop()));

    // read a refused change as a row
    const rowOf = (change: FrameRefusal): StatusRow => ({
        text: change.title,
        detail: locale().render(ViewState.describe(ViewState.of(change.error)).title),
        dismiss: dismissRefusal.reference,
        input: { id: change.id },
    });

    // read the change that keeps failing as a row, with why and what a person can do
    const failingRow = (change: FrameRefusal): StatusRow => ({
        text: change.title,
        detail: locale().render(
            ViewState.of(change.error) === "not-found"
                ? t`What it belongs to is gone. Your change is kept on this device.`
                : t`The server has a problem. Your change is kept on this device.`,
        ),
        actions: [
            {
                title: locale().render(t.context("action")`Try again`),
                action: retryChanges.reference,
            },
            {
                title: locale().render(t.context("action")`Discard`),
                action: discardChange.reference,
                input: { id: change.id },
                isDestructive: true,
            },
        ],
    });

    // describe what asks for the person, and nothing of a calm sync
    const content = (): StatusContent | undefined => {
        // read the refusals, waiting changes, pending queries and connection
        const state = viewSync.sync();
        const refusals = state.push.refusals;
        const count = state.push.waiting.length;
        const connection = state.connection.status;

        // failed, with a row per refusal
        if (refusals.length > 0) {
            return {
                text: locale().render(
                    t`${plural(refusals.length, { one: "# change not saved", other: "# changes not saved" })}`,
                ),
                icon: "triangle-exclamation-point",
                tone: "danger",
                rows: refusals.map(rowOf),
            };
        }
        // failing, with the change the others wait for
        else if (state.push.failing !== null && connection !== "offline") {
            return {
                text: locale().render(
                    t`${plural(Math.max(count, 1), { one: "# change not saved yet", other: "# changes not saved yet" })}`,
                ),
                icon: "triangle-exclamation-point",
                tone: "warning",
                rows: [failingRow(state.push.failing)],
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
                progress: "indeterminate",
            };
        }
        // syncing or synced
        else {
            return undefined;
        }
    };

    return (
        <Show when={content()}>{(shown) => <StatusItem status={sync} content={shown()} />}</Show>
    );
}
