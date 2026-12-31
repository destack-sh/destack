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
import * as style from "@destack/style";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import {
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertyContent,
} from "../object-properties/index.ts";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ObjectAvatar } from "../avatar/index.ts";
import { Icon } from "../icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { RelativeTime } from "../relative-time/index.ts";
import {
    Activity,
    ActivityActor,
    ActivityBadge,
    ActivityBody,
    ActivityChange,
    ActivityObjectList,
    ActivityFieldList,
    ActivityItem,
    ActivityLine,
    ActivityMore,
    ActivityTime,
    ActivityWords,
} from "./activity.tsx";
import { type ActivitySessionRow, ActivityTimeline } from "./entry.tsx";

/** The most objects a run lists until opened. */
const FEW_OBJECTS = 3;

/** The styles of a run's rows. */
const styles = style.create({
    // fill the row, an icon apart from its title as in the panel's other rows
    row: {
        [icons.size]: icon.base,
        display: "inline-flex",
        flexGrow: 1,
        alignItems: "center",
        gap: space[2],
        minWidth: 0,
        minHeight: size.row,
    },
    object: {
        color: color.foreground,
    },
    fields: {
        paddingInlineStart: `calc(${icon.base} + ${space[2]})`,
    },
});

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

    // follow the runs, the last one open where more sessions follow
    const runs = createMemo((former: readonly RevisionRun[] = []): readonly RevisionRun[] => {
        // join the same change by the same caller in a row
        const joined: Pick<RevisionRun, "object" | "rows">[] = [];
        for (const row of properties.rows) {
            const object = typeOf(row);
            const last = joined.at(-1);
            if (last !== undefined && object !== undefined && isRepeated(last, object, row)) {
                last.rows.push(row);
            } else if (object !== undefined) {
                joined.push({ object, rows: [row] });
            }
        }

        // reuse the key of a former run with one of the sessions, each key once
        const left = new Set(former);

        return joined.map(({ object, rows }, place) => {
            // find the former run
            const ids = new Set(rows.map(({ id }) => id));
            const same = [...left].find((run) => run.rows.some(({ id }) => ids.has(id)));
            if (same !== undefined) {
                left.delete(same);
            }

            return {
                key: same?.key ?? Symbol("run"),
                object,
                rows,
                isWhole: place < joined.length - 1 || !properties.hasMore,
            };
        });
    });

    return (
        <Show when={runs().length > 0}>
            <ObjectProperties>
                <ObjectPropertiesTitle>
                    {locale().render(t.context("title")`Activity`)}
                </ObjectPropertiesTitle>
                <Activity aria-label={locale().render(t.context("title")`Activity`)}>
                    <ActivityTimeline>
                        <For each={runs()} keyed={(run) => run.key}>
                            {(run) => (
                                <RevisionRunItem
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
    /** The run's key, the same while sessions join and leave it. */
    readonly key: symbol;
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The sessions. */
    readonly rows: [ActivitySessionRow, ...ActivitySessionRow[]];
    /** Whether the sessions are all of the run. */
    readonly isWhole: boolean;
}

/** Report whether a session repeats the change of a run. */
function isRepeated(
    run: Pick<RevisionRun, "object" | "rows">,
    object: ObjectType,
    row: ActivitySessionRow,
): boolean {
    const [first] = run.rows;

    return (
        eventOf(first) !== undefined &&
        eventOf(first) === eventOf(row) &&
        run.object.same(object) &&
        ObjectReference.isSame(first.caller, row.caller)
    );
}

/** Read the event that sums up changes of a kind, absent for one that stands alone. */
function eventOf({ kind, fields }: ActivitySessionRow) {
    // let a restore that moved an object to the trash stand alone
    if (kind === "restore") {
        return Object.hasOwn(fields, "deletedAt") ? undefined : kind;
    }

    return kind === "create" || kind === "update" || kind === "revert" ? kind : undefined;
}

/** Read the object a session changed. */
function referenceOf(row: ActivitySessionRow): ObjectReference {
    return { ...row.parent, scope: row.scope };
}

/** Render a run of changes: who did what and when, then the objects. */
function RevisionRunItem(properties: {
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

    // read the changes of a lone session
    const lines = createMemo(
        () => {
            const [first, ...others] = properties.rows;

            return others.length === 0 ? properties.object.lines(first, fields()) : [];
        },
        { equals: (one, other) => JsonValue.equals(one, other) },
    );

    // write its change of no field as it is, else the event with the number of objects
    const event = createMemo(
        () =>
            lines().find((line) => !("field" in line)) ??
            properties.object.event(
                eventOf(properties.rows[0]) ?? "update",
                properties.isWhole ? objects().length : null,
            ),
        { equals: (one, other) => JsonValue.equals(one, other) },
    );

    return (
        <ActivityItem condensed>
            <ActivityBadge>
                <ObjectAvatar reference={properties.rows[0].caller} size="xs" />
            </ActivityBadge>
            <ActivityBody>
                {/* Caller, change and time */}
                <ActivityLine>
                    <ActivityWords>
                        <ActivityActor>
                            <RevisionChip reference={properties.rows[0].caller} />
                        </ActivityActor>
                        <ActivityChange line={event()} />
                    </ActivityWords>
                    <ActivityTime>
                        <RelativeTime value={properties.rows[0].endedAt} />
                    </ActivityTime>
                </ActivityLine>

                {/* Objects */}
                <ActivityObjectList>
                    <For each={shown()} keyed={(reference) => ObjectReference.key(reference)}>
                        {(reference) => <RevisionObject reference={reference()} />}
                    </For>
                    <Show when={objects().length > FEW_OBJECTS}>
                        <ObjectPropertyContent>
                            <ActivityMore
                                aria-expanded={isOpen() ? "true" : "false"}
                                onClick={() => setOpen((open) => !open)}
                                xstyle={styles.row}
                            >
                                <Icon icon={isOpen() ? "chevron-up" : "chevron-down"} />
                                {locale().render(more())}
                            </ActivityMore>
                        </ObjectPropertyContent>
                    </Show>

                    {/* Changed fields, under the object's title */}
                    <div {...style.attrs(styles.fields)}>
                        <ActivityFieldList
                            object={properties.object}
                            lines={lines()}
                            properties={fields()}
                        />
                    </div>
                </ActivityObjectList>
            </ActivityBody>
        </ActivityItem>
    );
}

/** Render the row of an object: the link to it with its icon and title, and its preview. */
function RevisionObject(properties: { readonly reference: ObjectReference }): JSX.Element {
    return (
        <ObjectChip reference={properties.reference}>
            <ObjectPropertyContent reference={properties.reference}>
                <ObjectChipTrigger variant="plain" xstyle={[styles.row, styles.object]}>
                    <ObjectChipIcon />
                    <ObjectChipTitle />
                </ObjectChipTrigger>
            </ObjectPropertyContent>
            <ObjectChipPreview />
        </ObjectChip>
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
