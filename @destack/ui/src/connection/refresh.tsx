import type { SourceType } from "@destack/bridge/declare";
import { source } from "@destack/bridge/object";
import { createSignal, handle, type JSX, Show, untrack, useClient, useSync } from "@destack/view";
import type { ObjectReference } from "@destack/sync";
import { ActionButton } from "../action/index.ts";
import { type SourceRow, useSources } from "./source.tsx";

/** The action that lists a source at once. */
const REFRESH = source.action("refresh");

/** Render the button that updates an app's sources. */
export function ConnectionRefresh(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The object of the sources to update, every object by default. */
    readonly parent?: ObjectReference | undefined;
}): JSX.Element {
    // follow the active sources that the person may update
    const client = useClient({ source }, { refusals: "caller" });
    const active = useSources(() => properties.definition, "write");
    const sources = () =>
        active().filter(
            ({ parent }) => properties.parent === undefined || parent.id === properties.parent.id,
        );

    // request a listing of each, noting the time
    const [requests, setRequests] = createSignal<ReadonlyMap<string, number | null>>(new Map());
    const run = async () => {
        const ids = untrack(sources).map(({ id }) => id);
        const rows = await Promise.all(ids.map((id) => client.source.refresh({ id })));
        setRequests(new Map(rows.map(({ id, dueAt }) => [id, dueAt])));
    };
    const attach = handle(REFRESH, { run });

    // spin until each listing ends
    const isListing = ({ id, dueAt, listing }: SourceRow) =>
        requests().has(id) && (dueAt === requests().get(id) || listing !== null);
    const isRunning = () => sources().some(isListing);

    // enable the button online
    const { sync } = useSync();
    const isOffline = () => sync().connection.status !== "online";
    const given = () => ({
        id: sources().map(({ scope, id }) => source.reference(scope, id)),
    });

    return (
        <Show when={sources().length > 0}>
            <ActionButton
                ref={attach}
                action={REFRESH}
                given={given()}
                loading={isRunning()}
                disabled={isOffline()}
                variant="ghost"
                size="sm"
                isIconOnly
            />
        </Show>
    );
}
