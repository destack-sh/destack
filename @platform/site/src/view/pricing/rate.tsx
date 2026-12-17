import { present } from "@destack/schema";
import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { color, stroke, weight, swatch } from "@destack/theme/tokens.stylex";

import { machines, units } from "../content/generated/pricing";
import { FigureLabel } from "../home/heading/heading";
import type { IconName } from "@destack/icon";
import { Icon } from "@destack/ui/icon";
import { ink, lattice } from "../layout/lattice.stylex";
import { typeScale, tracking } from "../layout/type.stylex";
import { FairUseHint } from "./hint";
import { convert, type Currency, money } from "./money";

/** A unit the page lists, with its price in US dollars. */
type Unit = (typeof units)[number];

/** The resources the cards list, one a column, each with its icon. */
const RESOURCES: readonly { name: Unit["resource"]; icon: IconName }[] = [
    { name: "compute", icon: "cpu" },
    { name: "database", icon: "database" },
    { name: "files", icon: "folder" },
    { name: "network", icon: "arrow-left-right" },
];

/** The name each machine size is shown under. */
const sizeNames: Readonly<Record<(typeof machines)[number]["size"], string>> = {
    small: "small",
    medium: "medium",
    large: "large",
    xlarge: "extra large",
};

/** Show the rates: a card per resource, then the dedicated machines across the frame. */
export function Rates(properties: { currency: Currency }) {
    // price an amount in US dollars in the reader's currency as a rate
    const rate = (dollars: number) =>
        dollars === 0
            ? "free"
            : money(convert(dollars, properties.currency), properties.currency, true);

    return (
        <>
            <FigureLabel isOpen={false} stacked="unit prices" destacked="unit prices">
                <span {...style.attrs(styles.caption)}>
                    cost-based, no credits, same on every plan
                </span>
            </FigureLabel>

            <div {...style.attrs(lattice.cards)}>
                {/* a card per resource */}
                {RESOURCES.map((resource) => (
                    <ResourceCard resource={resource} rate={rate} />
                ))}

                {/* the dedicated machines */}
                <section {...style.attrs(lattice.card, styles.band)}>
                    <div {...style.attrs(styles.intro)}>
                        <h3 {...style.attrs(styles.title)}>
                            <span aria-hidden="true" {...style.attrs(styles.icon)}>
                                <Icon icon="server" size={18} />
                            </span>
                            dedicated machines
                        </h3>
                        <p {...style.attrs(styles.lede)}>
                            your own machine on Pro and Enterprise, billed by the second it runs
                        </p>
                    </div>
                    <table {...style.attrs(styles.table)}>
                        <thead>
                            <tr>
                                <th {...style.attrs(styles.head)}>machine</th>
                                <th {...style.attrs(styles.head, styles.end)}>vCPU</th>
                                <th {...style.attrs(styles.head, styles.end)}>memory</th>
                                <th {...style.attrs(styles.head, styles.end)}>local disk</th>
                                <th {...style.attrs(styles.head, styles.end)}>per hour</th>
                            </tr>
                        </thead>
                        <tbody>
                            {machines.map((machine) => (
                                <tr>
                                    <td {...style.attrs(styles.cell)}>{sizeNames[machine.size]}</td>
                                    <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                        {machine.vcpus}
                                    </td>
                                    <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                        {machine.memory} GB
                                    </td>
                                    <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                        {machine.disk} GB
                                    </td>
                                    <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                        {rate(machine.hourly)}
                                    </td>
                                </tr>
                            ))}

                            {/* your own machine, on any plan */}
                            <tr>
                                <td {...style.attrs(styles.cell)}>your own machine</td>
                                <td {...style.attrs(styles.cell, styles.end, styles.muted)}>any</td>
                                <td {...style.attrs(styles.cell, styles.end, styles.muted)}>any</td>
                                <td {...style.attrs(styles.cell, styles.end, styles.muted)}>any</td>
                                <td {...style.attrs(styles.cell, styles.end, styles.figure)}>
                                    free
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </section>
            </div>
        </>
    );
}

/** Draw a resource's card: its first unit or Free as the headline, then the units below. */
function ResourceCard(properties: {
    resource: (typeof RESOURCES)[number];
    rate: (dollars: number) => string;
}) {
    // read the resource's units, the first one leading
    const listed = units.filter((unit) => unit.resource === properties.resource.name);
    const first = present(listed[0], `the first ${properties.resource.name} unit`);
    const isFree = listed.every((unit) => unit.price === 0);

    // list every unit of a free resource, and the rest after the headline otherwise
    const rest = isFree ? listed : listed.slice(1);

    return (
        <section {...style.attrs(lattice.card, styles.card)}>
            <h3 {...style.attrs(styles.title)}>
                <span aria-hidden="true" {...style.attrs(styles.icon)}>
                    <Icon icon={properties.resource.icon} size={18} />
                </span>
                {properties.resource.name}
            </h3>

            {/* free as the headline of a free resource, or the first unit */}
            {isFree ? (
                <div {...style.attrs(styles.lead)}>
                    <p {...style.attrs(styles.fee)}>
                        <span {...style.attrs(styles.amount)}>free</span>
                    </p>
                    <p {...style.attrs(styles.per)}>any amount</p>
                </div>
            ) : (
                <div {...style.attrs(styles.lead)}>
                    <p {...style.attrs(styles.fee)}>
                        <span {...style.attrs(styles.amount)}>{properties.rate(first.price)}</span>
                        <span {...style.attrs(styles.period)}>/ {first.per}</span>
                    </p>
                    <p {...style.attrs(styles.per)}>{first.name}</p>
                </div>
            )}

            {/* the other units */}
            {rest.map((unit) => (
                <div {...style.attrs(styles.unit)}>
                    <span>
                        <UnitName unit={unit} />
                    </span>
                    <span {...style.attrs(styles.figure)}>{properties.rate(unit.price)}</span>
                    <span {...style.attrs(styles.per)}>per {unit.per}</span>
                </div>
            ))}
        </section>
    );
}

/** Draw a unit's name, marked as fair use when the unit is free. */
function UnitName(properties: { unit: Unit }) {
    return (
        <>
            {properties.unit.price === 0 ? (
                <FairUseHint text={properties.unit.name} detail="Free at any amount." />
            ) : (
                properties.unit.name
            )}
        </>
    );
}

/** The usage pricing styles. */
const styles = style.create({
    caption: {
        color: ink.quiet,
        fontSize: typeScale.label,
        whiteSpace: "nowrap",
    },
    card: {
        alignContent: "start",
        display: "grid",
        gridColumn: { default: "span 3", [media.maxLg]: "span 6", [media.maxMd]: "1 / -1" },
        paddingBlock: "1.75rem",
        paddingInline: "1.5rem",
        rowGap: "0.25rem",
    },
    title: {
        alignItems: "center",
        display: "flex",
        fontSize: typeScale.lead,
        fontWeight: weight.semibold,
        gap: "0.625rem",
        lineHeight: 1.15,
        margin: 0,
    },
    icon: {
        color: swatch.accentSolid,
        display: "flex",
    },
    lead: {
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        display: "grid",
        paddingBlockEnd: "1rem",
        paddingBlockStart: "1.25rem",
        rowGap: "0.5rem",
    },
    fee: {
        alignItems: "baseline",
        display: "flex",
        gap: "0.375rem",
        margin: 0,
    },
    amount: {
        fontSize: typeScale.title,
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.medium,
        letterSpacing: tracking.display,
        lineHeight: 1,
    },
    period: {
        color: color.mutedForeground,
        fontSize: typeScale.body,
        whiteSpace: "nowrap",
    },
    unit: {
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        columnGap: "1rem",
        display: "grid",
        fontSize: typeScale.body,
        gridTemplateColumns: "minmax(0, 1fr) auto",
        paddingBlock: "0.75rem",
        rowGap: "0.125rem",
    },
    per: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
        gridColumn: "1 / -1",
        margin: 0,
    },
    band: {
        columnGap: "2rem",
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: {
            default: "minmax(0, 1fr) minmax(0, 3fr)",
            [media.maxLg]: "minmax(0, 1fr)",
        },
        paddingBlock: "1.75rem",
        paddingInline: "1.5rem",
        rowGap: "1.5rem",
    },
    intro: {
        alignContent: "start",
        display: "grid",
        rowGap: "0.5rem",
    },
    lede: {
        color: color.mutedForeground,
        fontSize: typeScale.body,
        lineHeight: 1.5,
        margin: 0,
    },
    table: {
        borderCollapse: "collapse",
        fontSize: typeScale.body,
        width: "100%",
    },
    head: {
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        color: color.mutedForeground,
        fontSize: typeScale.label,
        fontWeight: weight.regular,
        paddingBlockEnd: "0.75rem",
        textAlign: "start",
        whiteSpace: "nowrap",
    },
    end: {
        paddingInlineStart: "1rem",
        textAlign: "end",
    },
    cell: {
        borderBottomColor: color.border,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        paddingBlock: "0.875rem",
    },
    figure: {
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
    },
    muted: {
        color: color.mutedForeground,
    },
});
