import { media } from "@destack/style/media.stylex";
import { color, stroke, weight, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { present } from "@destack/schema";
import { Button } from "@destack/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@destack/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@destack/ui/toggle-group";
import { For } from "@destack/view";

import { allowance, currencies, plans } from "../content/generated/pricing";
import { product } from "../content/site";
import { FigureLabel } from "../home/heading/heading";
import { Glyph } from "../home/figure/glyph";
import { lattice } from "../layout/lattice.stylex";
import { type Feature, features } from "./feature";
import { FeatureHint, Hint } from "./hint";
import { type Currency, money } from "./money";
import { typeScale, tracking } from "../layout/type.stylex";
import { press } from "../layout/press";

/** Where organisations write to ask for the enterprise contract. */
const CONTACT = "mailto:florian@symbol.industries?subject=Destack%20Enterprise";

/** The audiences the plans are shown for, in the order the switch shows them. */
const AUDIENCES = ["personal", "organisation"] as const;

/** The names of the currencies, as the currency picker lists them. */
const currencyNames: Readonly<Record<Currency, string>> = {
    USD: "US dollars",
    CAD: "Canadian dollars",
    EUR: "euros",
    CHF: "Swiss francs",
    GBP: "British pounds",
    AUD: "Australian dollars",
};

/** The tax each audience's prices state per currency: included for people where the law asks it. */
const taxNotes: Readonly<Record<Audience, Readonly<Record<Currency, string>>>> = {
    personal: {
        USD: "plus tax",
        CAD: "plus tax",
        EUR: "incl. VAT",
        CHF: "incl. VAT",
        GBP: "incl. VAT",
        AUD: "incl. GST",
    },
    organisation: {
        USD: "plus tax",
        CAD: "plus tax",
        EUR: "excl. VAT",
        CHF: "excl. VAT",
        GBP: "excl. VAT",
        AUD: "excl. GST",
    },
};

/** A plan of the generated price list. */
export type Plan = (typeof plans)[number];

/** Who a plan is shown to: a person, or an organisation. */
export type Audience = (typeof AUDIENCES)[number];

/** What a card can list, in the order it lists it: the software, then what plans add. */
const TOPICS = [
    "apps",
    "selfHosting",
    "cloudHosting",
    "residency",
    "ownAi",
    "managedAi",
    "history",
    "caps",
    "early",
    "domains",
    "machines",
    "support",
] as const;

/** The features every plan has that the Free card leaves to the comparison, to keep it short. */
const UNLISTED: ReadonlySet<Feature> = new Set([features.defaultRetention]);

/** The rows of a card: head, price, action, the line leading its list, and the list. */
const CARD_ROWS = 5;

/** What a listed feature is about. */
type Topic = (typeof TOPICS)[number];

/** Each plan's tagline, the same for people and organisations. */
const taglines: Readonly<Record<Plan["key"], string>> = {
    free: "for your first apps",
    go: "for your everyday software",
    plus: "for your daily work",
    pro: "for your critical software",
    enterprise: "for your whole organisation",
};

/** The key features Enterprise adds past Pro, the rest left to the comparison. */
const ENTERPRISE_FEATURES: readonly Feature[] = [features.sla, features.engineer, features.invoice];

/** The support each level gives, as a feature. */
const supportFeatures: Readonly<Record<Plan["support"], Feature>> = {
    email: features.emailSupport,
    priority: features.prioritySupport,
    sla: features.slaSupport,
};

/** Label the plans as the first figure, with the currency and audience the reader switches. */
export function PlansLabel(properties: {
    audience: Audience;
    currency: Currency;
    onAudience: (audience: Audience) => void;
    onCurrency: (currency: Currency) => void;
}) {
    return (
        <FigureLabel
            isOpen={properties.audience === "organisation"}
            stacked="personal plans"
            destacked="organisation plans"
        >
            <span {...style.attrs(styles.controls)}>
                {/* the currency the prices show in, guessed from the reader's region, and its tax */}
                <span {...style.attrs(styles.currency)}>
                    in
                    <Select
                        aria-label="currency"
                        title={`Prices in ${currencyNames[properties.currency]}`}
                        value={properties.currency}
                        onValueChange={(value) => properties.onCurrency(currencyIn(value))}
                    >
                        <SelectTrigger>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {currencies.map((currency) => (
                                <SelectItem value={currency}>{currency}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    {taxNotes[properties.audience][properties.currency]}
                </span>
                <ToggleGroup
                    variant="segmented"
                    aria-label="plans for"
                    value={properties.audience}
                    disallowEmptySelection
                    onValueChange={(value) => properties.onAudience(audienceOf(value))}
                >
                    {AUDIENCES.map((audience) => (
                        <ToggleGroupItem value={audience}>{audience}</ToggleGroupItem>
                    ))}
                </ToggleGroup>
            </span>
        </FigureLabel>
    );
}

/** Set the plans side by side, Pro leading on to Enterprise for organisations. */
export function Plans(properties: { audience: Audience; currency: Currency }) {
    // show every plan beside the one below it, the enterprise contract offered past Pro
    const shown = plans.filter((plan) => !plan.isContract);

    return (
        <div {...style.attrs(lattice.cards, styles.cards)}>
            <For each={shown}>
                {(plan, index) => (
                    <PlanCard
                        plan={plan}
                        below={shown[index() - 1]}
                        tagline={taglines[plan.key]}
                        count={shown.length}
                        currency={properties.currency}
                        isPooled={properties.audience === "organisation"}
                    />
                )}
            </For>
        </div>
    );
}

/** Draw one plan's card: its name, tagline, fee, action and, on its topic's row, what it adds. */
function PlanCard(properties: {
    plan: Plan;
    below: Plan | undefined;
    tagline: string;
    count: number;
    currency: Currency;
    isPooled: boolean;
}) {
    // read the plan's fee, and whether it is the free plan, a contract, or the one most people pick
    const fee = () => properties.plan.fees[properties.currency];
    const isFree = () => properties.plan.fees.USD === 0;
    const isPicked = () => properties.plan.key === "plus";

    // list what the plan adds over the plan below it, or everything on the first plan
    const added = () => {
        const shown = properties.below === undefined ? [] : featuresOf(properties.below);

        return featuresOf(properties.plan).filter(
            (feature) => !shown.includes(feature) && !UNLISTED.has(feature),
        );
    };

    return (
        <article
            {...style.attrs(
                lattice.card,
                styles.card,
                properties.count === 3 ? styles.third : styles.quarter,
                isPicked() && styles.picked,
            )}
        >
            {/* name and tagline */}
            <div {...style.attrs(styles.head)}>
                <h2 {...style.attrs(styles.name)}>{properties.plan.name}</h2>
                <p {...style.attrs(styles.tagline)}>{properties.tagline}</p>
            </div>

            {/* fee, and the usage it includes */}
            <div {...style.attrs(styles.price)}>
                <p {...style.attrs(styles.fee)}>
                    <span {...style.attrs(styles.amount)}>{money(fee(), properties.currency)}</span>
                    <span {...style.attrs(styles.period)}>
                        {isFree() || !properties.isPooled ? "/ month" : "/ person / month"}
                    </span>
                </p>
                <Usage
                    plan={properties.plan}
                    fee={fee()}
                    currency={properties.currency}
                    isPooled={properties.isPooled}
                />
            </div>

            {/* start for free, subscribe, or write to us */}
            <a
                href={isFree() ? "/" : product}
                {...style.attrs(
                    Button.styles({ variant: isPicked() ? "default" : "outline", size: "lg" }),
                    press.key,
                    styles.action,
                )}
            >
                {isFree() ? "start for free" : `get ${properties.plan.name}`}
            </a>

            {/* what the plan adds over the plan below it */}
            <p {...style.attrs(styles.lead)}>
                {properties.below === undefined
                    ? "all of destack:"
                    : `everything in ${properties.below.name}, plus:`}
            </p>
            <div {...style.attrs(styles.extras)}>
                {added().map((feature) => (
                    <FeatureRow feature={feature} />
                ))}

                {/* Enterprise past Pro, its space kept for people so the switch moves nothing */}
                {properties.plan.key === "pro" ? (
                    <Enterprise currency={properties.currency} isShown={properties.isPooled} />
                ) : undefined}
            </div>
        </article>
    );
}

/** Draw Enterprise under Pro's list: its starting spend, key features and action. */
function Enterprise(properties: { currency: Currency; isShown: boolean }) {
    // read the contract's least monthly usage
    const contract = present(
        plans.find((plan) => plan.isContract),
        "the enterprise contract",
    );

    return (
        <section
            aria-hidden={properties.isShown ? undefined : "true"}
            inert={!properties.isShown}
            {...style.attrs(styles.enterprise, !properties.isShown && styles.kept)}
        >
            {/* the spending it starts at, on a rule, then its name */}
            <p {...style.attrs(styles.threshold)}>
                {money(contract.fees[properties.currency], properties.currency)} a month and up
            </p>
            <h3 {...style.attrs(styles.subname)}>{contract.name}</h3>

            {/* its key features and the action */}
            {ENTERPRISE_FEATURES.map((feature) => (
                <FeatureRow feature={feature} />
            ))}
            <a href={CONTACT} {...style.attrs(styles.talk)}>
                Talk to us →
            </a>
        </section>
    );
}

/** Set the usage a plan includes each month under its fee, pooled across an organisation. */
function Usage(properties: { plan: Plan; fee: number; currency: Currency; isPooled: boolean }) {
    // name the usage the fee includes, pooled for an organisation, or the free plan's limited usage
    const isFree = () => properties.fee === 0;
    const included = () =>
        isFree()
            ? "limited usage included"
            : `${money(properties.fee, properties.currency)} of ${properties.isPooled ? "pooled " : ""}usage included`;

    // explain the pool for an organisation, then what happens past the included usage
    const pool = () =>
        properties.isPooled ? "Each member's fee is usage, pooled across your organisation. " : "";
    const detail = () =>
        isFree()
            ? `Enough for ${allowance.database} GB of database, ${allowance.files} GB of files, ${allowance.compute} GB-hours of compute and a million requests a month${properties.isPooled ? " for the whole organisation" : ""}. Past it your spaces slow down and stop taking writes, and nothing is billed.`
            : properties.plan.isUncapped
              ? `${pool()}Past it, usage is billed at the prices below, up to a monthly limit you set.`
              : `${pool()}Past it your spaces slow down and stop taking writes, and nothing more is billed.`;

    return (
        <p {...style.attrs(styles.usage)}>
            <Hint text={included()} detail={detail()} />
            {properties.plan.isUncapped ? (
                <>
                    <br />
                    then pay as you go
                </>
            ) : undefined}
        </p>
    );
}

/** Draw one feature: its icon and its name. */
function FeatureRow(properties: { feature: Feature }) {
    return (
        <p {...style.attrs(styles.benefit)}>
            <span aria-hidden="true" {...style.attrs(styles.icon)}>
                <Glyph name={properties.feature.icon} size={16} weight={1.75} />
            </span>
            <FeatureHint feature={properties.feature} />
        </p>
    );
}

/** Return what a plan gives, topic by topic. */
function featuresOf(plan: Plan): Feature[] {
    return TOPICS.flatMap((topic) => {
        const feature = featureOf(plan, topic);

        return feature === undefined ? [] : [feature];
    });
}

/** Return what a plan gives on a topic, or nothing where it gives nothing there. */
function featureOf(plan: Plan, topic: Topic): Feature | undefined {
    // read which apps, where the plan runs and which AI it uses, the same on every plan
    if (topic === "apps") {
        return features.apps;
    } else if (topic === "selfHosting") {
        return features.selfHosting;
    } else if (topic === "cloudHosting") {
        return features.cloudHosting;
    } else if (topic === "residency") {
        return features.residency;
    } else if (topic === "ownAi") {
        return features.ownAi;
    } else if (topic === "managedAi") {
        return features.managedAi;
    }
    // keep events for their default spans, or as long as each space chooses
    else if (topic === "history") {
        return plan.isCustomRetention ? features.customRetention : features.defaultRetention;
    }
    // read what the plan unlocks
    else if (topic === "domains") {
        return plan.isCustomDomains ? features.domains : undefined;
    } else if (topic === "caps") {
        return plan.isUncapped ? features.uncapped : undefined;
    } else if (topic === "early") {
        return plan.isEarlyAccess ? features.early : undefined;
    } else if (topic === "machines") {
        return plan.isDedicated ? features.dedicated : undefined;
    }
    // read who helps
    else {
        return supportFeatures[plan.support];
    }
}

/** Return the currency a picker's value names, refusing one Destack does not bill in. */
function currencyIn(value: string): Currency {
    const currency = currencies.find((each) => each === value);
    if (currency === undefined) {
        throw new TypeError(`currency '${value}' is not supported`);
    }

    return currency;
}

/** Read an audience from a switch's value. */
function audienceOf(value: string): Audience {
    const audience = AUDIENCES.find((each) => each === value);
    if (audience === undefined) {
        throw new TypeError(`audience '${value}' is not supported`);
    }

    return audience;
}

/** The plan styles. */
const styles = style.create({
    cards: {
        gridTemplateRows: { default: `repeat(${CARD_ROWS}, auto)`, [media.maxLg]: "auto" },
    },
    controls: {
        alignItems: "center",
        columnGap: "1.25rem",
        display: "flex",
        flexWrap: "wrap",
        rowGap: "0.75rem",
    },
    currency: {
        alignItems: "center",
        color: color.mutedForeground,
        display: "inline-flex",
        fontSize: typeScale.label,
        gap: "0.5rem",
        whiteSpace: "nowrap",
    },
    card: {
        display: "grid",
        gridRow: `span ${CARD_ROWS}`,
        gridTemplateRows: "subgrid",
        paddingBlock: "1.75rem",
        paddingInline: "1.5rem",
        rowGap: "0.875rem",
    },
    quarter: {
        gridColumn: { default: "span 3", [media.maxLg]: "span 6", [media.maxMd]: "1 / -1" },
    },
    third: {
        gridColumn: { default: "span 4", [media.maxLg]: "span 6", [media.maxMd]: "1 / -1" },
    },
    picked: {
        borderColor: swatch.accentSolid,
        boxShadow: `0 0 0 1px ${swatch.accentSolid}, 0 12px 32px color-mix(in oklab, ${swatch.accentSolid} 18%, transparent)`,
    },
    head: {
        alignContent: "start",
        display: "grid",
        rowGap: "0.375rem",
    },
    name: {
        fontSize: typeScale.lead,
        fontWeight: weight.semibold,
        lineHeight: 1.15,
        margin: 0,
    },
    tagline: {
        color: color.mutedForeground,
        fontSize: typeScale.body,
        margin: 0,
    },
    price: {
        alignContent: "start",
        display: "grid",
        paddingBlockStart: "0.5rem",
        rowGap: "0.875rem",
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
    usage: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
        lineHeight: 1.6,
        margin: 0,
    },
    enterprise: {
        display: "grid",
        marginBlockStart: "1.25rem",
        rowGap: "0.75rem",
    },
    kept: {
        display: { default: "grid", [media.maxLg]: "none" },
        visibility: "hidden",
    },
    threshold: {
        alignItems: "center",
        color: color.mutedForeground,
        columnGap: "0.75rem",
        display: "flex",
        fontSize: typeScale.label,
        margin: 0,
        whiteSpace: "nowrap",
        "::after": {
            borderBlockStartColor: color.border,
            borderBlockStartStyle: "solid",
            borderBlockStartWidth: stroke.border,
            content: "''",
            flexGrow: 1,
        },
    },
    subname: {
        fontSize: typeScale.body,
        fontWeight: weight.semibold,
        margin: 0,
    },
    talk: {
        color: swatch.accentSolid,
        fontSize: typeScale.body,
        fontWeight: weight.semibold,
        justifySelf: "start",
        textDecorationLine: {
            default: "none",
            ":hover": { default: null, [media.hover]: "underline" },
        },
        textUnderlineOffset: "0.25em",
    },
    action: {
        justifyContent: "center",
        marginBlock: "0.5rem",
        textDecorationLine: "none",
        width: "100%",
    },
    lead: {
        color: color.mutedForeground,
        fontSize: typeScale.small,
        margin: 0,
        paddingBlockStart: "1rem",
    },
    benefit: {
        alignItems: "center",
        display: "flex",
        fontSize: typeScale.body,
        gap: "0.75rem",
        margin: 0,
        whiteSpace: "nowrap",
    },
    icon: {
        color: color.mutedForeground,
        display: "flex",
        flexShrink: 0,
    },
    extras: {
        alignContent: "start",
        display: "grid",
        rowGap: "0.75rem",
    },
});
