import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { defineAction, definePlaceKey, ObjectError, ObjectSync } from "@destack/object";
import { canonicalize, nth, schema } from "@destack/schema";
import {
    createMemo,
    defineStatus,
    type JSX,
    onCleanup,
    reload,
    Show,
    type StatusContent,
    StatusItem,
    type StatusRow,
    useActions,
    useLocale,
    useOutdated,
    useSync,
} from "@destack/view";
import { ViewState } from "@destack/view/declare";
import type { FrameRefusal } from "@destack/view/frame";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { useConnectivity } from "@destack/view/primitives/connectivity";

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

/** Read what changes shown as one row share: their title, text and failure. */
function changeKey({ title, text, error }: FrameRefusal): string {
    return canonicalize([title, text, error.code, error.reason ?? null, error.data ?? null]);
}

/** Report whether a change is an undo its home refused, which no later attempt saves. */
function isUndoRefused({ error }: FrameRefusal): boolean {
    return ObjectError.is(Failure.error(error), "REQUEST_CONFLICT");
}

/** Show the view's sync on its place while it needs the person: refusals, else its connection. */
export function SyncStatus(): JSX.Element {
    // follow the view's sync
    const locale = useLocale();
    const viewSync = useSync();
    const actions = useActions();
    const alike = (id: string): readonly FrameRefusal[] => {
        // read the refusals of the same row
        const { refusals, failing } = viewSync.sync().push;
        const change = refusals.find((each) => each.id === id);
        if (change !== undefined) {
            return refusals.filter((each) => changeKey(each) === changeKey(change));
        }

        return failing?.id === id ? [failing] : [];
    };
    const handlers = [
        // drop every change of the row
        actions.handle(discardChange, {
            run: async ({ values: { id } }) => {
                await Promise.all(alike(id).map((each) => viewSync.dismiss(each.id)));
            },
        }),
        // send every change of the row again in order, or request once what they lack
        actions.handle(retryChange, {
            run: async ({ values: { id } }) => {
                const changes = alike(id);
                const isRequest = changes.some(
                    ({ error }) => ViewState.request(error) !== undefined,
                );
                for (const each of isRequest ? changes.slice(0, 1) : changes) {
                    await viewSync.retry(each.id);
                }
            },
        }),
        // copy the text that the changes share
        actions.handle(copyChange, {
            run: async ({ values: { id } }) => writeClipboard(alike(id)[0]?.text ?? ""),
        }),
    ];
    onCleanup(() => handlers.forEach((stop) => stop()));

    // read changes that are not saved as a row, with why and what a person can do
    const rowOf = (
        change: FrameRefusal,
        detail: string,
        { isDiscardable, count = 1 }: { readonly isDiscardable: boolean; readonly count?: number },
    ): StatusRow => ({
        text: change.title,
        ...(count === 1 ? {} : { meta: `×${locale().number(count)}` }),
        detail:
            change.text === ""
                ? detail
                : locale().render(t`${argument("reason")} “${argument("text")}”`, {
                      reason: detail,
                      text: change.text,
                  }),
        ...(isUndoRefused(change)
            ? { dismiss: discardChange.reference, input: { id: change.id } }
            : {
                  actions: [
                      // say that trying again asks first for what the change lacks
                      {
                          title: locale().render(
                              ViewState.request(change.error) === undefined
                                  ? retryChange.title
                                  : t.context("action")`Continue`,
                          ),
                          action: retryChange.reference,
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
                      // offer no discard of a change that a later attempt may save
                      ...(isDiscardable
                          ? [
                                {
                                    title: locale().render(t.context("action")`Discard`),
                                    action: discardChange.reference,
                                    input: { id: change.id },
                                    isDestructive: true,
                                },
                            ]
                          : []),
                  ],
              }),
    });

    // read an older page's refusal as its build, and an older computer's as its own
    const isOutdated = useOutdated();
    const isOnline = useConnectivity();
    const refusedState = (failure: Failure) =>
        ViewState.of(Failure.of(ViewState.error(Failure.error(failure), isOutdated())));
    const isTooOld = (failure: Failure) =>
        ["outdated", "old-computer"].includes(refusedState(failure));

    // say why its home refused a change, by the failure's own words, else by its state
    const refusedRow = (change: FrameRefusal, count: number): StatusRow => {
        // word a missing target for a change, as the state's title is a page's
        const { description, arguments: values } = actions.describe(change.error, []);
        const state = ViewState.of(change.error);
        const title =
            state === "not-found" ? t`No longer available` : ViewState.describe(state).title;

        return rowOf(
            change,
            locale().render(description ?? title, description === null ? {} : values),
            { isDiscardable: true, count },
        );
    };

    // say what a change that keeps failing waits for
    const failingRow = (change: FrameRefusal): StatusRow =>
        rowOf(
            change,
            locale().render(
                ViewState.of(change.error) === "not-found"
                    ? t`This was deleted. This device stores your change.`
                    : t`Could not sync this yet. This device stores your change.`,
            ),
            { isDiscardable: !Failure.isTransient(change.error) },
        );

    // count the changes to sync
    const waitingRow = (count: number): StatusRow =>
        count === 0
            ? {
                  text: locale().render(t.context("label")`Everything synced`),
                  icon: "check",
                  tone: "success",
              }
            : {
                  text: locale().render(
                      t`${plural(count, { one: "# change to sync", other: "# changes to sync" })}`,
                  ),
                  icon: "refresh-cw",
              };

    // describe what asks for the person, and nothing of a calm sync
    const describe = (): StatusContent | undefined => {
        // read the refusals, waiting changes and connection
        const state = viewSync.sync();
        const refusals = state.push.refusals;
        const count = ObjectSync.waiting(state);
        const connection = state.connection.status;
        const [pulling] = Object.values(state.pull.failing).flatMap(Object.values<Failure>);

        // failed, with a row for refusals alike
        if (refusals.length > 0) {
            const groups = [...Map.groupBy(refusals, changeKey).values()];
            const rows = groups.map((each) => refusedRow(nth(each, 0), each.length));
            const title = locale().render(
                t`${plural(refusals.length, { one: "# change not saved", other: "# changes not saved" })}`,
            );

            // title changes that are all alike by what failed, with why below
            const { text, detail, ...only } = nth(rows, 0);
            const isAlike = rows.length === 1 && detail !== undefined;

            return {
                text: isAlike ? text : title,
                icon: "triangle-exclamation-point",
                tone: "danger",
                rows: isAlike ? [{ ...only, text: detail }] : rows,
            };
        }
        // failing, with the change the others wait for
        else if (state.push.failing !== null && connection !== "offline") {
            return {
                text: locale().render(
                    t`${plural(Math.max(count, 1), { one: "# change not synced yet", other: "# changes not synced yet" })}`,
                ),
                icon: "triangle-exclamation-point",
                tone: "warning",
                rows: [failingRow(state.push.failing)],
            };
        }
        // refused, as the page or this computer is too old
        else if (state.connection.status === "offline" && isTooOld(state.connection.failure)) {
            const { title, description } = ViewState.describe(
                refusedState(state.connection.failure),
            );
            const text = locale().render(title);

            return {
                text,
                icon: "triangle-exclamation-point",
                tone: "warning",
                ...(description === null ? {} : { rows: [{ text: locale().render(description) }] }),
            };
        }
        // stopped until a new page starts
        else if (
            state.connection.status === "offline" &&
            ViewState.requiresReload(state.connection.failure)
        ) {
            const { failure } = state.connection;
            const { title } = ViewState.describe(ViewState.of(failure));
            const { description, arguments: values } = actions.describe(failure, []);

            return {
                text: locale().render(title),
                icon: "triangle-exclamation-point",
                tone: "warning",
                rows: [
                    {
                        text: locale().render(description ?? title, values),
                        actions: [
                            {
                                title: locale().render(reload.title),
                                action: reload.reference,
                            },
                        ],
                    },
                ],
            };
        }
        // starting, which ends by itself
        else if (
            state.connection.status === "offline" &&
            ViewState.of(state.connection.failure) === "starting"
        ) {
            return {
                text: locale().render(ViewState.describe("starting").title),
                progress: "indeterminate",
                rows: [waitingRow(count)],
            };
        }
        // offline
        else if (connection === "offline") {
            return {
                text: locale().render(t.context("label")`Offline`),
                icon: "cloud-off",
                tone: "warning",
                rows: [waitingRow(count)],
            };
        }
        // out of date, with the cause
        else if (pulling !== undefined) {
            const cause = ViewState.of(pulling);
            const description = ViewState.description(cause, {
                isRecovering: true,
                isOnline: isOnline(),
            });

            return {
                text: locale().render(t`New changes are delayed`),
                icon: "triangle-exclamation-point",
                tone: "warning",
                rows: [
                    {
                        text: locale().render(ViewState.describe(cause).title),
                        ...(description === null ? {} : { detail: locale().render(description) }),
                    },
                ],
            };
        }
        // connecting
        else if (connection === "connecting") {
            return {
                text: locale().render(t.context("label")`Connecting`),
                progress: "indeterminate",
                rows: [waitingRow(count)],
            };
        }
        // syncing or synced
        else {
            return undefined;
        }
    };
    const content = createMemo(describe, {
        equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null),
    });

    return (
        <Show when={content()}>{(shown) => <StatusItem status={sync} content={shown()} />}</Show>
    );
}
