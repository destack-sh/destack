import type { RefusalReason, SourceType } from "@destack/bridge/declare";
import { record, source } from "@destack/bridge/object";
import { argument, type Localization, type Message, plural, t } from "@destack/locale";
import { type FindResult, Place } from "@destack/object";
import { PanelActions } from "../panel/index.ts";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import type { ObjectReference } from "@destack/sync";
import {
    For,
    type JSX,
    Match,
    place,
    Show,
    Switch,
    untrack,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectChip, ObjectChipTitle, ObjectChipTrigger } from "../object-chip/index.ts";
import { ObjectProperties, ObjectPropertiesTitle } from "../object-properties/index.ts";
import { ObjectSummary, ObjectSummaryLine } from "../object-summary/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import {
    useSourceMessage,
    problemOf,
    type SourceRow,
    SourceButton,
    solutionOf,
    SourceSolution,
    useSourceRequest,
} from "./source.tsx";

/** The most unsaved objects that the details list, a panel's height. */
const SHOWN = 20;

/** The action that ends the sync. */
const UNFOLLOW = source.action("unfollow");

/** The text of the first listing below its account, with how much arrived. */
const READING = t`Reading, ${plural(argument("count"), { one: "# item", other: "# items" })} so far`;

/** The styles of the lines. */
const styles = style.create({
    // align the text with the buttons
    text: { paddingInline: space[2] },
});

/** The text of an unsaved object by its reason. */
const REFUSALS: Readonly<Record<RefusalReason, Message<"provider">>> = {
    readonly: t`Not saved in ${argument("provider")}. You can only view it there.`,
    series: t`Not saved in ${argument("provider")}. Only the whole series can change there.`,
    length: t`Not saved in ${argument("provider")}. The text is too long.`,
    included: t`Not saved in ${argument("provider")}. What it includes is too long.`,
    size: t`Not saved in ${argument("provider")}. The files are too large.`,
    reference: t`Not saved in ${argument("provider")}. The series is not there.`,
    unreadable: t`Not saved in ${argument("provider")}. Destack cannot read it there.`,
    invalid: t`Not saved in ${argument("provider")}. ${argument("provider")} does not accept these details.`,
    unconfirmed: t`${argument("provider")} did not confirm this.`,
    disconnected: t`Not saved in ${argument("provider")}. The connection ended first.`,
    stopped: t`Not saved in ${argument("provider")}. The object was deleted first.`,
    unknown: t`Not saved in ${argument("provider")}. ${argument("provider")} refused the change.`,
};

/** A record as the app reads it. */
type RecordRow = FindResult<typeof record, typeof record>;

/** Render the accounts that an object is in sync with. */
export function ConnectionDetails(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The object, such as a calendar. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const client = useClient({ source });
    const sources = useQuery(() =>
        client.source.findMany({ where: { parent: { id: properties.reference.id } } }),
    );

    return (
        <AsyncBoundary fallback={null}>
            <For each={sources()} keyed={({ id }) => id}>
                {(each) => (
                    <ConnectionDetailsSource source={each()} definition={properties.definition} />
                )}
            </For>
        </AsyncBoundary>
    );
}

/** Render one account with its state and actions. */
function ConnectionDetailsSource(properties: {
    /** The source. */
    readonly source: SourceRow;
    /** The app's source declaration. */
    readonly definition: SourceType;
}): JSX.Element {
    // read the state
    const locale = useLocale();
    const providerTitle = () => titleOf(properties.source, locale());
    const isActive = () =>
        properties.source.endedAt === null && properties.source.suspendedAt === null;
    const isReading = () =>
        properties.source.readAt === null && problemOf(properties.source) === undefined;
    const isStoppable = () => {
        const isSolution = isActive() && solutionOf(properties.source)?.name === UNFOLLOW.name;

        return properties.source.endedAt === null && !isSolution;
    };
    const message = useSourceMessage(
        untrack(() => properties.definition),
        () => [properties.source],
    );
    const request = useSourceRequest(
        untrack(() => properties.definition),
        () => [properties.source],
    );

    // read the refused objects, newest first
    const client = useClient({ record });
    const unsaved = useQuery(() =>
        client.record.findMany({
            where: { source: { id: properties.source.id }, refusedAt: { isNotNull: true } },
            orderBy: { refusedAt: "desc" },
            limit: SHOWN,
        }),
    );

    return (
        <ObjectProperties>
            <ObjectPropertiesTitle>
                {locale().render(t.context("title")`Connection`)}
            </ObjectPropertiesTitle>
            <div
                ref={place(() =>
                    Place.current(source.reference(properties.source.scope, properties.source.id)),
                )}
            >
                <ObjectSummary>
                    {/* The account */}
                    <ObjectSummaryLine icon="link">
                        <span {...style.attrs(styles.text)}>
                            {[providerTitle(), properties.source.title]
                                .filter((each) => each !== undefined && each !== null)
                                .join(" · ")}
                        </span>
                    </ObjectSummaryLine>

                    {/* The last update or the problem */}
                    <ObjectSummaryLine
                        icon={
                            isActive() && problemOf(properties.source) !== undefined
                                ? "triangle-alert"
                                : "refresh-cw"
                        }
                    >
                        <span {...style.attrs(styles.text)}>
                            <Switch
                                fallback={
                                    <>
                                        {locale().render(t.context("label")`Up to date`)}{" "}
                                        <Show when={properties.source.readAt}>
                                            {(at) => <RelativeTime value={at()} />}
                                        </Show>
                                    </>
                                }
                            >
                                <Match when={properties.source.endedAt !== null}>
                                    {locale().render(t`No longer syncs. Everything here stays.`)}
                                </Match>
                                <Match when={properties.source.suspendedAt !== null}>
                                    {locale().render(t.context("label")`Paused`)}
                                </Match>
                                <Match when={isReading()}>
                                    {locale().render(READING, {
                                        count: properties.source.count ?? 0,
                                    })}
                                </Match>
                                <Match when={message()}>{(shown) => <>{shown()}</>}</Match>
                            </Switch>
                        </span>
                    </ObjectSummaryLine>

                    {/* The unsaved changes */}
                    <Show when={isActive()}>
                        <For each={properties.source.unreadable}>
                            {({ title }) => (
                                <ObjectSummaryLine icon="triangle-alert">
                                    <span {...style.attrs(styles.text)}>
                                        {title === ""
                                            ? locale().render(t`Destack cannot read one item.`)
                                            : locale().render(
                                                  t`Destack cannot read ${argument("title")}.`,
                                                  { title },
                                              )}
                                    </span>
                                </ObjectSummaryLine>
                            )}
                        </For>
                        <For each={unsaved()} keyed={({ id }) => id}>
                            {(each) => (
                                <ProblemLine record={each()} provider={providerTitle()}>
                                    <ObjectChip reference={each().parent}>
                                        <ObjectChipTrigger variant="plain">
                                            <ObjectChipTitle />
                                        </ObjectChipTrigger>
                                    </ObjectChip>
                                    {" · "}
                                </ProblemLine>
                            )}
                        </For>
                    </Show>

                    {/* The actions of its state */}
                    <PanelActions>
                        <Switch fallback={<SourceButton action={source.action("refresh")} />}>
                            <Match when={properties.source.endedAt !== null}>
                                <SourceButton
                                    action={source.action("connect")}
                                    given={
                                        properties.source.loan === null
                                            ? {}
                                            : { loan: properties.source.loan }
                                    }
                                />
                            </Match>
                            <Match when={properties.source.suspendedAt !== null}>
                                <SourceButton action={source.action("resume")} />
                            </Match>
                            <Match when={problemOf(properties.source)}>
                                <SourceSolution
                                    source={properties.source}
                                    request={request}
                                    variant="ghost"
                                />
                            </Match>
                        </Switch>
                        <Show when={isStoppable()}>
                            <SourceButton action={UNFOLLOW} />
                        </Show>
                    </PanelActions>
                </ObjectSummary>
            </div>
        </ObjectProperties>
    );
}

/** Render the unsaved changes of an object. */
export function ConnectionProblems(properties: {
    /** The object, such as an event. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const client = useClient({ record });
    const records = useQuery(() =>
        client.record.findMany({
            where: { parent: { id: properties.reference.id }, refusedAt: { isNotNull: true } },
        }),
    );

    return (
        <AsyncBoundary fallback={null}>
            <For each={records()} keyed={({ id }) => id}>
                {(each) => <ConnectionProblem record={each()} />}
            </For>
        </AsyncBoundary>
    );
}

/** Render the reason of one record with its provider. */
function ConnectionProblem(properties: {
    /** The record. */
    readonly record: RecordRow;
}): JSX.Element {
    // follow the source while it syncs
    const locale = useLocale();
    const client = useClient({ source });
    const sources = useQuery(() =>
        client.source.findMany({
            where: { id: properties.record.source.id, endedAt: { isNull: true } },
        }),
    );

    return (
        <For each={sources()} keyed={({ id }) => id}>
            {(each) => (
                <ProblemLine record={properties.record} provider={titleOf(each(), locale())} />
            )}
        </For>
    );
}

/** Render the line of an unsaved object. */
function ProblemLine(properties: {
    /** The record. */
    readonly record: RecordRow;
    /** The title of the provider, absent before its bridge. */
    readonly provider: string | undefined;
    /** The object. */
    readonly children?: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const reason = () => REFUSALS[properties.record.refusedReason ?? "unknown"];

    return (
        <ObjectSummaryLine icon="triangle-alert">
            <span role="status" {...style.attrs(styles.text)}>
                {properties.children}
                {locale().render(reason(), {
                    provider: properties.provider ?? properties.record.type.name,
                })}
            </span>
        </ObjectSummaryLine>
    );
}

/** Render the title of a source's provider, undefined before its bridge. */
function titleOf({ provider }: SourceRow, localization: Localization): string | undefined {
    return provider === null ? undefined : localization.render(provider.title);
}
