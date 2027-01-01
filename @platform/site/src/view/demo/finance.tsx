import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { For, Show, useLocale } from "@destack/view";
import { bufferOf, BUDGETS, MONTHS_SPENT } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppSection, type AppView } from "./frame";
import { CATEGORIES, CATEGORY_ORDER, type Category, CURRENCY, type Payment } from "./object";
import { CategoryIcon, ObjectRow, part, RowGroup, RowList } from "./part";

/** The height of the chart's bars, in pixels. */
const CHART_HEIGHT = 112;

/** The months of the chart, the running one last. */
const MONTHS = MONTHS_SPENT.length + 1;

/** The months of a year. */
const YEAR = 12;

/** The days between two bars of the chart, a month on average. */
const MONTH_DAYS = 30.4;

/** The views of your finances. */
const VIEWS: readonly AppView[] = [
    { name: "overview", icon: "chart-column", title: t.context("title")`Overview` },
    { name: "payments", icon: "receipt", title: t.context("title")`Payments` },
    { name: "monthly", icon: "repeat", title: t.context("title")`Every month` },
];

/** The payments by category, in the sidebar. */
const SECTIONS: readonly AppSection[] = [
    {
        title: t.context("title")`Categories`,
        views: CATEGORY_ORDER.map((category) => ({
            name: category,
            icon: CATEGORIES[category].icon,
            title: CATEGORIES[category].label,
            hue: CATEGORIES[category].hue,
        })),
    },
];

/** Draw Finance: what you spent this month and what is left, over the payments. */
export function Finance() {
    // read the payments of the view, all of them outside a category
    const demo = useDemo();
    const locale = useLocale();
    const view = () => demo().view() ?? "overview";
    const payments = () => demo().space.payments.all();
    const picked = () => CATEGORY_ORDER.find((category) => category === view());
    const shown = () =>
        payments().filter(
            ({ category, isMonthly }) =>
                (view() !== "monthly" || isMonthly) &&
                (picked() === undefined || category === picked()),
        );

    // find the email a payment came from
    const receiptOf = ({ id }: Payment) =>
        demo()
            .space.linked(id)
            .find(({ type }) => type === "email");

    // add a payment of today
    const create = () => {
        // fill the payment
        const { space: store, story } = demo();
        const payment: Payment = {
            type: "payment",
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New payment`),
            category: picked() ?? "food",
            amount: 0,
            day: story.date(0),
            isMonthly: view() === "monthly",
        };
        store.payments.add(payment, "first");
        store.log(
            payment.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );
        demo().open(payment);
    };

    return (
        <AppFrame
            views={VIEWS}
            sections={SECTIONS}
            create={{ label: t.context("action")`Add payment`, run: create }}
            types={["payment"]}
        >
            <RowList>
                {/* Month and budgets */}
                <Show when={view() === "overview"}>
                    <div {...style.attrs(styles.cards)}>
                        <Month payments={payments()} />
                        <Budgets payments={payments()} />
                    </div>
                </Show>

                {/* What repeats, by the year */}
                <Show when={view() === "monthly"}>
                    <div {...style.attrs(styles.year)}>
                        <span {...style.attrs(styles.figure)}>
                            {locale().money(sumOf(shown()) * YEAR, CURRENCY)}
                        </span>
                        <span {...style.attrs(text.xs, part.quiet)}>
                            {locale().render(t.context("label")`a year`)}
                        </span>
                    </div>
                </Show>

                {/* Payments */}
                <RowGroup count={shown().length}>
                    {locale().render(
                        picked() === undefined
                            ? t.context("title")`Payments`
                            : CATEGORIES[picked() ?? "food"].label,
                    )}
                </RowGroup>
                <For each={shown()} keyed={({ id }) => id}>
                    {(payment) => (
                        <ObjectRow object={payment()}>
                            <CategoryIcon category={payment().category} />
                            <span {...style.attrs(part.line)}>{payment().title}</span>
                            <span {...style.attrs(part.quiet, part.grow)}>
                                <Show when={receiptOf(payment())}>
                                    <Icon icon="mail" size={14} />
                                </Show>
                            </span>
                            <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                                {locale().plainDate(payment().day, {
                                    month: "short",
                                    day: "numeric",
                                })}
                            </span>
                            <span {...style.attrs(part.fixed, styles.amount)}>
                                {locale().money(payment().amount, CURRENCY)}
                            </span>
                        </ObjectRow>
                    )}
                </For>
            </RowList>
        </AppFrame>
    );
}

/** Draw what you spent this month, beside the months before. */
function Month(properties: { readonly payments: readonly Payment[] }) {
    // compare the month with the one before
    const demo = useDemo();
    const locale = useLocale();
    const spent = () => sumOf(properties.payments);
    const before = MONTHS_SPENT.at(-1) ?? 0;
    const saved = () => before - spent();

    // scale the bars to the highest month
    const bars = () => [...MONTHS_SPENT, spent()];
    const heightOf = (amount: number) => (CHART_HEIGHT * amount) / Math.max(...bars());
    const monthOf = (index: number) =>
        locale().plainDate(demo().story.date(-Math.round((MONTHS - 1 - index) * MONTH_DAYS)), {
            month: "short",
        });

    return (
        <section {...style.attrs(styles.card)}>
            {/* Total and the change */}
            <span {...style.attrs(styles.total)}>
                <span {...style.attrs(text.xs, part.quiet)}>
                    {locale().render(t.context("label")`Spent this month`)}
                </span>
                <span {...style.attrs(styles.figure)}>{locale().money(spent(), CURRENCY)}</span>
                <Show when={saved() > 0}>
                    <span {...style.attrs(text.xs, styles.saved(swatches.green.text))}>
                        {locale().render(t`${argument("amount")} less than last month`, {
                            amount: locale().money(saved(), CURRENCY),
                        })}
                    </span>
                </Show>
            </span>

            {/* Months */}
            <div {...style.attrs(styles.chart)}>
                <For each={bars()} keyed={false}>
                    {(amount, index) => (
                        <span {...style.attrs(text.xs, part.quiet, styles.month)}>
                            <span
                                {...style.attrs(
                                    styles.bar(
                                        `${String(heightOf(amount()))}px`,
                                        index === MONTHS - 1
                                            ? swatches.brown.solid
                                            : swatches.brown.tint,
                                    ),
                                )}
                            />
                            {monthOf(index)}
                        </span>
                    )}
                </For>
            </div>
        </section>
    );
}

/** Draw the budget of each category, filled by what you spent. */
function Budgets(properties: { readonly payments: readonly Payment[] }) {
    // read what you spent in a category
    const demo = useDemo();
    const locale = useLocale();
    const spentOn = (category: Category) =>
        sumOf(properties.payments.filter((payment) => payment.category === category));
    const shareOf = (category: Category) =>
        Math.min(100, (100 * spentOn(category)) / BUDGETS[category]);
    const leftOf = (category: Category) => BUDGETS[category] - spentOn(category);

    return (
        <section data-note="budgets" {...style.attrs(styles.card)}>
            <span {...style.attrs(styles.name)}>
                {locale().render(t.context("title")`Budgets`)}
            </span>
            <For each={CATEGORY_ORDER}>
                {(category) => (
                    <button
                        type="button"
                        onClick={() => demo().setView(category)}
                        {...style.attrs(text.sm, state.focus, styles.budget)}
                    >
                        <CategoryIcon category={category} />
                        <span {...style.attrs(part.line)}>
                            {locale().render(CATEGORIES[category].label)}
                        </span>
                        <span
                            {...style.attrs(
                                text.xs,
                                leftOf(category) < 0 ? styles.over(swatches.red.text) : part.quiet,
                            )}
                        >
                            {leftOf(category) < 0
                                ? locale().render(t`${argument("amount")} over`, {
                                      amount: locale().money(-leftOf(category), CURRENCY),
                                  })
                                : locale().render(t`${argument("amount")} left`, {
                                      amount: locale().money(leftOf(category), CURRENCY),
                                  })}
                        </span>
                        <span {...style.attrs(styles.track)}>
                            <span
                                {...style.attrs(
                                    styles.reached(
                                        `${String(shareOf(category))}%`,
                                        swatches[CATEGORIES[category].hue].solid,
                                    ),
                                )}
                            />
                        </span>
                    </button>
                )}
            </For>
        </section>
    );
}

/** Add up payments, in centimes. */
function sumOf(payments: readonly Payment[]): number {
    return payments.reduce((sum, { amount }) => sum + amount, 0);
}

/** The styles of Finance. */
const styles = style.create({
    cards: {
        display: "grid",
        gap: space[3],
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))",
        marginBlockEnd: space[2],
        paddingBlockStart: space[2],
    },
    card: {
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: 1,
        display: "flex",
        flexDirection: "column",
        gap: space[3],
        minInlineSize: 0,
        padding: space[4],
    },
    name: { fontWeight: weight.semibold },
    amount: {
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.medium,
        minInlineSize: "5.5rem",
        textAlign: "end",
    },

    year: { display: "grid", padding: space[2] },

    // draw the month
    total: { display: "grid" },
    figure: {
        fontSize: "1.5rem",
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.semibold,
        lineHeight: 1.2,
    },
    saved: (ink: string) => ({ color: ink, fontWeight: weight.medium }),
    over: (ink: string) => ({ color: ink, fontWeight: weight.medium }),
    chart: {
        alignItems: "end",
        display: "grid",
        flexGrow: 1,
        gap: space[2],
        gridAutoColumns: "minmax(0, 1fr)",
        gridAutoFlow: "column",
    },
    month: { display: "grid", gap: space[1], justifyItems: "center" },
    bar: (blockSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize,
        borderRadius: radius[2],
        inlineSize: "100%",
    }),

    // draw the budgets
    budget: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderRadius: radius[3],
        borderWidth: 0,
        color: "inherit",
        columnGap: space[2],
        cursor: "pointer",
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr) auto",
        padding: 0,
        rowGap: space[1],
        textAlign: "start",
    },
    track: {
        backgroundColor: color.muted,
        blockSize: 4,
        borderRadius: radius.full,
        display: "block",
        gridColumn: "1 / -1",
        overflow: "hidden",
    },
    reached: (inlineSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize: "100%",
        borderRadius: radius.full,
        display: "block",
        inlineSize,
    }),
});
