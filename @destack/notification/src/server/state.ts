import { GrantPermission, principal, Role, type RoleName } from "@destack/access";
import {
    Condition,
    type JsonCondition,
    Moment,
    type Now,
    type SelectRecord,
    Table,
    TABLE,
} from "@destack/db";
import type { Controller } from "@destack/db/database";
import { argument, type Localization, type Message, plural, t } from "@destack/locale";
import {
    accessRequest,
    approval,
    grantRequest,
    type MethodCall,
    type MethodCallOf,
    ObjectController,
    type ObjectControllerSet,
    ObjectDescription,
    type ObjectType,
    type ResultOf,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { Mention } from "@destack/object/markdown";
import { nth, present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    NotificationState,
    type NotificationType,
    permitted,
} from "../notification/notification.ts";
import { notice } from "../object/notice.ts";
import { Recipient } from "../message/recipient.ts";
import type { Reason } from "../object/subscription.ts";
import { readHost, readHeading, readPassage, readTitle } from "./notice.ts";
import type { NotificationServer } from "./server.ts";

/** The people read at once, a page of the lookup of who has a permission. */
const PAGE = 100;

/** The comparisons to the time that start holding as it passes. */
const STARTS: ReadonlySet<string> = new Set(["lt", "lte"]);

/** The whole hours time zones are ahead of UTC, from UTC-12 to UTC+14 in the tz database. */
const ZONE_HOURS = Array.from({ length: 27 }, (_, index) => index - 12);

/** A space's identifier. */
const SpaceId = schema.identifier("space");

/** The identity of an object's row. */
const ObjectRow = schema.looseObject({
    /** The object's identifier. */
    id: schema.string(),
    /** The scope it lives in. */
    scope: schema.string(),
});

/** A permission that ends, as people read it. */
const ENDING = t`${argument("permission")} until ${argument("time")}`;

/** How long permissions without an end hold. */
const LASTING = t`Until you take it back`;

/** How a person approves in the terminal, as no app may approve for them. */
const APPROVING = t`Approve it with: ${argument("command")}`;

/** What a grant request asks for. */
const GrantRow = schema.looseObject({
    /** The permissions. */
    permissions: schema.array(GrantPermission.schema),
});

/** What an access request asks for. */
const AccessRow = schema.looseObject({
    /** The role. */
    role: schema.looseObject({ id: schema.string() }),
    /** What the person wrote with it. */
    note: schema.string().nullable(),
});

/** What each role an access request asks for allows. */
const ACCESS: { readonly [Name in Exclude<RoleName, "Owner">]: Message } = {
    Viewer: t.context("label")`Can view`,
    Commenter: t.context("label")`Can comment`,
    Editor: t.context("label")`Can edit`,
};

/** The people of a state, the last one by name, such as "Ada and 3 others". */
const PEOPLE = t`${argument("name")} and ${plural(argument("count"), { one: "# other", other: "# others" })}`;

/** A row of a state: who created it, when, and the row. */
interface StateRow {
    /** The row's object. */
    readonly reference: ObjectReference;
    /** The principal who created it, absent for one nobody did. */
    readonly by: Subject | undefined;
    /** When it was created. */
    readonly at: number;
    /** Its fields, each reference as one value. */
    readonly fields: Readonly<Record<string, unknown>>;
}

/** Tell each person of an object's state while it lasts, or withdraw their notice once it ended. */
export async function tell(
    call: MethodCallOf<typeof notice, "tell">,
    server: NotificationServer,
): Promise<ResultOf<typeof notice, "tell">> {
    // read the state, its rows and the notices of it
    const { packageId, name, object: id } = call.input;
    const declared = await server.notification(call, packageId, name);
    const { state } = declared;
    const stored = await readRows(call, state, id);
    const notified = await call
        .read(notice)
        .findMany({ where: noticeWhere({ packageId, name }, state, id) });

    // read the object while it is in the state, and whom to tell
    const found = await readObject(call, state, id, stored);
    const rows = found === undefined ? [] : creditRows(stored, found.type, found.row);
    const recipients = found === undefined ? [] : await readRecipients(call, state, found, rows);

    // withdraw the notices of everyone else, and of rows that left
    const kept = new Set(recipients.map(({ person, thread }) => toldKey(person, thread)));
    const ended = notified.filter((each) => !kept.has(toldKey(each.recipient, each.thread)));
    if (ended.length > 0) {
        await call.mutate(
            call.caller,
            ended.map((each) => notice.call("withdraw", notice.target(each))),
        );
    }
    if (found === undefined || recipients.length === 0) {
        return {};
    }

    // read what every notice of it says
    const { type, row, source, parent } = found;
    const about = state.parent === undefined ? await readHost(call, type, row) : parent;
    const { host, title } = await readHeading(call, type, row);
    const [field] = host === undefined ? [] : type.text;
    const passage = field === undefined ? "" : await readPassage(call, type, source, field);
    const asked = type.same(grantRequest)
        ? readPermissions(call, row)
        : type.same(accessRequest)
          ? readAccess(row)
          : undefined;
    const isApproval = state.rows !== undefined && approval.isTypeOf(state.rows.object);

    // tell each person, naming whoever came last and counting the others
    for (const { person, reason, thread, counted } of recipients) {
        const known = notified.find(
            (each) => Subject.same(each.recipient, person) && each.thread === thread,
        );
        const first = new Map<string, StateRow>();
        for (const each of counted) {
            const key = each.by === undefined ? each.reference.id : Subject.key(each.by);
            if (!first.has(key)) {
                first.set(key, each);
            }
        }
        const last = [...first.values()].at(-1);
        const by = state.rows === undefined ? creatorOf(type, row) : last?.by;
        const actor = by ?? Subject.object(call.caller.subject);
        const named = by === undefined ? "" : Mention.link(by, await readTitle(call, by));
        const others = first.size - 1;

        // say what is asked, with the command that approves it
        const command = `destack approvals ${thread} approve --space ${source.scope}`;
        const body = (locale: Localization) =>
            [
                asked?.(locale) ?? passage,
                ...(isApproval ? [locale.render(APPROVING, { command })] : []),
            ]
                .filter((line) => line !== "")
                .join("\n");

        // tell them, with the emoji of whoever came last
        const marked = state.rows?.emoji;
        const emoji =
            marked === undefined ? undefined : schema.string().parse(last?.fields[marked]);
        await server.notify(
            call,
            declared,
            {
                parent,
                host: about,
                recipients: [person],
                reason,
                change: (locale) => ({ title: title(locale), text: body(locale) }),
                count: Math.max(1, first.size),
                ...(emoji === undefined ? {} : { emoji }),
                thread,
                body,
                actor: (locale) =>
                    others < 1 ? named : locale.render(PEOPLE, { name: named, count: others }),
            },
            { occurredAt: last?.at ?? known?.occurredAt ?? call.now, actor },
        );
    }

    return {};
}

/** Read what a grant request asks for and for how long, as people read each permission. */
function readPermissions(
    call: MethodCall,
    row: SelectRecord<Table>,
): (locale: Localization) => string {
    // describe each permission, and see whether one has no end
    const { permissions } = GrantRow.parse(row);
    const asked = permissions.map(({ permission, until }) => {
        // describe it by its type, else by its name
        const description = ObjectDescription.explain(permission, (reference) => {
            const type = call.type(reference);

            return type === undefined ? undefined : ObjectDescription.of(type);
        });

        return { description: description ?? GrantPermission.name(permission), until };
    });
    const isLasting = asked.some(({ until }) => until === undefined);

    return (locale) => {
        // write each permission once, with its end where it has one
        const written = asked.map(({ description, until }) => {
            const permission =
                typeof description === "string"
                    ? description
                    : locale.render(description).replace(/\.$/u, "");

            return until === undefined
                ? permission
                : locale.render(ENDING, {
                      permission,
                      time: locale.date(until, { dateStyle: "medium", timeStyle: "short" }),
                  });
        });

        return [...new Set(written), ...(isLasting ? [locale.render(LASTING)] : [])].join(" · ");
    };
}

/** Read what an access request asks for, with the note written with it. */
function readAccess(row: SelectRecord<Table>): (locale: Localization) => string {
    // read the role, one below owner
    const { role, note } = AccessRow.parse(row);
    const { name } = present(Role.predefined(role.id), `the role '${role.id}'`);
    if (name === "Owner") {
        throw new TypeError("an access request asks for a role below owner");
    }

    return (locale) => [locale.render(ACCESS[name]), ...(note === null ? [] : [note])].join(" · ");
}

/** Filter the notices of an object's state, which are inside it for a scope. */
function noticeWhere(
    { packageId, name }: Pick<SelectRecord<typeof notice.table>, "packageId" | "name">,
    state: NotificationState,
    id: string,
) {
    return {
        packageId,
        name,
        ...(state.parent === undefined ? { parent: { id } } : { scope: SpaceId.parse(id) }),
    };
}

/** Key a notice of a state by whom it tells and of what. */
function toldKey(person: Subject, thread: string): string {
    return `${Subject.key(person)} ${thread}`;
}

/** Build the jobs telling a state again as its object, its rows or the time change. */
export function controlState(
    store: ObjectStore,
    declared: NotificationType,
): Pick<ObjectControllerSet, "controllers" | "projections"> {
    // run none for a notification of revisions
    const { while: state } = declared.description;
    if (state === undefined) {
        return { controllers: [], projections: [] };
    }

    // key them by the object: the state's own, or the one its rows refer to
    const { packageId, name } = declared.reference;
    const verb = `tell.${packageId}.${name}`;
    const { where } = state;
    const object = state.object === "any" ? undefined : store.requireType(state.object);
    const parent =
        state.parent === undefined ? undefined : store.requireType(state.parent.object).table;
    const rows = state.rows === undefined ? undefined : store.requireType(state.rows.object).table;
    const by = state.rows?.by ?? "";
    const column = rows?.[TABLE].composites[by]?.keyColumn ?? by;
    const all =
        object === undefined
            ? { table: present(rows, `the rows of notification '${name}'`), column }
            : { table: object.table, column: "id" };

    // tell a changed object while it is in the state or a notice says so
    const projection = ObjectController.project(store, notice, {
        name: verb,
        by: ["thread"],
        for: all,
        reads: [
            ...(object === undefined
                ? []
                : [
                      {
                          table: object.table,
                          fields: ObjectController.fields(object.table),
                          on: { id: "id" },
                      },
                  ]),
            ...(parent === undefined
                ? []
                : [
                      {
                          table: parent,
                          fields: ObjectController.fields(parent),
                          on: { [all.column]: "scope" },
                      },
                  ]),
            ...(rows === undefined
                ? []
                : [
                      {
                          table: rows,
                          fields: ObjectController.fields(rows),
                          on: { [all.column]: column },
                      },
                  ]),
        ],
        reconcile: async ({ key, database, mutate, now: at }) => {
            // skip an object of another type, which a row may refer to as well
            if (object?.identifies(key) === false) {
                return;
            }

            // read a notice telling the state, and the object or a row in it now
            const view = database.snapshot();
            const told = await view
                .read(notice.table)
                .findFirst({ where: noticeWhere({ packageId, name }, state, key) });
            const current =
                object === undefined
                    ? await view.read(all.table).findFirst({ where: { [by]: { id: key } } })
                    : await view.read(object.table).findFirst({
                          where: {
                              AND: [
                                  { id: key },
                                  object.lifecycle.where(["live"]),
                                  bind({ now: at, timeZone: "UTC" }, where),
                              ],
                          },
                      });

            // tell the state again in the scope of either, or in the scope it is of, where that is
            //  homed here
            const row = told ?? current;
            if (row === undefined) {
                return;
            }
            const scope = state.parent === undefined ? ObjectRow.parse(row).scope : key;
            const homed = await ObjectController.originated(store, notice, [{ scope }]);
            if (homed.length > 0) {
                await mutate([
                    notice.call("tell", { ...notice.in(scope), packageId, name, object: key }),
                ]);
            }
        },
    });

    // tell an object the time brings into the state or out of it
    const turns = object === undefined || where === undefined ? [] : turnsOf(where);
    const controllers = turns.map(({ turn, name: suffix, isDated, when }): Controller => {
        const { table } = present(object, `the object of notification '${name}'`);

        return {
            name: ObjectController.job(notice, `${verb}.${suffix}`),
            table,
            when,
            reconcile: async (found, reconciliation) => {
                // skip an object already told, or never told, a dated one per time zone
                const originated = await ObjectController.originated(store, notice, found);
                const context = ObjectController.context(
                    store,
                    notice,
                    undefined,
                    originated,
                    reconciliation,
                );
                for (const { id, scope } of originated.map((row) => ObjectRow.parse(row))) {
                    const told = await store.database
                        .snapshot()
                        .read(notice.table)
                        .findFirst({ where: { parent: { id }, packageId, name } });
                    const isDue =
                        turn === "end" ? told !== undefined : isDated || told === undefined;
                    if (isDue) {
                        await context.mutate([
                            notice.call("tell", {
                                ...notice.in(scope),
                                packageId,
                                name,
                                object: id,
                            }),
                        ]);
                    }
                }
            },
        };
    });

    return { controllers, projections: [projection] };
}

/** Read the rows that make an object's state, the oldest first. */
async function readRows(
    call: MethodCall,
    state: NotificationState,
    id: string,
): Promise<readonly StateRow[]> {
    // read none for a state of the object alone
    const { rows } = state;
    if (rows === undefined) {
        return [];
    }

    // read the ones that count now
    const type = call.requireType(rows.object);
    const found = await call.read(type.table).findMany({
        where: {
            AND: [
                { [rows.by]: { id } },
                type.lifecycle.where(["live"]),
                bind({ now: call.now, timeZone: "UTC" }, rows.where),
            ],
        },
        orderBy: { createdAt: "asc" },
    });

    return found.map((row) => {
        // read who created it, when, and its reference
        const fields = Table.record(type.table, row);
        const { createdBy, createdAt } = fields;
        const own = ObjectRow.parse(row);

        return {
            reference: ObjectReference.parse({ ...rows.object, id: own.id, scope: own.scope }),
            by:
                createdBy === null || createdBy === undefined
                    ? undefined
                    : Subject.parse(createdBy),
            at: Number(createdAt),
            fields,
        };
    });
}

/** Read the principal who created an object, absent for one nobody did. */
function creatorOf(type: ObjectType, row: SelectRecord<Table>): Subject | undefined {
    return Subject.safeParse(Table.record(type.table, row)["createdBy"]).data;
}

/** Credit the rows the space created for an object to who created the object. */
function creditRows(
    rows: readonly StateRow[],
    type: ObjectType,
    row: SelectRecord<Table>,
): readonly StateRow[] {
    const creator = creatorOf(type, row);

    return rows.map((each) =>
        each.by !== undefined && principal.space.is(each.by) ? { ...each, by: creator } : each,
    );
}

/** Read the object of a state and the one with its notices, absent once either or its rows left. */
async function readObject(
    call: MethodCall,
    state: NotificationState,
    id: string,
    rows: readonly StateRow[],
): Promise<
    | {
          readonly type: ObjectType;
          readonly row: SelectRecord<Table>;
          readonly source: ObjectReference;
          readonly parent: ObjectReference;
      }
    | undefined
> {
    // refer to it by its type, or as its rows do
    const [first] = rows;
    if (state.rows !== undefined && first === undefined) {
        return undefined;
    }
    const referred: unknown =
        state.object === "any"
            ? first?.fields[present(state.rows, "the rows of a state").by]
            : { ...state.object, id };
    const source = ObjectReference.parse(Object.assign({ scope: call.scope }, referred));

    // read it where its type takes notices, or where the object inside it does
    const type = call.requireType(source);
    const isAttached = state.parent !== undefined || type.attaches(notice);
    const row = isAttached ? await call.read(type.table).findFirst({ where: { id } }) : undefined;
    if (row === undefined) {
        return undefined;
    }
    // put its notices on the object itself
    else if (state.parent === undefined) {
        return { type, row, source, parent: source };
    }

    // put a scope's notices on the one object inside it
    const { object, where } = state.parent;
    const inside = call.requireType(object);
    const condition = {
        AND: [
            { scope: id },
            inside.lifecycle.where(["live"]),
            bind({ now: call.now, timeZone: "UTC" }, where),
        ],
    };
    const found = await call.read(inside.table).findFirst({ where: condition });
    const { scope } = ObjectRow.parse(row);

    return found === undefined
        ? undefined
        : {
              type,
              row,
              source: { ...source, scope },
              parent: inside.reference(id, ObjectRow.parse(found).id),
          };
}

/** Read the people a state tells now who may read its object, each with the rows that count. */
async function readRecipients(
    call: MethodCall,
    state: NotificationState,
    { type, row, source }: NonNullable<Awaited<ReturnType<typeof readObject>>>,
    rows: readonly StateRow[],
): Promise<
    readonly {
        readonly person: Subject;
        readonly reason: Reason;
        readonly thread: string;
        readonly counted: readonly StateRow[];
    }[]
> {
    // name the people, each with the rows that count for them
    const { audience } = state;
    const fields = Table.record(type.table, row);
    const reason = audience.kind === "creator" ? "author" : audience.reason;
    const named = await readNamed(call, audience, { fields, source, rows });
    const told = named
        .filter(({ person }) => principal.user.is(person))
        .filter((each) => state.rows === undefined || each.counted.length > 0)
        .map((each) => ({ ...each, reason }));

    // keep those who may read the object, which is in use and in the state in their time zone
    const { where } = state;
    const isIn = await Promise.all(
        told.map(async ({ person }) => {
            // read the object where it is in the state
            const { timeZone } = await Recipient.profile(call, person);
            const condition = {
                AND: [
                    { id: source.id },
                    type.lifecycle.where(["live"]),
                    bind({ now: call.now, timeZone }, where),
                ],
            };
            const current = await call.read(type.table).findFirst({ where: condition });

            return (
                current !== undefined &&
                (await call.permits(person, type.permission("read"), source))
            );
        }),
    );

    return told.filter((_, index) => isIn[index] === true);
}

/** A person a state names in a thread, with the rows that count for them there. */
interface Named {
    /** The person. */
    readonly person: Subject;
    /** The object, or the one row the person is told of. */
    readonly thread: string;
    /** The rows. */
    readonly counted: readonly StateRow[];
}

/** Read whom an audience names: once per row for the rows, else once with the others' rows. */
async function readNamed(
    call: MethodCall,
    audience: NotificationState["audience"],
    state: {
        readonly fields: Readonly<Record<string, unknown>>;
        readonly source: ObjectReference;
        readonly rows: readonly StateRow[];
    },
): Promise<readonly Named[]> {
    // name whoever has the permission on a row, for each row on its own
    const { fields, source, rows } = state;
    if (audience.kind === "rows") {
        const named = await Promise.all(
            rows.map(async (row) =>
                (await readPermitted(call, row.reference, audience.permission, row.by)).map(
                    (person) => ({ person, thread: row.reference.id, counted: [row] }),
                ),
            ),
        );

        return named.flat();
    }

    // name the person of each row once, with the rows of others that name them
    if (audience.kind === "rowField") {
        const named = rows
            .map((row) => ({ row, person: Subject.parse(row.fields[audience.field]) }))
            .filter(({ row, person }) => row.by === undefined || !Subject.same(row.by, person));
        const people = Map.groupBy(named, ({ person }) => Subject.key(person));

        return [...people.values()].map((group) => ({
            person: nth(group, 0).person,
            thread: source.id,
            counted: group.map(({ row }) => row),
        }));
    }

    // name the creator, the person of a field, or whoever has the permission on the object
    const creator = Subject.safeParse(fields["createdBy"]).data;
    const people =
        audience.kind === "permission"
            ? await readPermitted(call, source, audience.permission, creator)
            : [
                  audience.kind === "creator"
                      ? creator
                      : Subject.safeParse(fields[audience.field]).data,
              ];

    // count the rows of the others for each
    return people
        .filter((each) => each !== undefined)
        .map((person) => ({
            person,
            thread: source.id,
            counted: rows.filter(({ by }) => by === undefined || !Subject.same(by, person)),
        }));
}

/** Read every user with a permission on an object, but its creator, who waits for the others. */
async function readPermitted(
    call: MethodCall,
    source: ObjectReference,
    permission: string,
    creator: Subject | undefined,
): Promise<readonly Subject[]> {
    // read every page
    const people: Subject[] = [];
    let page: readonly Subject[];
    do {
        const last = people.at(-1);
        const after = last === undefined ? {} : { after: Subject.key(last) };
        page = await permitted(call, source, permission, { ...after, limit: PAGE });
        people.push(...page);
    } while (page.length === PAGE);

    return people.filter((each) => creator === undefined || !Subject.same(each, creator));
}

/** Bind the times of a state's condition to a moment, every row matching without one. */
function bind(moment: Moment, condition: NotificationState["where"]) {
    return condition === undefined
        ? {}
        : Condition.bind(condition, (name) => Moment.read(moment, name));
}

/** A comparison of a state's condition: a field, how it compares, and the time it compares to. */
interface Comparison {
    /** The compared field, or the combination. */
    readonly field: string;
    /** The operator, empty for an equality. */
    readonly operator: string;
    /** The time relative to now, absent for any other value. */
    readonly time: Now | undefined;
    /** The comparison as the condition writes it. */
    readonly entry: Controller["when"][string];
}

/** Join comparisons, each field's in one condition. */
function join(comparisons: readonly Pick<Comparison, "field" | "entry">[]): Controller["when"] {
    const when: Record<string, Comparison["entry"]> = {};
    for (const { field, entry } of comparisons) {
        const known = when[field];
        when[field] = Condition.is(known) && Condition.is(entry) ? { ...known, ...entry } : entry;
    }

    return when;
}

/** Read a time some hours ahead where it compares to a date, as clocks ahead of UTC do. */
function shifted(time: Now | undefined, hours: number): Now {
    const now = present(time, "a time");

    return now.scale === "date" ? now.plus({ hours }) : now;
}

/** List the conditions the time alone brings an object into: a state's start, and each end. */
function turnsOf(where: JsonCondition): readonly {
    readonly turn: "start" | "end";
    readonly name: string;
    readonly isDated: boolean;
    readonly when: Controller["when"];
}[] {
    // split the comparisons to the time into the ones that start the state and the ones that end it
    const comparisons = Object.entries(where).flatMap(([field, entry]): Comparison[] =>
        Condition.is(entry)
            ? Object.entries(entry).map(([operator, value]) => ({
                  field,
                  operator,
                  time: NotificationState.time(value),
                  entry: { [operator]: value },
              }))
            : [{ field, operator: "", time: undefined, entry }],
    );
    const starts = comparisons.filter(
        ({ time, operator }) => time !== undefined && STARTS.has(operator),
    );
    const ends = comparisons.filter(
        ({ time, operator }) => time !== undefined && !STARTS.has(operator),
    );
    const rest = comparisons.filter(({ time }) => time === undefined);

    // follow each time zone where a date starts or ends the state, as the day turns there
    const isDated = comparisons.some(({ time }) => time?.scale === "date");

    // start once every start passed, and end once any end did
    return (isDated ? ZONE_HOURS : [0]).flatMap((hours) => [
        ...(starts.length === 0
            ? []
            : [
                  {
                      turn: "start" as const,
                      name: `start.${String(hours)}`,
                      isDated,
                      when: join([
                          ...rest,
                          ...starts.map(({ field, operator, time }) => ({
                              field,
                              entry: { [operator]: shifted(time, hours) },
                          })),
                      ]),
                  },
              ]),
        ...ends.map(({ field, operator, time }) => ({
            turn: "end" as const,
            name: `end.${field}.${String(hours)}`,
            isDated,
            when: join([
                ...rest,
                { field, entry: { [operator === "gt" ? "lte" : "lt"]: shifted(time, hours) } },
            ]),
        })),
    ]);
}
