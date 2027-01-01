import {
    type ActionContext,
    Casing,
    Choice,
    type Field,
    Address,
    Location,
    Method,
    ObjectAppearance,
    TITLE_LINE,
    type ObjectGroup,
    ObjectNesting,
    type ObjectType,
    Layout,
    ObjectTableDisplay,
    ValueType,
    type Attached,
    ObjectFormat,
    TextSpan,
    RelationGraph,
    type VersionId,
} from "@destack/object";
import { account, space, user } from "@destack/account/object";
import { Condition, Row } from "@destack/db";
import { t } from "@destack/locale";
import { installation } from "@destack/installation/object";
import {
    type JsonObject,
    type JsonValue,
    nth,
    present,
    schema,
    type TimeScale,
    TimeZone,
} from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { Embed, Mention } from "@destack/object/markdown";
import type { CommandContext } from "../command/context.ts";
import { GAP, INDENT, MARGIN, type Mark, type Terminal } from "./index.ts";
import type { DiscoveryType } from "../catalog/type.ts";
import { ABSENT, ABSENT_PROGRAM, Cell } from "./cell.ts";
import { Grid } from "./grid.ts";
import { Page, type PageLine } from "./page.ts";
import { BoardPage } from "./display/board.ts";
import { ListPage } from "./display/list.ts";
import { CalendarPage } from "./display/calendar.ts";
import { FeedPage } from "./display/feed.ts";
import { GalleryPage } from "./display/gallery.ts";
import { TablePage } from "./display/table.ts";
import { TimelinePage } from "./display/timeline.ts";

/** A group of rows under its heading: the choice of its value, and the rows. */
export interface HeadedGroup {
    /** The choice heading the group. */
    readonly choice: Choice;
    /** The rows in the group. */
    readonly rows: readonly JsonObject[];
    /** The groups inside it by the layout's next field, none past the last. */
    readonly groups: readonly HeadedGroup[];
}

/** A group drawn as a heading over its lines, and over the groups inside it. */
export interface DrawnGroup {
    /** The key, unique among all groups of the drawing. */
    readonly key: string;
    /** The title alone, without its count. */
    readonly title: string;
    /** The heading. */
    readonly heading: string;
    /** The rows in the group. */
    readonly rows: readonly JsonObject[];
    /** The groups inside it, whose headings come in place of its rows' lines. */
    readonly groups: readonly DrawnGroup[];
}

/** The width a drawing takes when the terminal reports none: 80 columns, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The mark of an object in its color. */
const ACCENT_DOT = "●";

/** The dot between the values of a card. */
const DETAIL_GAP = " · ";

/** The narrowest board column: three beside each other on a VT100. */
const BOARD_COLUMN = 22;

/** The widest board column, about the characters of a title on two lines. */
const BOARD_COLUMN_WIDEST = 44;

/** The widest a text wraps at: 100 columns, past which lines read poorly. */
const READING_COLUMNS = 100;

/** The narrowest terminal a calendar draws its month beside its agenda on. */
const SIDE_BY_SIDE = 60;

/** The indent of an object under its group's heading. */
const GROUPED = "  ";

/** The answer without a row or value. */
const NOTHING_FOUND = t.context("title")`Nothing found`;

/** The word for a value that a change found or left empty. */
const NONE = t.context("option")`None`;

/** The terminal a frame draws on: its styles, place, messages and width. */
export type Surface = Pick<
    Terminal,
    | "style"
    | "isBold"
    | "mark"
    | "sentence"
    | "values"
    | "tone"
    | "swatch"
    | "line"
    | "next"
    | "markdown"
    | "isTerminal"
    | "timeZone"
    | "locale"
    | "localization"
    | "columns"
>;

/** The objects some rows reference, by reference field, then identifier. */
export type ReferencedObjects = ReadonlyMap<string, ReadonlyMap<string, Referenced>>;

/** The types whose objects print as their address: people, accounts, spaces and installations. */
const ADDRESSED: readonly ObjectType[] = [user, account, space, installation];

/** The objects of one type that rows refer to in a column. */
export interface Reference {
    /** The column holding the ids. */
    readonly column: string;
    /** The package declaring the type. */
    readonly packageId: string;
    /** The type. */
    readonly type: string;
    /** The ids, each with the scope of its object. */
    readonly ids: Map<string, string>;
    /** Whether the column is the type's numbering key. */
    readonly isKey: boolean;
}

/** An object a row refers to, and its type. */
export interface Referenced {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object. */
    readonly row: JsonObject;
    /** The address people type for it, such as a person's `@handle`, absent for none. */
    readonly address: string | undefined;
}

/** A row placed on a page: its depth and the guide drawn before it. */
interface Placed {
    /** The object. */
    readonly row: JsonObject;
    /** The depth below the page's roots. */
    readonly depth: number;
    /** The indent of the line below its group's heading. */
    readonly indent: string;
    /** The guide before the title, from the object's parent. */
    readonly guide: string;
}

/** One drawing: the terminal, the moment, and the objects the rows reference. */
export class Frame {
    /** The terminal drawn on. */
    readonly terminal: Surface;
    /** Where the frame draws: for whom, in which space, and when near times read from. */
    readonly context: ActionContext;
    /** The objects the rows reference, which a person reads by title, none for a program. */
    readonly references: References;
    /** The relations between the drawn types. */
    readonly relations: RelationGraph;
    /** The properties people added to the drawn type, by their name in queries. */
    readonly properties: Readonly<Record<string, Field>>;
    /** What is attached to the rows and refers to other objects, such as tags. */
    readonly attached: readonly Attached[];

    /** Create a frame on a terminal. */
    constructor(
        terminal: Surface,
        context: ActionContext,
        references: ReferencedObjects,
        relations: RelationGraph,
        properties: Readonly<Record<string, Field>>,
        attached: readonly Attached[] = [],
    ) {
        // draw on the terminal where it draws
        this.terminal = terminal;
        this.context = context;
        this.references = new References(terminal, references);
        this.relations = relations;
        this.properties = properties;
        this.attached = attached;
    }

    /** Open a frame for some rows, with the objects their columns and a person need. */
    static async of(
        context: CommandContext,
        noun: DiscoveryType,
        rows: readonly JsonObject[],
        acting: ActionContext,
        columns: readonly string[] = [],
        at?: VersionId,
    ): Promise<Frame> {
        // read the properties the rows have values of or the columns show
        const { terminal } = context;
        const properties = await noun.rowProperties(rows, context);

        // read what is attached to them for a person or a column, and each referenced type's objects
        const isAttached = noun.type.attachments.some(({ object }) =>
            columns.includes(object.plural),
        );
        const attached =
            terminal.isTerminal || isAttached
                ? await (await Frame.#format(context, noun)).attached(noun.type, rows, at)
                : [];
        const references = await References.read(context, [
            ...References.rows(noun.type, rows, noun.relations),
            ...attached.flatMap(({ name, byParent }) =>
                References.subjects(name, [...byParent.values()].flat()),
            ),
        ]);

        return new Frame(terminal, acting, references, noun.relations, properties, attached);
    }

    /** Draw one object's fields with the objects it refers to, for a program as words. */
    static async record(
        context: CommandContext,
        noun: DiscoveryType,
        row: JsonObject,
        acting: ActionContext,
        at?: VersionId,
    ): Promise<string> {
        // write the words a program reads, one field a line
        const { terminal } = context;
        const { type } = noun;
        if (!terminal.isTerminal) {
            return await Frame.#written(context, noun, row, at);
        }

        // draw it with the objects it refers to
        const frame = await Frame.of(context, noun, [row], acting, [], at);

        return frame.record(row, type);
    }

    /** Open the format of a noun's objects, reading what they refer to in their store. */
    static async #format(context: CommandContext, noun: DiscoveryType): Promise<ObjectFormat> {
        const remote = await noun.client(context);

        return new ObjectFormat({
            relations: noun.relations,
            localization: context.terminal.localization,
            timeZone: context.environment.timeZone,
            list: (type, where) => remote.list(type, { where: Condition.schema.parse(where) }),
            address: async (subject) =>
                ADDRESSED.some((each) => each.is(subject))
                    ? await context.address(Location.of(Subject.object(subject)))
                    : undefined,
        });
    }

    /** Write one object for a program: a field a line, then its texts as Markdown. */
    static async #written(
        context: CommandContext,
        noun: DiscoveryType,
        row: JsonObject,
        at?: VersionId,
    ): Promise<string> {
        // write the object's properties and texts
        const { type } = noun;
        const texts = ObjectFormat.texts(type);
        const format = await Frame.#format(context, noun);
        const [written = {}] = await format.format(type, [row], [...type.properties, ...texts], at);

        // write each value on its line, the properties people added too, then each text
        const { properties, ...values } = written;
        const entries = Object.entries({
            ...values,
            ...schema.jsonObject().parse(properties ?? {}),
        });
        const fields = entries.filter(([name]) => !texts.includes(name));

        return [
            ...fields.map(
                ([name, value]) =>
                    `${name}\t${Array.isArray(value) ? value.join(", ") : Frame.key(value)}`,
            ),
            ...entries
                .filter(([name]) => texts.includes(name))
                .flatMap(([name, value]) => ["", name, Frame.key(value)]),
        ].join("\n");
    }

    /** Read the identifier a reference or person field's value refers to, none for no value. */
    #identifier(type: ObjectType, field: string, value: JsonValue | undefined): string | undefined {
        // tell a person field from a reference field
        const declared = type.fields[field];
        const isPerson = this.relations.valueType(type, field, this.properties).kind === "person";
        const isReferring = declared !== undefined && (declared.isObjectReference || isPerson);

        // read the id of the object, or of the one whose people it refers to
        if (!isReferring || value === null || value === undefined) {
            return undefined;
        }

        return Subject.parse(value).id;
    }

    /** Read the field titling a type's objects, the identifier for a type titling none. */
    static title(type: ObjectType): string {
        return type.presentation.title ?? "id";
    }

    /** Filter rows to those whose title contains a text, ignoring case. */
    titled(rows: readonly JsonObject[], type: ObjectType, filter: string): JsonObject[] {
        return rows.filter((row) =>
            this.titleText(type, row).toLowerCase().includes(filter.toLowerCase()),
        );
    }

    /** Read a row's title as text in the terminal's locale, else its identifier. */
    titleText(type: ObjectType, row: JsonObject): string {
        return TITLE_LINE.plain(Cell.title(type, row, this.terminal, this.context.moment.now));
    }

    /** Write a key the cursor and folds follow: text as it is, any other value as JSON. */
    static key(value: unknown): string {
        return typeof value === "string" ? value : JSON.stringify(value);
    }

    /** Read the columns a table shows: its display's, else the title, key fields and id. */
    static columns(type: ObjectType, display: ObjectTableDisplay): readonly string[] {
        // take the display's columns as named
        if (display.fields !== undefined) {
            return display.fields;
        }

        // else put a key or number first and an identifier last, around the title, state and key fields
        const { title } = type.presentation;
        const state = Frame.state(type);
        const isShort = type.keyed !== undefined || type.numbering !== undefined;
        const shown = [title, state, ...type.card].filter(
            (column) => column !== undefined && Object.hasOwn(type.fields, column),
        );

        return [...new Set(isShort ? ["id", ...shown] : [...shown, "id"])].filter(
            (column) => column !== undefined,
        );
    }

    /** List the columns a person reads: the number, the title, the time, then the others. */
    columns(
        type: ObjectType,
        display: ObjectTableDisplay,
        fields: readonly string[] = Frame.columns(type, display),
    ): readonly string[] {
        // use the columns of the person
        if (display.fields !== undefined) {
            return display.fields;
        }

        // order the columns of the type
        const { time } = type.presentation;
        const title = Frame.title(type);
        const others = fields.filter((column) => column !== "id" && column !== title);

        return [
            ...new Set([
                ...(type.numbering === undefined ? [] : ["id"]),
                title,
                ...(time === undefined ? [] : [time]),
                ...others,
            ]),
        ];
    }

    /** Write rows' columns as cells, a time to the second in rows that share a minute. */
    rows(type: ObjectType, rows: readonly JsonObject[], columns: readonly string[]): Cell[][] {
        // find the minutes that rows share, by column
        const shared = new Map(
            columns.map((column) => {
                const instants = rows.map((row) => this.#instant(type, row, column));

                return [column, Cell.shared(instants.filter((each) => each !== undefined))];
            }),
        );

        return rows.map((row) => this.cells(type, row, columns, shared));
    }

    /** Read the instant of a time column, or of the title of an untitled object. */
    #instant(type: ObjectType, row: JsonObject, column: string): number | undefined {
        // read the title's
        if (column === Frame.title(type)) {
            return Cell.instant(type, row);
        }

        // read a time's
        const valueType = this.relations.valueType(type, column, this.properties);
        const value = valueType.kind === "time" ? type.value(row, column) : undefined;

        return valueType.kind === "time" && value !== undefined
            ? ValueType.milliseconds(valueType, value)
            : undefined;
    }

    /** Write a row's columns as cells, with a bold title and titled references. */
    cells(
        type: ObjectType,
        row: JsonObject,
        columns: readonly string[],
        shared: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
    ): Cell[] {
        const { terminal } = this;

        return columns.map((column) => {
            // write the key or identifier people use, dim
            if (column === "id") {
                const id = ObjectAppearance.word(type, row);

                return { ...Cell.plain(id), paint: (text: string) => terminal.style("dim", text) };
            }

            // write what is attached by its titles
            const attached = this.attached.find(({ attachment }) => attachment === column);
            if (attached !== undefined) {
                return this.attachedCell(attached, row);
            }

            // read how precise a time is among those of the other rows
            const instant = column === "id" ? undefined : this.#instant(type, row, column);
            const precision =
                instant === undefined
                    ? "minute"
                    : Cell.precision(instant, shared.get(column) ?? new Set());

            // write the time or key of an untitled object
            const isTitle = column === type.presentation.title;
            const isUntitled = isTitle && (type.value(row, column) ?? "") === "";
            if (isUntitled && terminal.isTerminal) {
                const { time } = type.presentation;
                const isRepeated = time !== undefined && columns.includes(time);
                const { now } = this.context.moment;
                const text =
                    instant === undefined
                        ? this.titleText(type, row)
                        : Cell.moment(instant, terminal, now, precision);

                return {
                    ...Cell.plain(isRepeated ? "" : text),
                    paint: (each) => terminal.style("bold", each),
                };
            }

            // write references, periods and plain values
            const value = type.value(row, column);
            const id = this.#identifier(type, column, value);
            const referenced = id === undefined ? undefined : this.references.get(column, id);
            const tone = ObjectAppearance.tone(type, column, row, this.context);
            const { moment } = this.context;
            const period =
                terminal.isTerminal && value !== undefined
                    ? type.timed?.title(column, value, terminal.localization, moment)
                    : undefined;
            const drawn =
                referenced !== undefined
                    ? Cell.plain(this.references.label(referenced))
                    : period !== undefined
                      ? Cell.plain(period)
                      : Cell.of(
                            this.relations.valueType(type, column, this.properties),
                            value,
                            terminal,
                            moment.now,
                            precision,
                        );

            // paint a value in its tone, and set the title apart in bold
            const toned =
                tone === undefined
                    ? drawn
                    : { ...drawn, paint: (text: string) => terminal.tone(tone, text) };

            return isTitle
                ? { ...toned, paint: (text: string) => terminal.style("bold", toned.paint(text)) }
                : toned;
        });
    }

    /** Head a column by its label, the identifier as ID, else by its name or its relation. */
    heading(type: ObjectType, column: string): string {
        // read the column's label, the identifier's for the id column
        const field = type.fields[column];
        const name = field?.reference === undefined ? column : field.relationAt(column);
        const label =
            column === "id"
                ? t.context("label")`ID`
                : (this.properties[column]?.label ?? type.label(column));

        // write a column without a label as a sentence of its words, such as Due at for dueAt
        const words = Casing.kebab(name).replaceAll("-", " ");

        return label === undefined
            ? this.terminal.localization.capitalize(words)
            : this.terminal.localization.capitalize(this.terminal.localization.render(label));
    }

    /** Write rows as a table for a program, the columns separated by tabs. */
    table(rows: readonly JsonObject[], columns: readonly string[], type: ObjectType): string {
        return rows
            .map((row) =>
                this.cells(type, row, columns)
                    .map(({ text }) => text)
                    .join("\t"),
            )
            .join("\n");
    }

    /** Say what a method did to an object, for a person with the identifier of a new one alone. */
    receipt(
        method: string,
        type: ObjectType,
        row: JsonObject,
        addressed: string | undefined,
        object: ObjectType = type,
        spaceTitle?: string,
    ): string {
        // title the object, or count it without a title
        const { terminal } = this;
        const isEmpty = Object.keys(row).length === 0;
        const instant = isEmpty ? undefined : Cell.instant(type, row);
        const isNamed = !isEmpty && (instant === undefined || !terminal.isTerminal);
        const label = isNamed ? this.titleText(type, row) : "";
        const objects = label === "" ? type.amount(1) : type.titled(label);
        const isOwn = object === type && row["id"] !== undefined;
        const id = isOwn ? ObjectAppearance.identifier(type, row) : addressed;

        // skip a repeated or long identifier
        const isWritten = object === type && addressed !== undefined;
        const isLong = isOwn && id === row["id"];
        const isShown = !terminal.isTerminal || (!isWritten && !isLong);

        // add the time and the space
        const { time } = type.presentation;
        const at = isEmpty || time === undefined ? undefined : row[time];
        const moment =
            typeof at === "number" && terminal.isTerminal
                ? Cell.moment(at, terminal, this.context.moment.now)
                : undefined;
        const details = [isShown ? id : undefined, moment, spaceTitle];

        return terminal.line(
            "done",
            object.message(method, "success", objects),
            details.filter((each) => each !== undefined).join(GAP),
        );
    }

    /** Draw each labeled value a person changed, before and after, empty where none differ. */
    changes(type: ObjectType, before: JsonObject, after: JsonObject): string {
        // take the shown fields and the properties that differ as they read
        const { terminal } = this;
        const fields = Object.entries(type.fields).filter(([, field]) => field.isShown);
        const names = [...fields.map(([name]) => name), ...Object.keys(this.properties)];
        const rows = names.flatMap((name) => {
            // compare the value as it reads
            const label = type.label(name) ?? this.properties[name]?.label;
            const [from, to] = [before, after].map((row) => {
                const { text } = nth(this.cells(type, row, [name]), 0);

                return text === "" ? terminal.localization.render(NONE) : text;
            });
            const isChanged = label !== undefined && from !== to;

            return isChanged ? [[this.heading(type, name), `${from} → ${to}`] as const] : [];
        });

        return terminal.values(rows);
    }

    /** Draw what a method answered that is no object of the type: rows, values or one value. */
    answer(result: JsonValue): string {
        // read the list an answer has alone
        const { terminal } = this;
        const record = schema.jsonObject().safeParse(result).data;
        const [only, ...others] = record === undefined ? [] : Object.values(record);
        const list = Array.isArray(result)
            ? result
            : Array.isArray(only) && others.length === 0
              ? only
              : undefined;

        // tell that a list is empty
        if (list?.length === 0) {
            return `${INDENT}${terminal.localization.render(NOTHING_FOUND)}`;
        }
        // draw each entry of a list as its values
        else if (list !== undefined) {
            return list.map((each) => this.answer(schema.json().parse(each))).join("\n\n");
        }
        // draw a record's values under their names
        else if (record !== undefined) {
            const rows = Object.entries(record).flatMap(([name, value]) => {
                const text = value === undefined ? undefined : Frame.plain(value);

                return text === undefined
                    ? []
                    : [[Casing.kebab(name).replaceAll("-", " "), text] as const];
            });

            return terminal.values(rows);
        }
        // write one value alone
        else {
            return `${INDENT}${Frame.plain(result) ?? terminal.localization.render(NOTHING_FOUND)}`;
        }
    }

    /** Write a value of an unknown type as text, a reference as its identifier, none for null. */
    static plain(value: JsonValue): string | undefined {
        const reference = Subject.safeParse(value).data;

        return value === null
            ? undefined
            : typeof value === "object"
              ? (reference?.id ?? JSON.stringify(value))
              : String(value);
    }

    /** Write what is attached to a row by titles, each after a dot in its color. */
    attachedCell({ name, byParent }: Attached, row: JsonObject): Cell {
        // read each object's title and color
        const { terminal } = this;
        const subjects = byParent.get(schema.string().parse(row["id"])) ?? [];
        const looks = subjects.map((subject) => {
            const referenced = this.references.get(name, subject.id);

            return referenced === undefined
                ? { title: subject.id }
                : ObjectAppearance.of(
                      referenced.type,
                      referenced.row,
                      this.context,
                      terminal.localization,
                  );
        });

        // paint the dots in order, those cut off left out
        const paint = (text: string) => {
            const colors = looks.values();

            return text.replaceAll(ACCENT_DOT, (dot) => {
                const look = colors.next().value;

                return look !== undefined && "color" in look && look.color !== undefined
                    ? terminal.swatch(look.color, dot)
                    : terminal.style("dim", dot);
            });
        };

        // separate the titles by commas for a program
        if (!terminal.isTerminal) {
            return Cell.plain(looks.map(({ title }) => title).join(", ") || ABSENT_PROGRAM);
        }

        return {
            ...Cell.plain(looks.map(({ title }) => `${ACCENT_DOT} ${title}`).join("  ")),
            paint,
        };
    }

    /** Mark a row by the work on it, else by its status or its color, blank for none. */
    mark(type: ObjectType, row: JsonObject): string {
        // show the work a condition waits on
        const { terminal } = this;
        const standing = this.standing(type, row);
        if (standing !== undefined) {
            return terminal.mark(standing.mark);
        }

        // show the status
        const state = Frame.state(type);
        const value = state === undefined ? undefined : type.value(row, state);
        const valueType = state === undefined ? undefined : this.relations.valueType(type, state);
        const status =
            valueType?.kind === "choice" && value !== undefined
                ? Cell.mark(valueType, value, terminal)
                : undefined;
        if (status !== undefined) {
            return status.paint(status.text);
        }

        // show the color
        const { color } = ObjectAppearance.of(type, row, this.context, terminal.localization);

        return color === undefined ? " " : terminal.swatch(color, ACCENT_DOT);
    }

    /** Read the condition a row waits on or failed, none for a current row. */
    standing(
        type: ObjectType,
        row: JsonObject,
    ): { readonly mark: Mark; readonly title: string } | undefined {
        // read what keeps it from being current, where its reader sees that
        const { conditions } = type.controlled;
        const isRead = [row["generation"], row["conditions"]].every(
            (each) => each !== null && each !== undefined,
        );
        const cause = isRead && type.conditions.length > 0 ? type.cause(Row.parse(row)) : null;
        if (cause === null) {
            return undefined;
        }
        const title = conditions[cause.name]?.title;

        return {
            mark: cause.progress === "failed" ? "failed" : "running",
            title: title === undefined ? "" : this.terminal.localization.render(title),
        };
    }

    /** Read the field of the state a type's objects move through, none for a type without one. */
    static state(type: ObjectType): string | undefined {
        return Object.entries(type.fields).find(
            ([, field]) => field.machine !== undefined && !field.isHidden,
        )?.[0];
    }

    /** Draw the same objects at another width, such as a list without its tags beside a preview. */
    within(columns: number, attached: readonly Attached[] = this.attached): Frame {
        // take each of the terminal's parts, which reads its width as it stands
        const { terminal } = this;
        const surface: Surface = {
            style: terminal.style,
            isBold: terminal.isBold,
            mark: (mark, ticks) => terminal.mark(mark, ticks),
            sentence: (message) => terminal.sentence(message),
            values: (rows) => terminal.values(rows),
            tone: terminal.tone,
            swatch: terminal.swatch,
            line: (...line) => terminal.line(...line),
            next: (command) => terminal.next(command),
            markdown: (text, width) => terminal.markdown(text, width),
            isTerminal: terminal.isTerminal,
            timeZone: terminal.timeZone,
            locale: terminal.locale,
            localization: terminal.localization,
            columns,
        };
        const { context, references, relations, properties } = this;

        return new Frame(surface, context, references.objects, relations, properties, attached);
    }

    /** Draw one object under its title: a line per value, its tags, then its texts. */
    record(row: JsonObject, type: ObjectType): string {
        // head a person's record with the object's title and identifier
        const { terminal } = this;
        const title = type.presentation.title;
        const isHeaded = title !== undefined && this.titleText(type, row) !== "";
        const properties = new Set(type.properties);

        // identify it by its key, unless the key is its title
        const headed = this.titleText(type, row);
        const word = ObjectAppearance.word(type, row);

        // show the properties under the heading
        const listed = Object.keys(row).filter(
            (field) => properties.has(field) && (!isHeaded || field !== title),
        );
        const custom = Object.keys(this.properties).filter(
            (name) => type.value(row, name) !== undefined,
        );

        // show each rich text whole below the fields
        const texts = Object.keys(row).flatMap((field) => {
            // draw the type's unhidden rich text, and leave an empty or absent one out
            const valueType =
                type.fields[field] === undefined
                    ? undefined
                    : this.relations.valueType(type, field);
            const value = row[field];
            const markdown =
                type.fields[field]?.isHidden === false &&
                valueType?.kind === "text" &&
                valueType.form === "spans" &&
                value !== null &&
                value !== undefined
                    ? Cell.markdown(
                          valueType,
                          value,
                          (subject) => this.references.mention(field, subject),
                          "text",
                      )
                    : "";

            return markdown === "" ? [] : [{ field, markdown }];
        });
        const fields = [
            ...listed.filter((field) => !texts.some((text) => text.field === field)),
            ...custom,
        ];

        // pair each value with its heading, then the titles of what is attached
        const cells = this.cells(type, row, fields);
        const lines = [
            ...fields.map((field, index) => ({
                heading: this.heading(type, field),
                cell: this.#titled(type, row, field) ?? nth(cells, index),
            })),
            ...this.attached.map((each) => ({
                heading: this.heading(type, each.attachment),
                cell: this.attachedCell(each, row),
            })),
        ].filter(({ cell }) => cell.text !== ABSENT);
        const width = Math.max(0, ...lines.map(({ heading }) => Cell.width(heading)));
        const columns = Math.min(terminal.columns ?? DEFAULT_COLUMNS, READING_COLUMNS);
        const head = isHeaded
            ? [
                  `${MARGIN}${this.mark(type, row)}${MARGIN}${terminal.style("bold", headed)}${GAP}${terminal.style("dim", word === headed ? ObjectAppearance.identifier(type, row) : word)}`,
                  "",
              ]
            : [];

        return [
            ...head,
            ...lines.map(
                ({ heading, cell }) =>
                    `${INDENT}${terminal.style("dim", heading.padEnd(width))}${GAP}${cell.paint(cell.text)}`,
            ),
            ...texts.flatMap(({ field, markdown }, index) => [
                ...(index === 0 && lines.length === 0 ? [] : [""]),
                `${INDENT}${terminal.style("dim", this.heading(type, field))}`,
                ...terminal
                    .markdown(markdown, columns - INDENT.length)
                    .split("\n")
                    .map((line) => (line === "" ? "" : `${INDENT}${line}`)),
            ]),
        ].join("\n");
    }

    /** Write a reference as its object's title, its key dim after it, none for another field. */
    #titled(type: ObjectType, row: JsonObject, field: string): Cell | undefined {
        // read the object, written by its address where it has one
        const id = this.#identifier(type, field, type.value(row, field));
        const referenced = id === undefined ? undefined : this.references.get(field, id);
        if (referenced === undefined || referenced.address !== undefined) {
            return undefined;
        }

        // write its title alone where it has no key or number
        const { terminal } = this;
        const title = ObjectAppearance.title(
            referenced.type,
            referenced.row,
            terminal.localization,
        );
        const word = ObjectAppearance.word(referenced.type, referenced.row);
        const isKeyed = word !== title && word !== referenced.row["id"];

        return isKeyed
            ? {
                  ...Cell.plain(`${title}  ${word}`),
                  paint: () => `${title}  ${terminal.style("dim", word)}`,
              }
            : Cell.plain(title);
    }

    /** Group rows by each of a layout's fields in turn, each group under its value's choice. */
    groups(rows: readonly JsonObject[], layout: Layout, type: ObjectType): HeadedGroup[] {
        // split the rows by today's days
        const { localization } = this.terminal;
        const { moment } = this.context;
        if (Layout.period(layout) !== undefined) {
            const today = TimeZone.date(moment.timeZone, moment.now);
            const calendar = { timeZone: moment.timeZone, week: localization.week };

            return Layout.split(layout, rows, today, calendar).map((group) => ({
                choice: Choice.group(type, layout, group, this.context, localization),
                rows: group.rows,
                groups: [],
            }));
        }

        // list each field's choices
        const levels = Layout.values(layout).map((by) => {
            const { field, name } = type.grouping(layout, by, this.properties);
            const choices =
                field.choices === undefined
                    ? this.#referenced(type, name, rows)
                    : field.choices.map((each) => Choice.of(each, localization));

            return { field, choices };
        });
        const listings = levels.map(({ choices }) =>
            choices.flatMap((each) =>
                typeof each.value === "string" || typeof each.value === "number"
                    ? [each.value]
                    : [],
            ),
        );

        // head each group and those inside it by their values' choices, the ones of none first
        const headed = (group: ObjectGroup<JsonObject>): HeadedGroup => {
            const { field, choices } = present(levels[group.chain.length - 1], "a group's level");

            return {
                choice:
                    choices.find((each) => each.value === group.value) ??
                    Choice.none(localization, field),
                rows: group.rows,
                groups: group.groups.map(headed),
            };
        };

        return type.groups(layout, rows, listings, this.properties).map(headed);
    }

    /** List the objects a column's references point to as choices, in their own order. */
    #referenced(type: ObjectType, column: string, rows: readonly JsonObject[]): Choice[] {
        // label each object found, and leave one unread as its identifier
        const referenced = this.references.column(column);
        const ids = new Set(
            rows.flatMap((row) => {
                const id = this.#identifier(type, column, row[column]);

                return id === undefined ? [] : [id];
            }),
        );
        const found = [...ids].map((id) => ({ id, object: referenced?.get(id) }));
        const ordered = found.toSorted((one, other) =>
            placeOf(one.object?.row).localeCompare(placeOf(other.object?.row), "en"),
        );

        return ordered.map(({ id, object }) => ({
            value: id,
            title: object === undefined ? id : this.references.label(object),
        }));
    }

    /** Draw rows by a layout: records for a program, a drawing or the page for a person. */
    draw(
        rows: readonly JsonObject[],
        layout: Layout,
        type: ObjectType,
        window?: TimeScale,
    ): string {
        // write records for a program
        const { terminal } = this;
        const { display } = layout;
        if (!terminal.isTerminal) {
            return this.records(rows, layout, type, window);
        }

        // draw a board's columns, a calendar's month and a gallery's cards beside each other when they fit
        const columns = terminal.columns ?? DEFAULT_COLUMNS;
        const groups = display.kind === "board" ? this.groups(rows, layout, type) : [];
        const filled = groups.filter((group) => group.rows.length > 0).length;
        const share = Math.floor((columns - INDENT.length) / Math.max(1, filled)) - GAP.length;
        const width = Math.min(BOARD_COLUMN_WIDEST, share);
        if (display.kind === "board" && width >= BOARD_COLUMN) {
            return BoardPage.draw(this, groups, type, width, Layout.values(layout));
        } else if (display.kind === "calendar" && columns >= SIDE_BY_SIDE) {
            return CalendarPage.draw(this, rows, display, type, window, columns);
        } else if (display.kind === "gallery") {
            return GalleryPage.draw(this, rows, type);
        }

        return this.page(rows, layout, type, window).joined();
    }

    /** Write rows as tab-separated records for a program: each object's place and title. */
    records(
        rows: readonly JsonObject[],
        layout: Layout,
        type: ObjectType,
        window?: TimeScale,
    ): string {
        // write a table by its columns, any other layout as its kind's records
        const { display } = layout;
        if (display.kind === "table") {
            return this.table(rows, Frame.columns(type, display), type);
        }
        const records =
            display.kind === "feed"
                ? FeedPage.records(this, rows, layout, type)
                : display.kind === "timeline"
                  ? TimelinePage.records(this, rows, type)
                  : display.kind === "board" || display.kind === "list" || display.kind === "chart"
                    ? BoardPage.records(this, rows, layout, type)
                    : display.kind === "calendar"
                      ? CalendarPage.records(this, rows, display, type, window)
                      : GalleryPage.records(this, rows, type);

        return records.map((record) => record.join("\t")).join("\n");
    }

    /** Draw a layout as a page: a header, its lines of objects and groups, and a footer. */
    page(rows: readonly JsonObject[], layout: Layout, type: ObjectType, window?: TimeScale): Page {
        // draw the layout's kind
        const { display } = layout;
        switch (display.kind) {
            case "table":
                return TablePage.of(this, rows, display, type, layout.fields);
            // draw a list, a board's page and a chart's objects as group headings over lines
            case "list":
            case "board":
            case "chart":
                return ListPage.of(this, rows, layout, type);
            case "calendar":
                return CalendarPage.of(this, rows, display, type, window);
            case "timeline":
                return TimelinePage.of(this, rows, type);
            case "gallery":
                return GalleryPage.of(this, rows, type);
            case "feed":
                return FeedPage.of(this, rows, layout, type);
        }
    }

    /** Draw groups of rows as a page: each group's heading over its objects' lines. */
    grouped(
        groups: readonly DrawnGroup[],
        type: ObjectType,
        exclude: readonly string[],
        header: readonly string[],
        rows: readonly JsonObject[],
        nesting?: ObjectNesting,
        width?: number,
    ): Page {
        // draw each innermost group's rows indented below its heading, nested where the layout nests
        const placings = new Map<DrawnGroup, Placed[]>();
        const innermost = (group: DrawnGroup, depth: number): Placed[] => {
            if (group.groups.length > 0) {
                return group.groups.flatMap((inner) => innermost(inner, depth + 1));
            }
            const placed = Frame.placed(group.rows, nesting, depth + 1, GROUPED.repeat(depth));
            placings.set(group, placed);

            return placed;
        };
        // leave out the groups without objects, which one line lists below the others
        const filled = groups.filter((group) => group.rows.length > 0);
        const empty = groups.filter((group) => group.rows.length === 0);
        const placed = filled.flatMap((group) => innermost(group, 0));
        const byRow = new Map(
            this.lines(placed, type, exclude, "id", width).map((line) => [line.row, line]),
        );

        // draw each group's heading over its inner groups, else over its lines
        const drawn = (group: DrawnGroup, depth: number): PageLine[] => [
            {
                key: `group:${group.key}`,
                depth,
                row: undefined,
                text: `${INDENT}${GROUPED.repeat(depth)}${group.heading}`,
            },
            ...(group.groups.length === 0
                ? present(placings.get(group), "the rows of an innermost group").map(({ row }) =>
                      present(byRow.get(row), "the line of a grouped row"),
                  )
                : group.groups.flatMap((inner) => drawn(inner, depth + 1))),
        ];

        return new Page(
            header,
            [
                ...filled.flatMap((group) => drawn(group, 0)),
                ...(empty.length === 0
                    ? []
                    : [
                          {
                              key: "group:empty",
                              depth: 0,
                              row: undefined,
                              text: `${INDENT}${this.terminal.style("dim", `none in ${empty.map((group) => group.title).join(", ")}`)}`,
                          },
                      ]),
            ],
            this.counted(rows, type),
        );
    }

    /** Tell a person that a list is empty, and how to add an object where no filter hides them. */
    empty(type: ObjectType, noun: string, isFiltered: boolean, hasVerbs = true): string {
        // write the type's sentence
        const { terminal } = this;
        const told = `${INDENT}${terminal.localization.render(type.empty(isFiltered ? "filter" : "none"))}`;

        // tell how to add one where people create it
        const isCreatable =
            hasVerbs &&
            Object.values(type.methods).some(
                (method) => method.kind === "create" && Method.isRouted(method),
            );

        return isCreatable && !isFiltered
            ? `${told}\n${terminal.next(`destack ${noun} new`)}`
            : told;
    }

    /** Read how a layout nests its objects, none unless it shows children as a tree. */
    static nesting(layout: Layout, type: ObjectType): ObjectNesting | undefined {
        return layout.children === "tree" ? type.nesting : undefined;
    }

    /** Place rows below the levels above them: nested behind guides, else in a flat run. */
    static placed(
        rows: readonly JsonObject[],
        nesting: ObjectNesting | undefined,
        depth: number,
        indent: string,
    ): Placed[] {
        // place each row at the depth given, nested rows below their parents
        return nesting === undefined
            ? rows.map((row) => ({ row, depth, indent, guide: "" }))
            : ObjectNesting.nest(nesting, rows).map(({ row, isLast }) => ({
                  row,
                  depth: depth + isLast.length,
                  indent,
                  guide: Frame.guide(isLast),
              }));
    }

    /** Write the guides before a nested row: a line or a gap per level, then its branch. */
    static guide(isLast: readonly boolean[]): string {
        // draw nothing before a root
        if (isLast.length === 0) {
            return "";
        }

        // continue each ancestor's line past a sibling below it, then branch to the row
        const lines = isLast
            .slice(0, -1)
            .map((last) => (last ? "   " : "│  "))
            .join("");

        return `${lines}${isLast.at(-1) === true ? "└─ " : "├─ "}`;
    }

    /** Count rows and hidden columns below a drawing, dim. */
    counted(rows: readonly JsonObject[], type: ObjectType, hidden = 0): string {
        // count rows and hidden columns
        const count = `${rows.length} ${rows.length === 1 ? type.name : type.plural}`;
        const more = `${hidden} more ${hidden === 1 ? "column" : "columns"}`;

        return `${INDENT}${this.terminal.style("dim", hidden === 0 ? count : `${count}${GAP}${more}`)}`;
    }

    /** Draw placed rows as object lines: mark, number, guide, title, time and key fields. */
    lines(
        placed: readonly Placed[],
        type: ObjectType,
        exclude: readonly (string | undefined)[],
        key: string,
        width = this.terminal.columns ?? DEFAULT_COLUMNS,
    ): PageLine[] {
        // show the status as a word where no colour shows it
        const state = this.terminal.isBold ? Frame.state(type) : undefined;
        const fields = this.columns(type, { kind: "table" }).filter(
            (field) =>
                field !== "id" &&
                field !== Frame.title(type) &&
                (type.card.includes(field) || field === type.presentation.time) &&
                !exclude.includes(field) &&
                field !== state &&
                field !== type.numbering?.key,
        );
        const times = fields.filter((field) => field === type.presentation.time);
        const others = fields.filter((field) => !times.includes(field));

        // write the cells of each row
        const rows = placed.map(({ row }) => row);
        const isNumbered = type.numbering !== undefined;
        const drawn = this.rows(type, rows, ["id", Frame.title(type), ...times, ...others]).map(
            ([id, title, ...values], index) => {
                const line = nth(placed, index);

                return {
                    ...line,
                    title: present(title, "a line's title"),
                    mark: this.mark(type, line.row),
                    number: isNumbered ? present(id, "a line's number") : Cell.plain(""),
                    after: [
                        ...values.slice(0, times.length),
                        Cell.plain(this.standing(type, line.row)?.title ?? ""),
                        ...this.attached.map((each) => this.attachedCell(each, line.row)),
                        ...values.slice(times.length),
                    ],
                };
            },
        );

        // fit the columns into the width
        const indented = Math.max(...drawn.map(({ indent }) => indent.length));
        const available = width - INDENT.length - indented;
        const filledLines = drawn.some(isFilled) ? drawn.filter(isFilled) : drawn;
        const natural = Math.max(
            ...filledLines.map(({ guide, title }) => Cell.width(guide) + Cell.width(title.text)),
        );
        const [numberWidth = 0, titleWidth = 0, ...after] = Grid.fit(
            [
                widest(drawn.map(({ number }) => number)),
                natural,
                ...(drawn[0]?.after ?? []).map((_, index) =>
                    widest(drawn.map((line) => line.after[index])),
                ),
            ],
            available,
            { title: 1, isNamed: false },
        );
        const number = numberWidth === 0 ? 0 : numberWidth + GAP.length;

        return drawn.map((line) => {
            // let the title run over the empty columns right after it
            const filled = line.after.findIndex(
                (cell, index) => cell.text !== "" && nth(after, index) > 0,
            );
            const start = filled === -1 ? line.after.length : filled;
            const free = after
                .slice(0, start)
                .filter((each) => each > 0)
                .reduce((sum, each) => sum + each + GAP.length, 0);

            // fit the title beside its guide
            const guide = this.terminal.style("dim", line.guide);
            const room = filled === -1 ? available - number : titleWidth + free;
            const titled = room - Cell.width(line.guide);
            const title = Cell.fit(line.title, Math.max(1, titled));
            const cells = [
                ...fitted([line.number], [numberWidth]),
                `${guide}${title}`,
                ...fitted(line.after.slice(start), after.slice(start)),
            ];

            return {
                key: Frame.key(line.row[key]),
                depth: line.depth,
                row: line.row,
                text: `${MARGIN}${line.indent}${line.mark}${MARGIN}${cells.join(GAP)}`.trimEnd(),
            };
        });
    }

    /** Fit a title into a width on up to two lines, broken between words. */
    #wrapped(title: Cell, width: number): string[] {
        // break it between words, the second line taking all that is left
        const [first = "", ...rest] = Bun.wrapAnsi(title.text, width).split("\n");
        const second = rest.join(" ");

        return [first, ...(second === "" ? [] : [second])].map((text) =>
            Cell.fit({ ...title, text }, width),
        );
    }

    /** Draw a card to a width: its mark and short identifier, its title, then its values. */
    card(row: JsonObject, type: ObjectType, width: number, exclude: readonly string[]): string[] {
        // write the title, and the key fields with values beside the excluded ones as one dim line
        const state = this.terminal.isBold ? Frame.state(type) : undefined;
        const keys = type.card.filter(
            (field) => !exclude.includes(field) && row[field] !== null && row[field] !== undefined,
        );
        const shown = keys.filter((field) => field !== state && field !== type.numbering?.key);
        const [title = Cell.plain(""), id = Cell.plain(""), ...fields] = this.cells(type, row, [
            Frame.title(type),
            "id",
            ...shown,
        ]);
        const values = fields.filter((each) => each.text !== "");

        // join the values, dim
        const detail = {
            ...Cell.plain(values.map((each) => each.text).join(DETAIL_GAP)),
            paint: (text: string) => this.terminal.style("dim", text),
        };

        // write the mark and number of a numbered type
        const mark = this.mark(type, row);
        const head = type.numbering !== undefined ? [`${mark} ${Cell.fit(id, width - 2)}`] : [];

        // write what is attached to it, then its values
        const attached = this.attached
            .map((each) => this.attachedCell(each, row))
            .filter((cell) => cell.text !== "");

        return [
            ...head,
            ...this.#wrapped(title, width),
            ...[...attached, detail]
                .filter((cell) => cell.text !== "")
                .map((cell) => Cell.fit(cell, width)),
        ];
    }
}

/** The objects that rows and texts refer to, with their terminal labels. */
export class References {
    /** The terminal for the labels. */
    readonly terminal: Pick<Surface, "localization">;
    /** The objects by column, then identifier. */
    readonly objects: ReferencedObjects;

    /** Create references for a terminal. */
    constructor(terminal: Pick<Surface, "localization">, objects: ReferencedObjects) {
        this.terminal = terminal;
        this.objects = objects;
    }

    /** Read an object a column refers to by its identifier. */
    get(column: string, id: string): Referenced | undefined {
        return this.objects.get(column)?.get(id);
    }

    /** Read the objects a column refers to. */
    column(column: string): ReadonlyMap<string, Referenced> | undefined {
        return this.objects.get(column);
    }

    /** Read a referenced object's key, else its title. */
    label(referenced: Referenced): string {
        const { type, row, address } = referenced;

        return address ?? ObjectAppearance.label(type, row, this.terminal.localization);
    }

    /** Label a mention in a column. */
    mention(column: string, subject: Subject): string {
        const referenced = this.get(column, subject.id);

        // write an addressed object's address without its sigil
        if (referenced?.address !== undefined) {
            const parts = Address.parts(Address.parse(referenced.address));

            return parts.account === undefined
                ? referenced.address
                : Address.of({
                      ...parts,
                      account: undefined,
                      path: [parts.account, ...parts.path],
                  });
        }
        // write any other object's label or id
        else {
            return referenced === undefined ? subject.id : this.label(referenced);
        }
    }

    /** Read the referenced objects by column and id. */
    static async read(
        context: CommandContext,
        references: readonly Reference[],
    ): Promise<ReferencedObjects> {
        // read each referenced type's objects once per column
        const discovery = await context.discovery();
        const read = new Map<string, Map<string, Referenced>>();
        for (const reference of references) {
            // address people, accounts, spaces and installations
            const byId = read.get(reference.column) ?? new Map<string, Referenced>();
            read.set(reference.column, byId);
            const addressed = ADDRESSED.find(
                (type) =>
                    type.typeReference.packageId === reference.packageId &&
                    type.name === reference.type,
            );
            const listed = discovery.entries.find(
                (each) =>
                    each.entry.packageId === reference.packageId &&
                    each.entry.type === reference.type,
            );
            if (addressed !== undefined) {
                for (const [id, scope] of reference.ids) {
                    const object = { ...addressed.typeReference, scope, id };
                    const address = await context.address(Location.of(object));
                    byId.set(id, { type: addressed, row: { id }, address });
                }
            }
            // read other objects through their type's noun
            else if (listed !== undefined) {
                const found = await listed.open(context);
                const remote = await found.client(context);
                const ids = [...reference.ids.keys()];
                const where = reference.isKey ? {} : { id: { in: ids } };
                const objects = await remote.list(found.type, { where });
                for (const object of objects) {
                    byId.set(schema.string().parse(object["id"]), {
                        type: found.type,
                        row: object,
                        address: undefined,
                    });
                }
            }
        }

        return read;
    }

    /** List the objects that rows refer to. */
    static rows(
        type: ObjectType,
        rows: readonly JsonObject[],
        relations: RelationGraph,
    ): Reference[] {
        // read reference fields and rich text mentions and embeds
        const referred = Object.entries(type.fields).flatMap(([column, field]) => {
            const valueType = relations.valueType(type, column);

            return rows.flatMap((row) => {
                const value = row[column];
                if (value === null || value === undefined) {
                    return [];
                } else if (field.isObjectReference || valueType.kind === "person") {
                    return [{ column, reference: Subject.object(Subject.parse(value)) }];
                } else if (valueType.kind === "text" && valueType.form === "spans") {
                    return References.#spanned(schema.array(TextSpan).parse(value)).map(
                        (reference) => ({
                            column,
                            reference,
                        }),
                    );
                }

                return [];
            });
        });

        return References.#group(referred, type.numbering?.key);
    }

    /** List the objects that spans mention or embed. */
    static spans(column: string, spans: readonly TextSpan[]): Reference[] {
        return References.#group(
            References.#spanned(spans).map((reference) => ({ column, reference })),
            undefined,
        );
    }

    /** List the objects some subjects are, under a name. */
    static subjects(name: string, subjects: readonly Subject[]): Reference[] {
        return References.#group(
            subjects.map((subject) => ({ column: name, reference: Subject.object(subject) })),
            undefined,
        );
    }

    /** Read the objects spans mention or embed. */
    static #spanned(spans: readonly TextSpan[]): ObjectReference[] {
        return spans.flatMap((span) => {
            const mentioned = "node" in span ? Mention.of(span.node) : undefined;
            const embedded = "node" in span ? Embed.of(span.node) : undefined;

            return [
                ...(mentioned === undefined ? [] : [Subject.object(mentioned)]),
                ...(embedded === undefined ? [] : [embedded]),
            ];
        });
    }

    /** Group referenced ids by column and type. */
    static #group(
        referred: readonly { readonly column: string; readonly reference: ObjectReference }[],
        key: string | undefined,
    ): Reference[] {
        const found = new Map<string, Reference>();
        for (const { column, reference } of referred) {
            const { packageId, type: name, scope, id } = reference;
            const grouping = JSON.stringify([column, packageId, name]);
            const isKey = column === key;
            const grouped = found.get(grouping) ?? {
                column,
                packageId,
                type: name,
                ids: new Map(),
                isKey,
            };
            grouped.ids.set(id, scope);
            found.set(grouping, grouped);
        }

        return [...found.values()];
    }
}

/** Read an object's place among its siblings, none for one unread. */
function placeOf(row: JsonObject | undefined): string {
    const place = row?.["position"];

    return typeof place === "string" ? place : "";
}

/** Fit cells to the widths of their columns, leaving out the empty ones. */
function fitted(cells: readonly Cell[], widths: readonly number[]): string[] {
    return cells.flatMap((cell, index) => {
        const width = nth(widths, index);

        return width === 0 ? [] : [Cell.fit(cell, width)];
    });
}

/** Measure the widest of some cells. */
function widest(cells: readonly (Cell | undefined)[]): number {
    return Math.max(...cells.map((cell) => Cell.width(cell?.text ?? "")));
}

/** Report whether a line has text after its title. */
function isFilled({ after }: { readonly after: readonly Cell[] }): boolean {
    return after.some(({ text }) => text !== "");
}
