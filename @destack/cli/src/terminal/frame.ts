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
    type Attached,
    ObjectFormat,
    TextSpan,
    RelationGraph,
} from "@destack/object";
import { account, space, user } from "@destack/account/object";
import { Condition } from "@destack/db";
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
import type { Terminal } from "./index.ts";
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

/** The margin a drawing starts at, beside the gutter's words. */
const MARGIN = "  ";

/** The space between two columns. */
const GAP = "  ";

/** The width a drawing takes when the terminal reports none: 80 columns, the VT100's. */
const DEFAULT_COLUMNS = 80;

/** The mark an object's color draws before its title. */
const ACCENT_DOT = "●";

/** The dot between the values of a card. */
const DETAIL_GAP = " · ";

/** The narrowest board column, below which a board draws its columns as groups. */
const BOARD_COLUMN = 24;

/** The widest board column, about the characters of a title on two lines. */
const BOARD_COLUMN_WIDEST = 44;

/** The widest a text wraps at: 100 columns, past which lines read poorly. */
const READING_COLUMNS = 100;

/** The narrowest an object line's label shrinks to before its fields. */
const MINIMUM_LABEL = 12;

/** The narrowest terminal a calendar draws its month beside its agenda on. */
const SIDE_BY_SIDE = 60;

/** The indent of an object under its group's heading. */
const GROUPED = "  ";

/** The terminal a frame draws on: its styles, place, messages and width. */
export type Surface = Pick<
    Terminal,
    | "style"
    | "tone"
    | "swatch"
    | "heading"
    | "event"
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
                ? await (await Frame.#format(context, noun)).attached(noun.type, rows)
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
    ): Promise<string> {
        // write the words a program reads, one field a line
        const { terminal } = context;
        const { type } = noun;
        if (!terminal.isTerminal) {
            return await Frame.#written(context, noun, row);
        }

        // draw it with the objects it refers to
        const frame = await Frame.of(context, noun, [row], acting);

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
    ): Promise<string> {
        // write the object's properties and texts
        const { type } = noun;
        const texts = ObjectFormat.texts(type);
        const format = await Frame.#format(context, noun);
        const [written = {}] = await format.format(type, [row], [...type.properties, ...texts]);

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

        // read a person's id, else the reference's
        if (!isReferring || value === null || value === undefined) {
            return undefined;
        }

        return isPerson ? Subject.parse(value).id : ObjectReference.parse(value).id;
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
        return TITLE_LINE.plain(ObjectAppearance.title(type, row, this.terminal.localization));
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

    /** Write a row's columns as cells, the title marked by its color, references titled. */
    cells(type: ObjectType, row: JsonObject, columns: readonly string[]): Cell[] {
        // read the row's color where the frame draws
        const { terminal } = this;
        const { color } = ObjectAppearance.of(type, row, this.context, terminal.localization);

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
                        );
            const cell =
                tone === undefined
                    ? drawn
                    : { ...drawn, paint: (text: string) => terminal.tone(tone, text) };

            // mark the title with the object's color for a person, unless a state marks the object
            return terminal.isTerminal &&
                column === type.presentation.title &&
                color !== undefined &&
                Frame.state(type) === undefined
                ? {
                      ...cell,
                      text: `${ACCENT_DOT} ${cell.text}`,
                      paint: (text: string) =>
                          `${terminal.swatch(color, text.slice(0, 1))}${cell.paint(text.slice(1))}`,
                  }
                : cell;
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

    /** Draw rows as a table: a header, one row a line and their count, else tab-separated rows. */
    table(rows: readonly JsonObject[], columns: readonly string[], type: ObjectType): string {
        // draw each row's cells under the columns' headings, the count below for a person
        const { terminal } = this;
        const grid = Grid.draw(
            columns.map((column) => this.heading(type, column)),
            rows.map((row) => this.cells(type, row, columns)),
            terminal,
        );

        return terminal.isTerminal ? `${grid}\n\n${this.counted(rows, type)}` : grid;
    }

    /** Draw what a method did to an object, by the object's title and the identifier people use. */
    event(
        word: string,
        noun: string,
        type: ObjectType,
        row: JsonObject,
        addressed: string | undefined,
    ): string {
        return this.#line(word, this.#subject(noun, type, row), type, row, addressed);
    }

    /** Draw what a method did to an object, as its declared message says. */
    success(
        method: string,
        type: ObjectType,
        row: JsonObject,
        addressed: string | undefined,
    ): string {
        // title the object, or count it without a title
        const { localization } = this.terminal;
        const label = ObjectAppearance.label(type, row, localization);
        const objects = label === "" ? type.amount(1) : type.titled(label);
        const message = localization.render(type.message(method, "success", objects));

        return this.#line("Done", message, type, row, addressed);
    }

    /** Draw that a transition moved an object to a state, after the object's title. */
    transition(
        to: string,
        noun: string,
        type: ObjectType,
        row: JsonObject,
        addressed: string | undefined,
    ): string {
        return this.#line(
            "Moved",
            `${this.#subject(noun, type, row)} to ${to}`,
            type,
            row,
            addressed,
        );
    }

    /** Write an object's noun, with its label where its row has fields. */
    #subject(noun: string, type: ObjectType, row: JsonObject): string {
        const isEmpty = Object.keys(row).length === 0;
        const label = isEmpty ? "" : ObjectAppearance.label(type, row, this.terminal.localization);

        return label === "" ? noun : `${noun} '${label}'`;
    }

    /** Draw a done event about an object, its identifier people use after it. */
    #line(
        word: string,
        subject: string,
        type: ObjectType,
        row: JsonObject,
        addressed: string | undefined,
    ): string {
        // read the identifier people use, else the one the call addressed
        const id = row["id"] === undefined ? addressed : ObjectAppearance.identifier(type, row);

        return this.terminal.event(word, "done", subject, id);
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

    /** Mark a row by its state, blank for a type without one. */
    #mark(type: ObjectType, row: JsonObject): Cell {
        // read its state
        const state = Frame.state(type);
        const value = state === undefined ? undefined : type.value(row, state);
        if (state === undefined || value === undefined) {
            return Cell.plain("");
        }

        // mark it by its stage
        const valueType = this.relations.valueType(type, state);
        const mark =
            valueType.kind === "choice" ? Cell.mark(valueType, value, this.terminal) : undefined;

        return mark ?? Cell.plain("");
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
            tone: terminal.tone,
            swatch: terminal.swatch,
            heading: (title, id) => terminal.heading(title, id),
            event: (...event) => terminal.event(...event),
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
        const isHeaded = title !== undefined && typeof row[title] === "string";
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
                  `${MARGIN}${terminal.heading(headed, word === headed ? ObjectAppearance.identifier(type, row) : word)}`,
                  "",
              ]
            : [];

        return [
            ...head,
            ...lines.map(
                ({ heading, cell }) =>
                    `${MARGIN}${terminal.style("dim", heading.padEnd(width))}  ${cell.paint(cell.text)}`,
            ),
            ...texts.flatMap(({ field, markdown }, index) => [
                ...(index === 0 && lines.length === 0 ? [] : [""]),
                `${MARGIN}${terminal.style("dim", this.heading(type, field))}`,
                ...terminal
                    .markdown(markdown, columns - MARGIN.length)
                    .split("\n")
                    .map((line) => (line === "" ? "" : `${MARGIN}${line}`)),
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
        // write records for a program, and tell a person which layout is empty and which others there are
        const { terminal } = this;
        const { display } = layout;
        if (!terminal.isTerminal) {
            return this.records(rows, layout, type, window);
        } else if (rows.length === 0) {
            const others = type.layouts.filter((each) => each.name !== layout.name);
            const names = others.map((each) => `'${each.name}'`).join(", ");
            const also = others.length === 0 ? "" : `, --layout also takes ${names}`;
            const text = `no ${type.plural} in layout '${layout.name}'${also}`;

            // tell how to create one where the type has a create method
            const isCreatable = Object.values(type.methods).some(
                (method) => method.kind === "create" && Method.isRouted(method),
            );
            const create = `create one with 'destack ${type.plural} new'`;
            const lines = isCreatable ? [text, create] : [text];

            return lines.map((line) => `${MARGIN}${terminal.style("dim", line)}`).join("\n");
        }

        // draw a board's columns, a calendar's month and a gallery's cards beside each other when they fit
        const columns = terminal.columns ?? DEFAULT_COLUMNS;
        const groups = display.kind === "board" ? this.groups(rows, layout, type) : [];
        const filled = groups.filter((group) => group.rows.length > 0).length;
        const share = Math.floor((columns - MARGIN.length) / Math.max(1, filled)) - GAP.length;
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
                  : display.kind === "board" || display.kind === "list"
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
                return TablePage.of(this, rows, display, type);
            // draw a list, and a board's page, as group headings over lines
            case "list":
            case "board":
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
            const placed = Frame.placed(group.rows, nesting, depth + 1, GROUPED.repeat(depth + 1));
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
                text: `${MARGIN}${GROUPED.repeat(depth)}${this.terminal.style("bold", group.heading)}`,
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
                              text: `${MARGIN}${this.terminal.style("dim", `none in ${empty.map((group) => group.title).join(", ")}`)}`,
                          },
                      ]),
            ],
            this.counted(rows, type),
        );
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

    /** Count rows below a drawing, dim. */
    counted(rows: readonly JsonObject[], type: ObjectType): string {
        return `${MARGIN}${this.terminal.style("dim", `${rows.length} ${rows.length === 1 ? type.name : type.plural}`)}`;
    }

    /** Draw placed rows as object lines: mark, short identifier, guide, title and key fields. */
    lines(
        placed: readonly Placed[],
        type: ObjectType,
        exclude: readonly (string | undefined)[],
        key: string,
        width = this.terminal.columns ?? DEFAULT_COLUMNS,
    ): PageLine[] {
        // put a key or number before the title, and an identifier after the fields
        const isShort = placed.every(({ row }) => ObjectAppearance.word(type, row) !== row["id"]);
        const state = Frame.state(type);
        const fields = type.card.filter(
            (field) => !exclude.includes(field) && field !== state && field !== type.numbering?.key,
        );

        // write each row's mark, title, key fields, attached objects and identifier as cells
        const drawn = placed.map(({ row, depth, indent, guide }) => {
            const [title, id, ...values] = this.cells(type, row, [
                Frame.title(type),
                "id",
                ...fields,
            ]);
            const attached = this.attached.map((each) => this.attachedCell(each, row));

            return {
                row,
                depth,
                indent,
                guide,
                title: present(title, "a line's title"),
                before: [this.#mark(type, row), ...(isShort ? [present(id, "a line's id")] : [])],
                after: [...attached, ...values, ...(isShort ? [] : [present(id, "a line's id")])],
            };
        });

        // size each column to its widest cell, leaving out those no row has a value of
        const widthsOf = (side: "before" | "after") =>
            (drawn[0]?.[side] ?? []).map((_, index) =>
                Math.max(...drawn.map((line) => Cell.width(line[side][index]?.text ?? ""))),
            );
        const before = widthsOf("before");
        const after = widthsOf("after");
        const taken = [...before, ...after]
            .filter((each) => each > 0)
            .reduce((sum, each) => sum + each + GAP.length, 0);

        // fit the titles into what the other columns leave of the width
        const indented = Math.max(...drawn.map(({ indent }) => indent.length));
        const room = width - MARGIN.length - indented - taken;
        const natural = Math.max(
            ...drawn.map(({ guide, title }) => Cell.width(guide) + Cell.width(title.text)),
        );
        const titleWidth = Math.max(MINIMUM_LABEL, Math.min(room, natural));

        return drawn.map((line) => {
            // let the title run over the empty columns right after it
            const filled = line.after.findIndex((cell) => cell.text !== "");
            const start = filled === -1 ? line.after.length : filled;
            const free = after
                .slice(0, start)
                .filter((each) => each > 0)
                .reduce((sum, each) => sum + each + GAP.length, 0);

            // fit the title beside its guide
            const guide = this.terminal.style("dim", line.guide);
            const titled = titleWidth + free - Cell.width(line.guide);
            const title = Cell.fit(line.title, Math.max(1, titled));
            const [mark, ...ids] = fitted(line.before, before);
            const marked = before[0] === 0 ? [] : [present(mark, "a line's mark")];
            const [head, ...rest] = [
                ...(marked.length === 0 && mark !== undefined ? [mark] : []),
                ...ids,
                `${guide}${title}`,
                ...fitted(line.after.slice(start), after.slice(start)),
            ];
            const first = [...marked, head].join(" ");

            return {
                key: Frame.key(line.row[key]),
                depth: line.depth,
                row: line.row,
                text: `${MARGIN}${line.indent}${[first, ...rest].join(GAP)}`.trimEnd(),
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
        const state = Frame.state(type);
        const keys = type.card.filter(
            (field) => !exclude.includes(field) && row[field] !== null && row[field] !== undefined,
        );
        const shown = keys.filter((field) => field !== state && field !== type.numbering?.key);
        const [title = Cell.plain(""), id = Cell.plain(""), ...fields] = this.cells(type, row, [
            Frame.title(type),
            "id",
            ...shown,
        ]);
        const values = fields
            .map((cell, index) => ({
                ...cell,
                tone: ObjectAppearance.tone(type, nth(shown, index), row, this.context),
            }))
            .filter((each) => each.text !== "");

        // join the values, each in its tone and dim without one
        const detail = {
            ...Cell.plain(values.map((each) => each.text).join(DETAIL_GAP)),
            paint: (text: string) =>
                text
                    .split(DETAIL_GAP)
                    .map((part, index) => {
                        const tone = values[index]?.tone;

                        return tone === undefined
                            ? this.terminal.style("dim", part)
                            : this.terminal.tone(tone, part);
                    })
                    .join(this.terminal.style("dim", DETAIL_GAP)),
        };

        // head it by its mark and the key or number people use, none for an identifier
        const mark = this.#mark(type, row);
        const isShort = ObjectAppearance.word(type, row) !== row["id"];
        const head = isShort
            ? [
                  mark.text === ""
                      ? Cell.fit(id, width)
                      : `${mark.paint(mark.text)} ${Cell.fit(id, width - Cell.width(mark.text) - 1)}`,
              ]
            : [];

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
                } else if (field.isObjectReference) {
                    return [{ column, reference: ObjectReference.parse(value) }];
                } else if (valueType.kind === "person") {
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
