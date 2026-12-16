import {
    type ActionContext,
    Casing,
    Choice,
    Location,
    ObjectAppearance,
    type ObjectGroup,
    type ObjectType,
    ObjectView,
    ObjectTableLayout,
    TextSpan,
} from "@destack/object";
import { TABLE } from "@destack/db";
import { type Backlinks, BacklinkVia } from "@destack/object/client";
import { account, space, user } from "@destack/account/object";
import { t } from "@destack/locale";
import { installation } from "@destack/installation/object";
import { type JsonObject, type JsonValue, present, schema, type TimeScale } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { Mention } from "@destack/object/markdown";
import type { CommandContext } from "../command/context.ts";
import type { Terminal } from "./index.ts";
import type { DiscoveryType } from "../catalog/type.ts";
import { Cell } from "./cell.ts";
import { Grid } from "./grid.ts";
import { Page, type PageLine } from "./page.ts";
import { BoardPage } from "./layout/board.ts";
import { ListPage } from "./layout/list.ts";
import { CalendarPage } from "./layout/calendar.ts";
import { FeedPage } from "./layout/feed.ts";
import { GalleryPage } from "./layout/gallery.ts";
import { TablePage } from "./layout/table.ts";
import { TimelinePage } from "./layout/timeline.ts";
import { TreePage } from "./layout/tree.ts";

/** A group of rows under its heading: the choice of its value, and the rows. */
export interface HeadedGroup {
    /** The choice heading the group. */
    readonly choice: Choice;
    /** The rows in the group. */
    readonly rows: readonly JsonObject[];
    /** The groups inside it by the view's next field, none past the last. */
    readonly groups: readonly HeadedGroup[];
}

/** A group drawn as a heading over its lines, and over the groups inside it. */
export interface DrawnGroup {
    /** The key, unique among all groups of the drawing. */
    readonly key: string;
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

/** The narrowest board column, below which a board draws its columns as groups. */
const BOARD_COLUMN = 24;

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
    | "isTerminal"
    | "timeZone"
    | "locale"
    | "localization"
    | "columns"
>;

/** The objects some rows reference, by reference field, then identifier. */
export type References = ReadonlyMap<string, ReadonlyMap<string, Referenced>>;

/** The types whose objects print as their address: people, accounts, spaces and installations. */
const ADDRESSED: readonly ObjectType[] = [user, account, space, installation];

/** The objects of one type that rows refer to in a column. */
interface Reference {
    /** The column holding the ids. */
    readonly column: string;
    /** The package declaring the type. */
    readonly packageId: string;
    /** The type. */
    readonly type: string;
    /** The ids, each with the scope of its object. */
    readonly ids: Map<string, string>;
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
    /** The guide or indent before the line. */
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

    /** Create a frame of a terminal, where it draws, and the referenced objects. */
    constructor(terminal: Surface, context: ActionContext, references: References) {
        // draw on the terminal where it draws
        this.terminal = terminal;
        this.context = context;
        this.references = references;
    }

    /** Open a frame for some rows, with the objects they reference for a person. */
    static async of(
        context: CommandContext,
        noun: DiscoveryType,
        rows: readonly JsonObject[],
        acting: ActionContext,
    ): Promise<Frame> {
        // read no references for a program, which reads identifiers
        const { terminal } = context;
        const references = new Map<string, Map<string, Referenced>>();
        if (!terminal.isTerminal) {
            return new Frame(terminal, acting, references);
        }

        // read each referenced type's objects through its noun, once for every column referring to it
        const discovery = await context.discovery();
        for (const reference of Frame.#references(noun.type, rows)) {
            // address the people, accounts, spaces and installations a column refers to
            const byId = references.get(reference.column) ?? new Map<string, Referenced>();
            references.set(reference.column, byId);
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
            // read the objects a column refers to through their type's noun, keeping each by id,
            //  all of them for the key of identifiers, which an ancestor may give
            else if (listed !== undefined) {
                const found = await listed.open(context);
                const remote = await found.client(context);
                const ids = [...reference.ids.keys()];
                const isKey = reference.column === noun.type.numbering?.key;
                const where = isKey ? {} : { id: { in: ids } };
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

        return new Frame(terminal, acting, references);
    }

    /** Label a mention in a field by its object's label, else by its id. */
    #mention(field: string, subject: Subject): string {
        const referenced = this.references.get(field)?.get(subject.id);

        return referenced === undefined ? subject.id : this.label(referenced);
    }

    /** Read the identifier a reference or person field's value refers to, none for no value. */
    static #identifier(
        type: ObjectType,
        field: string,
        value: JsonValue | undefined,
    ): string | undefined {
        const declared = type.fields[field];
        const isReferring =
            declared !== undefined &&
            (declared.reference !== "none" || declared.valueType.kind === "person");

        return !isReferring || value === null || value === undefined
            ? undefined
            : ObjectReference.parse(value).id;
    }

    /** List the objects rows refer to by field and type, each reference read from its value. */
    static #references(type: ObjectType, rows: readonly JsonObject[]): Reference[] {
        // read each row's reference fields, and the mentions in its rich text
        const referred = Object.entries(type.fields).flatMap(([column, field]) => {
            const { valueType } = field;

            return rows.flatMap((row) => {
                const value = row[column];
                if (value === null || value === undefined) {
                    return [];
                } else if (field.isObjectReference) {
                    return [{ column, reference: ObjectReference.parse(value) }];
                } else if (valueType?.kind === "person") {
                    return [{ column, reference: Subject.object(Subject.parse(value)) }];
                } else if (valueType?.kind === "text" && valueType.form === "spans") {
                    return schema
                        .array(TextSpan)
                        .parse(value)
                        .flatMap((span) => ("node" in span ? [Mention.of(span.node)] : []))
                        .flatMap((subject) =>
                            subject === undefined
                                ? []
                                : [{ column, reference: Subject.object(subject) }],
                        );
                }

                return [];
            });
        });

        // group the ids by field and type, each with its object's scope
        const found = new Map<string, Reference>();
        for (const { column, reference } of referred) {
            const { packageId, type: name, scope, id } = reference;
            const key = JSON.stringify([column, packageId, name]);
            const grouped = found.get(key) ?? { column, packageId, type: name, ids: new Map() };
            grouped.ids.set(id, scope);
            found.set(key, grouped);
        }

        return [...found.values()];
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
        return ObjectAppearance.title(type, row, this.terminal.localization);
    }

    /** Read the label of an object a row refers to: its key, else its title. */
    label(referenced: Referenced): string {
        const { type, row, address } = referenced;

        return address ?? ObjectAppearance.label(type, row, this.terminal.localization);
    }

    /** Write a key the cursor and folds follow: text as it is, any other value as JSON. */
    static key(value: unknown): string {
        return typeof value === "string" ? value : JSON.stringify(value);
    }

    /** Read the columns a table shows: its layout's, else the title, key fields and id. */
    static columns(type: ObjectType, layout: ObjectTableLayout): readonly string[] {
        // take the layout's columns as named, else the title, the key fields a card shows and the identifier
        const title = type.presentation.title;
        const shown = type.card;

        return (
            layout.fields ??
            [...(title === undefined ? [] : [title]), ...shown, "id"].filter((column) =>
                Object.hasOwn(type.table[TABLE].columns, column),
            )
        );
    }

    /** Write a row's columns as cells, the title marked by its color, references titled. */
    cells(type: ObjectType, row: JsonObject, columns: readonly string[]): Cell[] {
        // read the row's color where the frame draws
        const { terminal } = this;
        const { color } = ObjectAppearance.of(type, row, this.context, terminal.localization);

        return columns.map((column) => {
            // write the identifier people use, dim, and a program's id whole
            if (column === "id") {
                const id = terminal.isTerminal
                    ? ObjectAppearance.identifier(type, row)
                    : Frame.key(row["id"]);

                return { ...Cell.plain(id), paint: (text: string) => terminal.style("dim", text) };
            }

            // write a reference as its object's label, any other value by its meaning
            const value = type.value(row, column);
            const id = Frame.#identifier(type, column, value);
            const referenced = id === undefined ? undefined : this.references.get(column)?.get(id);
            const cell =
                referenced === undefined
                    ? Cell.of(type.valueType(column), value, terminal, this.context.moment.now)
                    : Cell.plain(this.label(referenced));

            // mark the title with the object's color
            return column === type.presentation.title && color !== undefined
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
        const label = column === "id" ? t.context("label")`ID` : type.label(column);

        // write a column without a label as a sentence of its words, such as Due at for dueAt
        const words = Casing.kebab(name).replaceAll("-", " ");

        return label === undefined
            ? `${words.charAt(0).toUpperCase()}${words.slice(1)}`
            : this.terminal.localization.render(label);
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
        // read the identifier people use, else the one the call addressed
        const id = row["id"] === undefined ? addressed : ObjectAppearance.identifier(type, row);
        const title = type.presentation.title;
        const named = title === undefined ? undefined : row[title];
        const subject = typeof named === "string" ? `${noun} '${named}'` : noun;

        return this.terminal.event(word, "done", subject, id);
    }

    /** Draw one object as its fields, one a line, under its title for a person. */
    record(row: JsonObject, type: ObjectType): string {
        // head a person's record with the object's title and identifier
        const { terminal } = this;
        const title = type.presentation.title;
        const headed = terminal.isTerminal && title !== undefined && typeof row[title] === "string";
        const shown = new Set(type.shown);

        // show a person the shown fields under the heading, and a program every column
        const listed = terminal.isTerminal
            ? Object.keys(row).filter((field) => shown.has(field) && (!headed || field !== title))
            : Object.keys(row);

        // show a person each rich text whole below the fields, as Markdown
        const texts = terminal.isTerminal
            ? Object.keys(row).flatMap((field) => {
                  // draw the type's unhidden rich text, and leave an empty or absent one out
                  const valueType = type.fields[field]?.valueType;
                  const value = row[field];
                  const markdown =
                      type.fields[field]?.isHidden === false &&
                      valueType?.kind === "text" &&
                      valueType.form === "spans" &&
                      value !== null &&
                      value !== undefined
                          ? Cell.markdown(valueType, value, (subject) =>
                                this.#mention(field, subject),
                            )
                          : "";

                  return markdown === "" ? [] : [{ field, markdown }];
              })
            : [];
        const fields = listed.filter((field) => !texts.some((text) => text.field === field));
        const width = Math.max(...fields.map((field) => Cell.width(this.heading(type, field))));
        const head = headed
            ? [
                  `${MARGIN}${terminal.heading(schema.string().parse(row[title]), ObjectAppearance.identifier(type, row))}`,
                  "",
              ]
            : [];
        const cells = this.cells(type, row, fields);

        return [
            ...head,
            ...fields.map((field, index) => {
                // write the cell beside its field's heading for a person, tab-separated for a program
                const cell = cells[index] ?? Cell.plain("");

                return terminal.isTerminal
                    ? `${MARGIN}${terminal.style("dim", this.heading(type, field).padEnd(width))}  ${cell.paint(cell.text)}`
                    : `${field}\t${cell.text}`;
            }),
            ...texts.flatMap(({ field, markdown }, index) => [
                ...(index === 0 && fields.length === 0 ? [] : [""]),
                `${MARGIN}${terminal.style("dim", this.heading(type, field))}`,
                ...markdown.split("\n").map((line) => (line === "" ? "" : `${MARGIN}${line}`)),
            ]),
        ].join("\n");
    }

    /** Write what links to or mentions an object, each by how and its title. */
    backlinks(answer: Backlinks): string {
        // skip an object nothing links to
        const { terminal } = this;
        if (answer.total === 0) {
            return "";
        }

        // write each source's way of referring, padded, then its type and title
        const listed = answer.backlinks.map(({ source, via }) => ({
            source,
            way: terminal.localization.render(BacklinkVia.title(via)),
        }));
        const width = Math.max(...listed.map(({ way }) => Cell.width(way)));
        const lines = listed.map(({ source, way }) => {
            const title = ObjectAppearance.title(source.type, source.row, terminal.localization);

            return `${MARGIN}${terminal.style("dim", way.padEnd(width))}  ${source.type.name}  ${title}`;
        });

        // count the rest past the listed ones, and say when the count is a floor
        const isAll = answer.isComplete && answer.backlinks.length === answer.total;
        const count = `${answer.total}${answer.isComplete ? "" : "+"} in all`;

        return [
            `${MARGIN}${terminal.style("dim", "Backlinks")}`,
            ...lines,
            ...(isAll ? [] : [`${MARGIN}${terminal.style("dim", count)}`]),
        ].join("\n");
    }

    /** Group rows by each of a view's fields in turn, each group under its value's choice. */
    groups(rows: readonly JsonObject[], view: ObjectView, type: ObjectType): HeadedGroup[] {
        // list each field's choices, else the objects it references, in their own order
        const { localization } = this.terminal;
        const levels = (view.groupBy ?? []).map((by) => {
            const { field, name } = type.grouping(view, by);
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

        return type.groups(view, rows, listings).map(headed);
    }

    /** List the objects a column's references point to as choices, in their own order. */
    #referenced(type: ObjectType, column: string, rows: readonly JsonObject[]): Choice[] {
        // label each object found, and leave one unread as its identifier
        const referenced = this.references.get(column);
        const ids = new Set(
            rows.flatMap((row) => {
                const id = Frame.#identifier(type, column, row[column]);

                return id === undefined ? [] : [id];
            }),
        );
        const found = [...ids].map((id) => ({ id, object: referenced?.get(id) }));
        const ordered = found.toSorted((one, other) =>
            placeOf(one.object?.row).localeCompare(placeOf(other.object?.row), "en"),
        );

        return ordered.map(({ id, object }) => ({
            value: id,
            title: object === undefined ? id : this.label(object),
        }));
    }

    /** Draw rows by a view: records for a program, a drawing or the page for a person. */
    draw(
        rows: readonly JsonObject[],
        view: ObjectView,
        type: ObjectType,
        window?: TimeScale,
    ): string {
        // write records for a program, and tell a person which view is empty and which others there are
        const { terminal } = this;
        const { layout } = view;
        if (!terminal.isTerminal) {
            return this.records(rows, view, type, window);
        } else if (rows.length === 0) {
            const others = type.views.filter((each) => each.name !== view.name);
            const names = others.map((each) => `'${each.name}'`).join(", ");
            const also = others.length === 0 ? "" : `, --view also takes ${names}`;
            const text = `no ${type.plural} in view '${view.name}'${also}`;

            return `${MARGIN}${terminal.style("dim", text)}`;
        }

        // draw a board's columns, a calendar's month and a gallery's cards beside each other when they fit
        const columns = terminal.columns ?? DEFAULT_COLUMNS;
        const groups = layout.kind === "board" ? this.groups(rows, view, type) : [];
        const width =
            Math.floor((columns - MARGIN.length) / Math.max(1, groups.length)) - GAP.length;
        if (layout.kind === "board" && width >= BOARD_COLUMN) {
            return BoardPage.draw(this, groups, type, width, view.groupBy ?? []);
        } else if (layout.kind === "calendar" && columns >= SIDE_BY_SIDE) {
            return CalendarPage.draw(this, this.page(rows, view, type, window));
        } else if (layout.kind === "gallery") {
            return GalleryPage.draw(this, rows, type);
        }

        return this.page(rows, view, type, window).joined();
    }

    /** Write rows as tab-separated records for a program: each object's place and title. */
    records(
        rows: readonly JsonObject[],
        view: ObjectView,
        type: ObjectType,
        window?: TimeScale,
    ): string {
        // write a table by its columns, any other layout as its kind's records
        const { layout } = view;
        if (layout.kind === "table") {
            return this.table(rows, Frame.columns(type, layout), type);
        }
        const records =
            layout.kind === "feed"
                ? FeedPage.records(this, rows, view, type)
                : layout.kind === "tree"
                  ? TreePage.records(this, rows, layout, type)
                  : layout.kind === "timeline"
                    ? TimelinePage.records(this, rows, type)
                    : layout.kind === "board" || layout.kind === "list"
                      ? BoardPage.records(this, rows, view, type)
                      : layout.kind === "calendar"
                        ? CalendarPage.records(this, rows, layout, type, window)
                        : GalleryPage.records(this, rows, type);

        return records.map((record) => record.join("\t")).join("\n");
    }

    /** Draw a view as a page: a header, its lines of objects and groups, and a footer. */
    page(
        rows: readonly JsonObject[],
        view: ObjectView,
        type: ObjectType,
        window?: TimeScale,
    ): Page {
        // draw the layout's kind
        const { layout } = view;
        switch (layout.kind) {
            case "table":
                return TablePage.of(this, rows, layout, type);
            case "tree":
                return TreePage.of(this, rows, layout, type);
            // draw a list, and a board's page, as group headings over lines
            case "list":
            case "board":
                return ListPage.of(this, rows, view, type);
            case "calendar":
                return CalendarPage.of(this, rows, layout, type, window);
            case "timeline":
                return TimelinePage.of(this, rows, type);
            case "gallery":
                return GalleryPage.of(this, rows, type);
            case "feed":
                return FeedPage.of(this, rows, view, type);
        }
    }

    /** Draw groups of rows as a page: each group's heading over its objects' lines. */
    grouped(
        groups: readonly DrawnGroup[],
        type: ObjectType,
        exclude: readonly string[],
        header: readonly string[],
        rows: readonly JsonObject[],
    ): Page {
        // draw each innermost group's rows indented below its heading and those around it
        const innermost = (group: DrawnGroup, depth: number): Placed[] =>
            group.groups.length === 0
                ? group.rows.map((row) => ({
                      row,
                      depth: depth + 1,
                      guide: GROUPED.repeat(depth + 1),
                  }))
                : group.groups.flatMap((inner) => innermost(inner, depth + 1));
        const placed = groups.flatMap((group) => innermost(group, 0));
        const byRow = new Map(
            this.lines(placed, type, exclude, "id").map((line) => [line.row, line]),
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
                ? group.rows.map((row) => present(byRow.get(row), "the line of a grouped row"))
                : group.groups.flatMap((inner) => drawn(inner, depth + 1))),
        ];

        return new Page(
            header,
            groups.flatMap((group) => drawn(group, 0)),
            this.counted(rows, type),
        );
    }

    /** Count rows below a drawing, dim. */
    counted(rows: readonly JsonObject[], type: ObjectType): string {
        return `${MARGIN}${this.terminal.style("dim", `${rows.length} ${rows.length === 1 ? type.name : type.plural}`)}`;
    }

    /** Draw placed rows as object lines: guide, label, key fields and identifier. */
    lines(
        placed: readonly Placed[],
        type: ObjectType,
        exclude: readonly (string | undefined)[],
        key: string,
    ): PageLine[] {
        // write each row's label, key fields and identifier as cells
        const columns = [
            Frame.title(type),
            ...type.card.filter((field) => !exclude.includes(field)),
            "id",
        ];
        const cells = placed.map(({ row }) => this.cells(type, row, columns));

        // fit the labels into what the fields leave of the width
        const widths = columns
            .slice(1)
            .map((_, index) =>
                Math.max(...cells.map((line) => Cell.width(line[index + 1]?.text ?? ""))),
            );
        const fields = widths.reduce((sum, width) => sum + width + GAP.length, 0);
        const room = (this.terminal.columns ?? DEFAULT_COLUMNS) - MARGIN.length - fields;
        const natural = Math.max(
            ...placed.map(
                (each, index) => Cell.width(each.guide) + Cell.width(cells[index]?.[0]?.text ?? ""),
            ),
        );
        const labelWidth = Math.max(MINIMUM_LABEL, Math.min(room, natural));

        return placed.map(({ row, depth, guide }, index) => {
            // fit the label beside its guide, and each field to its column
            const [label = Cell.plain(""), ...values] = cells[index] ?? [];
            const fitted = Cell.fit(label, Math.max(1, labelWidth - Cell.width(guide)));
            const aligned = values
                .map((value, each) => `${GAP}${Cell.fit(value, widths[each] ?? 0)}`)
                .join("");

            return {
                key: Frame.key(row[key]),
                depth,
                row,
                text: `${MARGIN}${this.terminal.style("dim", guide)}${fitted}${aligned}`.trimEnd(),
            };
        });
    }

    /** Draw a card: the object's title over its key fields, dim, each fitted to a width. */
    card(row: JsonObject, type: ObjectType, width: number, exclude: readonly string[]): string[] {
        // write the title, and the key fields with values beside the excluded ones as one dim line
        const keys = type.card.filter(
            (field) => !exclude.includes(field) && row[field] !== null && row[field] !== undefined,
        );
        const [label = Cell.plain(""), ...fields] = this.cells(type, row, [
            Frame.title(type),
            ...keys,
        ]);
        const detail = {
            ...Cell.plain(fields.map((each) => each.text).join(" · ")),
            paint: (text: string) => this.terminal.style("dim", text),
        };

        return fields.length === 0
            ? [Cell.fit(label, width)]
            : [Cell.fit(label, width), Cell.fit(detail, width)];
    }
}

/** Read an object's place among its siblings, none for one unread. */
function placeOf(row: JsonObject | undefined): string {
    const place = row?.["position"];

    return typeof place === "string" ? place : "";
}
