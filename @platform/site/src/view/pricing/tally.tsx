import type { IconName } from "@destack/icon";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { color, font, stroke, weight } from "@destack/theme/tokens.stylex";
import { touchBar } from "@destack/ui/position";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@destack/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { Icon } from "@destack/ui/icon";
import { createMemo, createSignal, For } from "@destack/view";

import { rates } from "../content/generated/pricing";
import { TrafficLights } from "../layout/window";
import { Favicon } from "../home/figure/favicon";
import { jobWorkloads, type Price, priceOf, usageAt, usageCostOf } from "./price";
import { Tile } from "../home/figure/tile";
import { type Category, type Tool, toolOf, tools } from "./tool";
import { lattice } from "../layout/lattice.stylex";
import { typeScale } from "../layout/type.stylex";
import { convert, type Currency, money } from "./money";

/** The team sizes the bill is read for, a step of ten apart. */
const TEAMS = [1, 10, 100, 1000] as const;

/** One row of the bill: a job, the app your space does it with, and the tools rented for it. */
type Row = {
    /** The job the row prices. */
    job: Category;
    /** The job's name in the row. */
    label: string;
    /** The app of your space that does the job, with its icon. */
    app: { name: string; icon: IconName };
    /** The tools a team rents for the job, to pick from. */
    tools: readonly Tool[];
};

/** The rows of the bill, one per job your space does, in the space's order. */
const rows: readonly Row[] = (
    [
        ["documents", "docs", "Pages", "app/pages"],
        ["tables", "databases", "Tables", "app/tables"],
        ["tasks", "tasks", "Tasks", "app/tasks"],
        ["calendar", "calendar", "Calendar", "app/calendar"],
        ["chat", "chat", "Chat", "app/chat"],
        ["mail", "mail", "Mail", "app/mail"],
        ["canvas", "whiteboard", "Canvas", "app/canvas"],
        ["workflows", "automation", "Workflows", "app/automations"],
    ] as const
).map(([job, label, name, icon]) => ({
    job,
    label,
    app: { name, icon },
    tools: tools.filter((tool) => tool.category === job),
}));

/** The tool each job is rented from before the reader picks another. */
const firstPicks: Readonly<Record<Category, Tool>> = {
    documents: toolOf("Notion"),
    tables: toolOf("Google Sheets"),
    tasks: toolOf("Trello"),
    calendar: toolOf("Calendly"),
    chat: toolOf("Slack"),
    mail: toolOf("Gmail"),
    canvas: toolOf("Miro"),
    workflows: toolOf("Zapier"),
};

/** One priced row of the bill: the rent of its tool and the usage of its app. */
type Line = {
    /** The row priced. */
    row: Row;
    /** The tool the reader rents for the row's job. */
    tool: Tool;
    /** What the tool costs a month. */
    rent: Price;
    /** Whether the total counts the rent, false for a subscription a row above bills. */
    isCounted: boolean;
    /** What the job's work costs a month in your space, in US dollars. */
    usage: number;
};

/** Set the tools you rent beside the apps of your space, their rent against your usage. */
export function Tally(properties: { currency: Currency }) {
    // read the bill for the tools the reader picks and a team of the size they dial
    const [picks, setPicks] = createSignal(firstPicks);
    const [people, setPeople] = createSignal<number>(1);

    // price each row, a subscription counted once in the first row that rents it
    const lines = createMemo((): readonly Line[] => {
        const billed = new Set<string>();

        return rows.map((row) => {
            // price the tool's subscription, counted unless a row above bills it
            const tool = picks()[row.job];
            const rent = priceOf(tool.subscription);
            const isCounted = !billed.has(tool.subscription);
            billed.add(tool.subscription);

            // price the job's work at your space's rates
            const usage = usageCostOf(usageAt(jobWorkloads[row.job], people()), rates);

            return { row, tool, rent, isCounted, usage };
        });
    });

    // sum the rents and the usage across the rows
    const rentOf = (line: Line) => line.rent.monthlyAt(people());
    const rentTotal = () =>
        lines().reduce((sum, line) => sum + (line.isCounted ? rentOf(line) : 0), 0);
    const usageTotal = () => lines().reduce((sum, line) => sum + line.usage, 0);

    // show an amount in the reader's currency
    const shown = (dollars: number) =>
        money(convert(dollars, properties.currency), properties.currency);

    return (
        <div {...style.attrs(lattice.cards)}>
            <div data-component="Tally" {...style.attrs(lattice.card, styles.window, touchBar)}>
                {/* the window's bar: its lights, its title and the team size */}
                <div {...style.attrs(styles.bar)}>
                    <TrafficLights />
                    <span {...style.attrs(styles.title, styles.wide)}>your bill a month</span>
                    <span {...style.attrs(styles.dial)} title="People in your team">
                        <Icon icon="users-round" />
                        <ToggleGroup
                            variant="segmented"
                            aria-label="people"
                            value={String(people())}
                            disallowEmptySelection
                            onValueChange={(value) => setPeople(Number(value))}
                        >
                            {TEAMS.map((team) => (
                                <ToggleGroupItem value={String(team)}>
                                    {team.toLocaleString("en-US")}
                                </ToggleGroupItem>
                            ))}
                        </ToggleGroup>
                    </span>
                </div>

                {/* a row per job, then the total */}
                <table {...style.attrs(styles.table)}>
                    <thead>
                        <tr>
                            <th {...style.attrs(styles.head, styles.jobColumn, styles.wide)}>
                                job
                            </th>
                            <th {...style.attrs(styles.head, styles.toolColumn)}>you rent</th>
                            <th {...style.attrs(styles.head, styles.spaceColumn, styles.wide)}>
                                your space
                            </th>
                            <th {...style.attrs(styles.head, styles.figureColumn, styles.end)}>
                                rent
                            </th>
                            <th {...style.attrs(styles.head, styles.figureColumn, styles.end)}>
                                usage
                            </th>
                            <th
                                {...style.attrs(
                                    styles.head,
                                    styles.figureColumn,
                                    styles.end,
                                    styles.wide,
                                )}
                            >
                                saving
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        <For each={lines()}>
                            {(line) => (
                                <tr>
                                    <td {...style.attrs(styles.cell, styles.job, styles.wide)}>
                                        {line.row.label}
                                    </td>
                                    <td {...style.attrs(styles.cell)}>
                                        <ToolSelect
                                            row={line.row}
                                            tool={line.tool}
                                            onPick={(tool) =>
                                                setPicks((current) => ({
                                                    ...current,
                                                    [line.row.job]: tool,
                                                }))
                                            }
                                        />
                                    </td>
                                    <td {...style.attrs(styles.cell, styles.wide)}>
                                        <span {...style.attrs(styles.app)}>
                                            <Tile icon={line.row.app.icon} />
                                            {line.row.app.name}
                                        </span>
                                    </td>
                                    <td
                                        title={
                                            line.isCounted
                                                ? line.rent.basis
                                                : `${line.rent.basis}, ${line.tool.subscription} counted once`
                                        }
                                        {...style.attrs(styles.cell, styles.end, styles.figure)}
                                    >
                                        {shown(rentOf(line))}
                                    </td>
                                    <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                        {shown(line.usage)}
                                    </td>
                                    <td
                                        {...style.attrs(
                                            styles.cell,
                                            styles.end,
                                            styles.figure,
                                            styles.quiet,
                                            styles.wide,
                                        )}
                                    >
                                        {rentOf(line) > 0
                                            ? savingOf(line.usage, rentOf(line))
                                            : "—"}
                                    </td>
                                </tr>
                            )}
                        </For>
                    </tbody>
                    <tfoot>
                        <tr>
                            <td {...style.attrs(styles.cell, styles.wide)} />
                            <th scope="row" {...style.attrs(styles.cell, styles.total)}>
                                total
                            </th>
                            <td {...style.attrs(styles.cell, styles.wide)} />
                            <td
                                {...style.attrs(
                                    styles.cell,
                                    styles.end,
                                    styles.figure,
                                    styles.total,
                                )}
                            >
                                {shown(rentTotal())}
                            </td>
                            <td
                                {...style.attrs(
                                    styles.cell,
                                    styles.end,
                                    styles.figure,
                                    styles.total,
                                )}
                            >
                                {shown(usageTotal())}
                            </td>
                            <td
                                {...style.attrs(
                                    styles.cell,
                                    styles.end,
                                    styles.figure,
                                    styles.total,
                                    styles.wide,
                                )}
                            >
                                {savingOf(usageTotal(), rentTotal())}
                            </td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        </div>
    );
}

/** Pick the tool a job is rented from, each with its mark. */
function ToolSelect(properties: { row: Row; tool: Tool; onPick: (tool: Tool) => void }) {
    return (
        <Select
            size="sm"
            variant="ghost"
            aria-label={`${properties.row.label} tool`}
            value={properties.tool.name}
            onValueChange={(name) => properties.onPick(toolOf(name))}
            xstyle={styles.select}
        >
            <SelectTrigger>
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {properties.row.tools.map((tool) => (
                    <SelectItem value={tool.name}>
                        <span {...style.attrs(styles.option)}>
                            <Favicon icon={tool.icon} tint={tool.tint} size={16} />
                            {tool.label}
                        </span>
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

/** Return the saving of a usage cost against a rent in whole percent, rounded toward none. */
function savingOf(usage: number, rent: number): string {
    // floor the saving, so a saving short of everything never reads as a hundred percent
    const saving = Math.floor((1 - usage / rent) * 100);

    return saving >= 0 ? `−${saving}%` : `+${-saving}%`;
}

/** The tally styles. */
const styles = style.create({
    window: {
        gridColumn: "1 / -1",
        overflow: "hidden",
    },
    bar: {
        alignItems: "center",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto minmax(0, 1fr)",
        height: "3.5rem",
        paddingInline: "1rem",
    },
    title: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
    },
    dial: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "flex",
        fontSize: typeScale.small,
        gap: "0.5rem",
        gridColumn: 3,
        justifyContent: "end",
    },
    table: {
        borderCollapse: "collapse",
        fontSize: typeScale.body,
        // size the columns by their heads alone, so dialing a team moves nothing
        tableLayout: "fixed",
        width: "100%",
    },
    jobColumn: {
        width: "13%",
    },
    toolColumn: {
        width: "22%",
    },
    spaceColumn: {
        width: "17%",
    },
    figureColumn: {
        width: "16%",
    },
    head: {
        color: color.mutedForeground,
        fontSize: typeScale.label,
        fontWeight: weight.regular,
        paddingBlockEnd: "0.75rem",
        paddingBlockStart: "1.25rem",
        paddingInline: { default: "1.5rem", [media.maxMd]: "0.75rem" },
        textAlign: "start",
    },
    cell: {
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: stroke.border,
        paddingBlock: "0.875rem",
        paddingInline: { default: "1.5rem", [media.maxMd]: "0.75rem" },
    },
    job: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
    },
    end: {
        textAlign: "end",
    },
    figure: {
        fontFamily: font.code,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    quiet: {
        color: color.mutedForeground,
        fontFamily: font.text,
        fontSize: typeScale.small,
        whiteSpace: "normal",
    },
    total: {
        fontWeight: weight.semibold,
        paddingBlock: "1.25rem",
        textAlign: { default: "end", ":is(th)": "start" },
    },
    wide: {
        display: { default: null, [media.maxMd]: "none" },
    },
    select: {
        marginInlineStart: "-0.5rem",
    },
    option: {
        alignItems: "center",
        display: "inline-flex",
        gap: "0.5rem",
    },
    app: {
        alignItems: "center",
        display: "inline-flex",
        gap: "0.5rem",
        whiteSpace: "nowrap",
    },
});
