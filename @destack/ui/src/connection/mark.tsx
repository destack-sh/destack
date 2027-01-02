import type { SourceType } from "@destack/bridge/declare";
import { Show, type JSX, untrack } from "@destack/view";
import type { ObjectReference } from "@destack/sync";
import { Icon } from "../icon/index.ts";
import { Spinner } from "../spinner/index.ts";
import { type SourceRow, useSourceMessage, useSources } from "./source.tsx";

/** Render a mark for an object whose first listing runs or whose source has a problem. */
export function ConnectionMark(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The object, such as a mailbox. */
    readonly parent: Pick<ObjectReference, "id">;
}): JSX.Element {
    // find the source of the object that is not up to date
    const sources = useSources(() => properties.definition, "read");
    const source = () => sources().find(({ parent }) => parent.id === properties.parent.id);

    return (
        <Show when={source()}>
            {(shown) => <SourceMark source={shown()} definition={properties.definition} />}
        </Show>
    );
}

/** Render the mark of one source, and nothing once it is up to date. */
function SourceMark(properties: {
    /** The source. */
    readonly source: SourceRow;
    /** The app's source declaration. */
    readonly definition: SourceType;
}): JSX.Element {
    const problem = useSourceMessage(
        untrack(() => properties.definition),
        () => [properties.source],
    );

    return (
        <Show
            when={problem()}
            fallback={
                <Show when={properties.source.readAt === null}>
                    <Spinner />
                </Show>
            }
        >
            {(shown) => (
                <span role="img" aria-label={shown()} title={shown()}>
                    <Icon icon="triangle-alert" />
                </span>
            )}
        </Show>
    );
}
