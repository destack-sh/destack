import type { ObjectType } from "@destack/object";
import { JsonValue } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    LayoutCatalog,
    Show,
    useLocale,
    useObjects,
} from "@destack/view";
import { argument, type Message, t } from "@destack/locale";
import { ObjectProperties, ObjectPropertiesTitle } from "../object-properties/index.ts";
import {
    ObjectChip,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import {
    Activity,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityChangeIcon,
    ActivityChanges,
    ActivityItem,
    ActivityLine,
    ActivityMore,
    ActivityTime,
} from "./activity.tsx";
import { type ActivitySessionRow, ActivityTimeline } from "./entry.tsx";

/** The most objects a run lists until opened. */
const FEW_OBJECTS = 3;

/** Render revisions as who changed which objects, newest first, nothing without any. */
export function RevisionList(properties: {
    /** The revisions, the last ended first. */
    readonly rows: readonly ActivitySessionRow[];
    /** Whether earlier ones follow. */
    readonly hasMore: boolean;
}): JSX.Element {
    // find the type of each object
    const locale = useLocale();
    const found = useObjects(() => properties.rows.map(referenceOf));
    const typeOf = (row: ActivitySessionRow) =>
        found().find(({ type, row: { scope, id } }) =>
            ObjectReference.isSame(type.reference(scope, id), referenceOf(row)),
        )?.type;

    // join the same change by the same caller in a row, the last run open where more follow
    const runs = createMemo(() => {
        const joined: RevisionRun[] = [];
        for (const row of properties.rows) {
            const object = typeOf(row);
            const last = joined.at(-1);
            if (last !== undefined && object !== undefined && isRepeated(last, object, row)) {
                last.rows.push(row);
            } else if (object !== undefined) {
                joined.push({ object, rows: [row] });
            }
        }

        return joined.map((run, place) => ({
            ...run,
            isWhole: place < joined.length - 1 || !properties.hasMore,
        }));
    });

    return (
        <Show when={runs().length > 0}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Activity`)}
                </ObjectPropertiesTitle>
                <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                    <ActivityTimeline>
                        <For each={runs()} keyed={(run) => run.rows[0].id}>
                            {(run) => (
                                <RevisionItem
                                    object={run().object}
                                    rows={run().rows}
                                    isWhole={run().isWhole}
                                />
                            )}
                        </For>
                    </ActivityTimeline>
                </Activity>
            </ObjectProperties>
        </Show>
    );
}

/** Sessions of the same change by the same caller, newest first. */
interface RevisionRun {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The sessions. */
    readonly rows: [ActivitySessionRow, ...ActivitySessionRow[]];
}

/** Report whether a session repeats the change of a run. */
function isRepeated(run: RevisionRun, object: ObjectType, row: ActivitySessionRow): boolean {
    const [{ kind, caller }] = run.rows;

    return (
        eventOf(kind) !== undefined &&
        kind === row.kind &&
        run.object.same(object) &&
        ObjectReference.isSame(caller, row.caller)
    );
}

/** Read the event that sums up changes of a kind, absent for one that stands alone. */
function eventOf(kind: ActivitySessionRow["kind"]) {
    return kind === "create" || kind === "update" || kind === "revert" ? kind : undefined;
}

/** Read the object a session changed. */
function referenceOf(row: ActivitySessionRow): ObjectReference {
    return { ...row.parent, scope: row.scope };
}

/** Render a run of changes: who did what and when, then the objects. */
function RevisionItem(properties: {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The sessions, newest first. */
    readonly rows: RevisionRun["rows"];
    /** Whether the sessions are all of the run. */
    readonly isWhole: boolean;
}): JSX.Element {
    // list the objects once each
    const catalog = createMemo(() => new LayoutCatalog(properties.object));
    const fields = () => catalog().properties();
    const objects = () => [
        ...new Map(
            properties.rows.map(referenceOf).map((each) => [ObjectReference.key(each), each]),
        ).values(),
    ];

    // list the first few until opened
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);
    const shown = () => (isOpen() ? objects() : objects().slice(0, FEW_OBJECTS));
    const more = (): Message => {
        // offer the first few again
        if (isOpen()) {
            return t.context("action")`Show less`;
        }

        // count the others of a whole run
        const count = objects().length - FEW_OBJECTS;

        return properties.isWhole
            ? { ...t.context("action")`${argument("count")} more`, values: { count } }
            : t.context("action")`Show more`;
    };

    // write a lone change as it is, else the event with the number of objects
    const line = createMemo(
        () => {
            // find whether it is alone
            const [first, ...others] = properties.rows;
            const [change, ...changes] = properties.object.lines(first, fields());
            const isAlone = others.length === 0 && changes.length === 0;

            return isAlone
                ? change
                : properties.object.event(
                      eventOf(first.kind) ?? "update",
                      properties.isWhole ? objects().length : null,
                  );
        },
        { equals: (one, other) => JsonValue.equals(one, other) },
    );

    return (
        <ActivityItem condensed>
            <ActivityBadge>
                <ActivityChangeIcon
                    object={properties.object}
                    line={line()}
                    properties={fields()}
                />
            </ActivityBadge>
            <ActivityBody>
                {/* Caller, change and time */}
                <ActivityLine>
                    <ActivityActor>
                        <RevisionChip reference={properties.rows[0].caller} />
                    </ActivityActor>
                    <ActivityChange
                        object={properties.object}
                        line={line()}
                        properties={fields()}
                    />
                    <ActivityTime>
                        <RelativeTime value={properties.rows[0].endedAt} />
                    </ActivityTime>
                </ActivityLine>

                {/* Objects */}
                <ActivityChanges>
                    <For each={shown()} keyed={(reference) => ObjectReference.key(reference)}>
                        {(reference) => (
                            <ActivityLine>
                                <RevisionChip reference={reference()} />
                            </ActivityLine>
                        )}
                    </For>
                    <Show when={objects().length > FEW_OBJECTS}>
                        <ActivityLine>
                            <ActivityMore
                                aria-expanded={isOpen() ? "true" : "false"}
                                onClick={() => setOpen((open) => !open)}
                            >
                                {locale().render(more())}
                            </ActivityMore>
                        </ActivityLine>
                    </Show>
                </ActivityChanges>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render an object's title in a line, with its preview. */
function RevisionChip(properties: { readonly reference: ObjectReference }): JSX.Element {
    return (
        <ObjectChip reference={properties.reference}>
            <ObjectChipTrigger variant="plain">
                <ObjectChipTitle />
            </ObjectChipTrigger>
            <ObjectChipPreview />
        </ObjectChip>
    );
}
