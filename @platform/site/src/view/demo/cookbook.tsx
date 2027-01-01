import { argument, t } from "@destack/locale";
import type { PlainDate } from "@destack/schema";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Icon } from "@destack/ui/icon";
import { For, Show, useLocale } from "@destack/view";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import { DishPicture } from "./dish";
import { AppFrame, type AppView } from "./frame";
import type { Recipe } from "./object";
import { Amount, ObjectChip, part, RowGroup, RowList } from "./part";
import { Stars } from "./stars";
import { windows } from "./window.stylex";

/** The most minutes of a quick recipe. */
const QUICK = 30;

/** The stars of a favorite. */
const FAVORITE = 5;

/** The most people a recipe serves. */
const CROWD = 12;

/** The days from the Monday of the story that the plan shows, the working week. */
const DAYS = [0, 1, 2, 3, 4] as const;

/** The views of your cookbook. */
const VIEWS: readonly AppView[] = [
    { name: "recipes", icon: "cooking-pot", title: t.context("title")`Recipes` },
    { name: "favorites", icon: "star", title: t.context("title")`Favorites` },
    { name: "quick", icon: "clock", title: t.context("title")`Quick` },
];

/** Draw Cookbook: what you cook tonight and this week, over all your recipes. */
export function Cookbook() {
    // find tonight's recipe, and those of the view
    const demo = useDemo();
    const locale = useLocale();
    const view = () => demo().view() ?? "recipes";
    const recipes = () => demo().space.recipes.all();
    const tonight = () => recipes().find(({ day }) => day === demo().story.date(0));
    const shown = () =>
        recipes().filter(
            ({ minutes, rating }) =>
                view() === "recipes" ||
                (view() === "favorites" ? rating === FAVORITE : minutes <= QUICK),
        );

    // write a new recipe
    const create = () => {
        // fill the recipe
        const { space: store } = demo();
        const recipe: Recipe = {
            type: "recipe",
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New recipe`),
            dish: "salad",
            hue: "yellow",
            minutes: QUICK,
            people: 2,
            ingredients: [],
            rating: 0,
            cooked: null,
            day: null,
        };
        store.recipes.add(recipe);
        store.log(
            recipe.id,
            "florian",
            locale().render(t.context("label")`created this`),
            "created",
        );
        demo().open(recipe);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`Add recipe`, run: create }}
            types={["recipe"]}
        >
            <RowList>
                {/* Tonight and the week */}
                <Show when={view() === "recipes"}>
                    <div {...style.attrs(styles.cards)}>
                        <Show when={tonight()}>{(recipe) => <Tonight recipe={recipe()} />}</Show>
                        <Week recipes={recipes()} />
                    </div>
                </Show>

                {/* Recipes */}
                <RowGroup count={shown().length}>
                    {locale().render(t.context("title")`Recipes`)}
                </RowGroup>
                <div {...style.attrs(styles.shelf)}>
                    <For each={shown()} keyed={({ id }) => id}>
                        {(recipe) => <RecipeCard recipe={recipe()} />}
                    </For>
                </div>
            </RowList>
        </AppFrame>
    );
}

/** Draw what you cook tonight: the people, what it needs, and the shopping as a task. */
function Tonight(properties: { readonly recipe: Recipe }) {
    // change how many people it serves
    const demo = useDemo();
    const locale = useLocale();
    const serve = (change: number) =>
        demo().space.recipes.update(properties.recipe.id, {
            people: Math.min(CROWD, Math.max(1, properties.recipe.people + change)),
        });

    // put an ingredient on the counter, or back
    const toggle = (name: string) =>
        demo().space.recipes.update(properties.recipe.id, {
            ingredients: properties.recipe.ingredients.map((each) =>
                each.name === name ? { ...each, isReady: !each.isReady } : each,
            ),
        });

    // find the shopping, a task linked to the recipe
    const shopping = () =>
        demo()
            .space.linked(properties.recipe.id)
            .find(({ type }) => type === "task");
    const shop = () => {
        // list what is missing in a task for today
        const { space: store, story } = demo();
        const missing = properties.recipe.ingredients.filter(({ isReady }) => !isReady);
        const task = store.plan({
            title: locale().render(t`Shopping for ${properties.recipe.title}`),
            due: story.date(0),
            body: bufferOf(missing.map(({ name }) => `- [ ] ${name}`).join("\n")),
        });

        // link both
        store.link(task.id, properties.recipe.id);
        store.log(task.id, "florian", locale().render(t.context("label")`created this`), "created");
    };

    // finish the recipe, its counter cleared for the next time
    const finish = () => {
        demo().space.recipes.update(properties.recipe.id, {
            cooked: demo().story.date(0),
            day: null,
            ingredients: properties.recipe.ingredients.map((each) => ({
                ...each,
                isReady: false,
            })),
        });
        demo().space.log(
            properties.recipe.id,
            "florian",
            locale().render(t.context("label")`cooked this`),
        );
    };

    return (
        <section data-object={properties.recipe.id} {...style.attrs(styles.card)}>
            {/* Picture, title and time */}
            <button
                type="button"
                onClick={() => demo().open(properties.recipe)}
                {...style.attrs(state.focus, styles.head)}
            >
                <span {...style.attrs(styles.picture)}>
                    <DishPicture recipe={properties.recipe} />
                </span>
                <span {...style.attrs(styles.about)}>
                    <span {...style.attrs(text.xs, part.quiet)}>
                        {locale().render(t.context("label")`Tonight`)}
                    </span>
                    <span {...style.attrs(styles.name)}>{properties.recipe.title}</span>
                    <Minutes minutes={properties.recipe.minutes} />
                </span>
            </button>

            {/* People */}
            <span {...style.attrs(styles.people)}>
                <span {...style.attrs(part.grow)}>
                    {locale().render(t.context("label")`People`)}
                </span>
                <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={locale().render(t.context("action")`Fewer people`)}
                    onClick={() => serve(-1)}
                >
                    <Icon icon="minus" />
                </Button>
                <span {...style.attrs(styles.count)}>{properties.recipe.people}</span>
                <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={locale().render(t.context("action")`More people`)}
                    onClick={() => serve(1)}
                >
                    <Icon icon="plus" />
                </Button>
            </span>

            {/* Ingredients */}
            <div {...style.attrs(styles.needs)}>
                <For each={properties.recipe.ingredients} keyed={({ name }) => name}>
                    {(ingredient) => (
                        <button
                            type="button"
                            aria-pressed={ingredient().isReady ? "true" : "false"}
                            onClick={() => toggle(ingredient().name)}
                            {...style.attrs(text.sm, state.focus, styles.need)}
                        >
                            <Icon
                                icon={ingredient().isReady ? "circle-check" : "circle"}
                                xstyle={
                                    ingredient().isReady
                                        ? styles.ready(swatches.pink.mark)
                                        : part.quiet
                                }
                            />
                            <span
                                {...style.attrs(
                                    part.line,
                                    part.grow,
                                    ingredient().isReady && part.quiet,
                                )}
                            >
                                {ingredient().name}
                            </span>
                            <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                                <Amount
                                    ingredient={ingredient()}
                                    people={properties.recipe.people}
                                />
                            </span>
                        </button>
                    )}
                </For>
            </div>

            {/* Shopping, and the end */}
            <div {...style.attrs(styles.actions)}>
                <span {...style.attrs(styles.shopping)}>
                    <Show
                        when={shopping()}
                        fallback={
                            <Button
                                data-note="shopping"
                                size="sm"
                                variant="secondary"
                                xstyle={styles.shop}
                                onClick={shop}
                            >
                                <Icon icon="shopping-basket" />
                                {locale().render(t.context("action")`Add shopping to Tasks`)}
                            </Button>
                        }
                    >
                        {(task) => (
                            <span data-note="shopping">
                                <ObjectChip object={task()} />
                            </span>
                        )}
                    </Show>
                </span>
                <Button size="sm" xstyle={styles.finish} onClick={finish}>
                    <Icon icon="check" />
                    {locale().render(t.context("action")`Cooked`)}
                </Button>
            </div>
        </section>
    );
}

/** Write the time a recipe takes. */
function Minutes(properties: { readonly minutes: number }) {
    const locale = useLocale();

    return (
        <span {...style.attrs(text.xs, part.quiet, styles.time)}>
            <Icon icon="clock" size={12} />
            {locale().number(properties.minutes, {
                style: "unit",
                unit: "minute",
                unitDisplay: "short",
            })}
        </span>
    );
}

/** Draw the dinners of the week by day, and offer your recipes on a free one. */
function Week(properties: { readonly recipes: readonly Recipe[] }) {
    // find the recipe of a day
    const demo = useDemo();
    const locale = useLocale();
    const recipeOn = (date: PlainDate) => properties.recipes.find(({ day }) => day === date);

    // plan a recipe for a day
    const plan = (recipe: Recipe, day: PlainDate) => {
        demo().space.recipes.update(recipe.id, { day });
        demo().space.log(
            recipe.id,
            "florian",
            locale().render(t`planned this for ${argument("day")}`, {
                day: locale().plainDate(day, { weekday: "long" }),
            }),
        );
    };

    return (
        <section data-note="week" {...style.attrs(styles.card)}>
            <span {...style.attrs(styles.name)}>
                {locale().render(t.context("title")`This week`)}
            </span>
            <div {...style.attrs(styles.days)}>
                <For each={DAYS}>
                    {(day) => (
                        <div {...style.attrs(styles.day)}>
                            <span {...style.attrs(text.xs, part.quiet, styles.weekday)}>
                                {locale().plainDate(demo().story.date(day), { weekday: "short" })}
                            </span>
                            <Show
                                when={recipeOn(demo().story.date(day))}
                                fallback={
                                    <DropdownMenu>
                                        <DropdownMenuTrigger
                                            render={(attributes) => (
                                                <button
                                                    {...attributes}
                                                    type="button"
                                                    aria-label={locale().render(
                                                        t.context("action")`Plan a dinner`,
                                                    )}
                                                    {...style.attrs(state.focus, styles.free)}
                                                />
                                            )}
                                        >
                                            <Icon icon="plus" size={14} />
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start">
                                            <For
                                                each={properties.recipes.filter(
                                                    (recipe) => recipe.day === null,
                                                )}
                                            >
                                                {(recipe) => (
                                                    <DropdownMenuItem
                                                        onSelect={() =>
                                                            plan(recipe, demo().story.date(day))
                                                        }
                                                    >
                                                        {recipe.title}
                                                    </DropdownMenuItem>
                                                )}
                                            </For>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                }
                            >
                                {(recipe) => (
                                    <button
                                        type="button"
                                        data-dinner={recipe().id}
                                        onClick={() => demo().open(recipe())}
                                        {...style.attrs(text.sm, state.focus, styles.dinner)}
                                    >
                                        <span {...style.attrs(styles.thumb)}>
                                            <DishPicture recipe={recipe()} />
                                        </span>
                                        <span {...style.attrs(part.line)}>{recipe().title}</span>
                                    </button>
                                )}
                            </Show>
                        </div>
                    )}
                </For>
            </div>
        </section>
    );
}

/** Draw a recipe as a card that opens it. */
function RecipeCard(properties: { readonly recipe: Recipe }) {
    const demo = useDemo();

    return (
        <button
            type="button"
            data-object={properties.recipe.id}
            aria-current={demo().opened() === properties.recipe.id ? "true" : undefined}
            onClick={() => demo().open(properties.recipe)}
            {...style.attrs(text.sm, state.focus, styles.recipe)}
        >
            <span {...style.attrs(styles.photo)}>
                <DishPicture recipe={properties.recipe} />
            </span>
            <span {...style.attrs(part.line, styles.title)}>{properties.recipe.title}</span>
            <span {...style.attrs(styles.facts)}>
                <Minutes minutes={properties.recipe.minutes} />
                <Show when={properties.recipe.rating > 0}>
                    <Stars rating={properties.recipe.rating} />
                </Show>
            </span>
        </button>
    );
}

/** The styles of Cookbook. */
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

    // draw tonight's recipe
    head: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        font: "inherit",
        gap: space[3],
        padding: 0,
        textAlign: "start",
    },
    picture: {
        blockSize: "4.5rem",
        borderRadius: radius[4],
        flexShrink: 0,
        inlineSize: "4.5rem",
        overflow: "hidden",
    },
    about: { display: "grid", minInlineSize: 0 },
    name: { fontWeight: weight.semibold },
    time: { alignItems: "center", display: "flex", gap: space[1] },
    people: { alignItems: "center", display: "flex", marginInlineEnd: `calc(-1 * ${space[2]})` },
    count: {
        fontVariantNumeric: "tabular-nums",
        fontWeight: weight.semibold,
        minInlineSize: "1.5rem",
        textAlign: "center",
    },
    needs: { display: "grid", marginInline: `calc(-1 * ${space[2]})` },
    need: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderRadius: radius[3],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        gap: space[2],
        minBlockSize: "1.875rem",
        paddingInline: space[2],
        textAlign: "start",
    },
    ready: (ink: string) => ({ color: ink, flexShrink: 0 }),
    actions: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[2],
        marginBlockStart: "auto",
    },
    shopping: { display: "grid", flexGrow: 1 },
    finish: { flexGrow: 1 },
    shop: { inlineSize: "100%" },

    // draw the week
    days: { display: "grid", flexGrow: 1, gap: space[2], gridAutoRows: "minmax(2.75rem, 1fr)" },
    day: { alignItems: "center", display: "flex", gap: space[3] },
    weekday: { flexShrink: 0, inlineSize: "2.25rem" },
    free: {
        alignItems: "center",
        backgroundColor: "transparent",
        color: color.mutedForeground,
        cursor: "pointer",
        display: "flex",
        justifyContent: "center",
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "dashed",
        borderWidth: 1,
        blockSize: "2.5rem",
        flexGrow: 1,
    },
    dinner: {
        alignItems: "center",
        backgroundColor: color.muted,
        blockSize: "2.5rem",
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        flexGrow: 1,
        gap: space[2],
        minInlineSize: 0,
        overflow: "hidden",
        padding: 0,
        paddingInlineEnd: space[2],
        textAlign: "start",
    },
    thumb: { blockSize: "2.5rem", flexShrink: 0, inlineSize: "2.5rem" },

    // draw the recipes
    shelf: {
        display: "grid",
        gap: space[3],
        gridTemplateColumns: {
            default: "repeat(auto-fill, minmax(8.5rem, 1fr))",
            [windows.narrow]: "repeat(2, minmax(0, 1fr))",
        },
        padding: space[2],
    },
    recipe: {
        backgroundColor: "transparent",
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        padding: 0,
        textAlign: "start",
    },
    photo: {
        aspectRatio: "4 / 3",
        borderRadius: radius[4],
        display: "block",
        marginBlockEnd: space[1],
        overflow: "hidden",
    },
    facts: { alignItems: "center", display: "flex", justifyContent: "space-between" },
    title: { fontWeight: weight.medium },
});
