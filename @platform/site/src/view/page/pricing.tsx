import { media } from "@destack/style/media.stylex";
import * as style from "@destack/style";
import { createSignal, onSettled, useEnvironment } from "@destack/view";
import { Metadata } from "@destack/view/document";

import { Entry, type Form } from "../home/entry/entry";
import { Tally } from "../pricing/tally";
import { Interval } from "../layout/sheet";
import { lattice } from "../layout/lattice.stylex";
import { type Currency, currencyOf } from "../pricing/money";
import { Comparison, ComparisonLabel } from "../pricing/comparison";
import { type Audience, Plans, PlansLabel } from "../pricing/plan";
import { Rates } from "../pricing/rate";
import "../home/figure/figure.css";

/** The noun the page defines, in Destack's sense. */
const pricing: Form = {
    syllables: ["pric", "ing"],
    pronunciation: "pry-sing",
    partOfSpeech: "noun",
    sense: {
        definition: "own the software, rent the hardware",
        highlight: ["own", "rent"],
        sentence: "the software is included and yours to keep, run it on our hardware or your own",
    },
};

/** The noun the rate card defines, in Destack's sense. */
const rate: Form = {
    syllables: ["rate"],
    pronunciation: "rayt",
    partOfSpeech: "noun",
    sense: {
        definition: "a boring price for everything",
        highlight: ["boring price"],
        sentence:
            "compute, storage and requests are billed as your apps run, data in and out is free",
    },
};

/** The noun the comparison defines, in Destack's sense. */
const bill: Form = {
    syllables: ["bill"],
    pronunciation: "bil",
    partOfSpeech: "noun",
    sense: {
        definition: "the price of silos",
        highlight: ["silos"],
        sentence: "each silo sends its own bill, none of them connect",
    },
};

/** Render the pricing page: the plans, their comparison, the unit prices, then the bill. */
export function Pricing() {
    // show the personal plans until the reader switches to the organisation ones
    const [audience, setAudience] = createSignal<Audience>("personal");

    // show prices in the currency of the reader's region, which they can switch
    const [currency, setCurrency] = createSignal<Currency>("USD");
    const { locale, timeZone } = useEnvironment();
    onSettled(() => {
        setCurrency(currencyOf(timeZone, locale));
    });

    return (
        <>
            <Metadata
                title="Pricing"
                description="Destack's plans, its unit prices, and what your tools cost on Destack."
                alternates={{ canonical: "/pricing/" }}
            />

            {/* the plans */}
            <section {...style.attrs(lattice.span, lattice.ruled, styles.plans, styles.drawn)}>
                <Entry form={pricing} isTitle anchor="pricing" />
                <PlansLabel
                    audience={audience()}
                    currency={currency()}
                    onAudience={setAudience}
                    onCurrency={setCurrency}
                />
                <Plans audience={audience()} currency={currency()} />
            </section>
            <Interval />

            {/* the plans compared */}
            <section {...style.attrs(lattice.span, lattice.ruled)}>
                <ComparisonLabel />
                <Comparison audience={audience()} currency={currency()} />
            </section>
            <Interval />

            {/* the rate card */}
            <section {...style.attrs(lattice.span, lattice.ruled, styles.drawn)}>
                <Entry form={rate} anchor="rate" />
                <Rates currency={currency()} />
            </section>
            <Interval />

            {/* the bill: your tools at seat prices, or your apps at usage prices */}
            <section {...style.attrs(lattice.span, lattice.ruled, styles.drawn)}>
                <Entry form={bill} anchor="bill" />
                <Tally currency={currency()} />
            </section>
            <Interval />
        </>
    );
}

/** The pricing page styles. */
const styles = style.create({
    // hold each section's drawing in its entry's word column
    drawn: {
        position: "relative",
    },
    // the entry, the label, then the plan rows
    plans: {
        gridTemplateRows: {
            default: "auto auto auto",
            [media.maxLg]: "auto",
        },
    },
});
