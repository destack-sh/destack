import { argument, plural, t } from "@destack/locale";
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
import { writeClipboard } from "@destack/view/primitives/clipboard";

/** The view's sync status. */
export const sync = defineStatus({ name: "sync", title: t.context("title")`Sync` });

/** The refused or failing change a status row acts on, by its mutation's id. */
export const refusal = definePlaceKey({ name: "refusal", schema: schema.uuidv7() });

/** Push a change that keeps failing again at once, or a refused one as a new change. */
export const retryChange = defineAction({
    name: "sync.retry",
    title: t.context("action")`Try again`,
    icon: "rotate-cw",
    category: t.context("title")`Sync`,
    input: { id: refusal },
});

/** Ask for what a refused change lacks, such as an app's permission, and send it then. */
export const allowChange = defineAction({
    name: "sync.allow",
    title: t.context("action")`Continue`,
    icon: "shield-check",
    category: t.context("title")`Sync`,
    input: { id: refusal },
});

/** Copy the text of a change that is not saved. */
export const copyChange = defineAction({
    name: "sync.copy",
    title: t.context("action")`Copy text`,
    icon: "copy",
    category: t.context("title")`Sync`,
    input: { id: refusal },
});

/** Drop a change that is not saved, as if the person never made it. */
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
    const find = (id: string) => {
        const { refusals, failing } = viewSync.sync().push;

        return [...refusals, ...(failing === null ? [] : [failing])].find((each) => each.id === id);
    };
    const handlers = [
        actions.handle(discardChange, { run: async ({ values: { id } }) => viewSync.dismiss(id) }),
        actions.handle(retryChange, { run: async ({ values: { id } }) => viewSync.retry(id) }),
        actions.handle(allowChange, { run: async ({ values: { id } }) => viewSync.allow(id) }),
        actions.handle(copyChange, {
            run: async ({ values: { id } }) => writeClipboard(find(id)?.text ?? ""),
        }),
    ];
    onCleanup(() => handlers.forEach((stop) => stop()));

    // read a change that is not saved as a row, with why and what a person can do
    const rowOf = (change: FrameRefusal, detail: string): StatusRow => ({
        text: change.title,
        detail:
            change.text === ""
                ? detail
                : locale().render(t`${argument("reason")} “${argument("text")}”`, {
                      reason: detail,
                      text: change.text,
                  }),
        actions: [
            // ask first for what the change lacks
            ViewState.request(change.error) === undefined
                ? {
                      title: locale().render(retryChange.title),
                      action: retryChange.reference,
                      input: { id: change.id },
                  }
                : {
                      title: locale().render(allowChange.title),
                      action: allowChange.reference,
                      input: { id: change.id },
                  },
            ...(change.text === ""
                ? []
                : [
                      {
                          title: locale().render(copyChange.title),
                          action: copyChange.reference,
                          input: { id: change.id },
                      },
                  ]),
            {
                title: locale().render(t.context("action")`Discard`),
                action: discardChange.reference,
                input: { id: change.id },
                isDestructive: true,
            },
        ],
    });

    // say why its home refused a change, by the failure's own words, else by its state
    const refusedRow = (change: FrameRefusal): StatusRow => {
        const { description, arguments: values } = actions.describe(change.error, []);
        const state = ViewState.describe(ViewState.of(change.error));

        return rowOf(
            change,
            locale().render(description ?? state.title, description === null ? {} : values),
        );
    };

    // say what a change that keeps failing waits for
    const failingRow = (change: FrameRefusal): StatusRow =>
        rowOf(
            change,
            locale().render(
                ViewState.of(change.error) === "not-found"
                    ? t`What it belongs to is gone. Your change is kept on this device.`
                    : t`The server has a problem. Your change is kept on this device.`,
            ),
        );

    // describe what asks for the person, and nothing of a calm sync
    const content = (): StatusContent | undefined => {
        // read the refusals, waiting changes and connection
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
                rows: refusals.map(refusedRow),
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
