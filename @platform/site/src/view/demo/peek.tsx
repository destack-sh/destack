import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { Header, HeaderIcon, HeaderTitle } from "@destack/ui/header";
import { Icon } from "@destack/ui/icon";
import { NumberField } from "@destack/ui/number-field";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { ObjectEditor } from "./editor";
import { ObjectShare } from "./share";
import { Stars } from "./stars";
import {
    CATEGORIES,
    type Category,
    CATEGORY_ORDER,
    type Payment,
    PRIORITIES,
    type Priority,
    PRIORITY_ORDER,
    SHELVES,
    type SpaceObject,
    TASK_ORDER,
    TASK_STATES,
    TOPICS,
} from "./object";
import {
    Amount,
    CategoryIcon,
    ContactFace,
    Face,
    iconOf,
    ObjectChip,
    part,
    PriorityIcon,
    Reactions,
    StateIcon,
    TopicIcon,
    TopicTag,
} from "./part";

/** The centimes of a franc. */
const CENTIMES = 100;

/** The milliseconds of an hour. */
const HOUR = 3_600_000;

/** Draw an object of any type: its title, fields, links and activity, and a field to comment. */
export function ObjectPeek(properties: { readonly object: SpaceObject }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <>
            {/* Title and type */}
            <Header>
                <HeaderIcon>
                    <Show
                        when={properties.object.type === "task" && properties.object}
                        fallback={<Icon icon={iconOf(properties.object)} />}
                    >
                        {(task) => <StateIcon state={task().state} />}
                    </Show>
                </HeaderIcon>
                <HeaderTitle data-note="object">{properties.object.title}</HeaderTitle>
                <span {...style.attrs(part.end)}>
                    <Button
                        isIconOnly
                        size="sm"
                        variant="ghost"
                        aria-label={locale().render(t.context("action")`Close`)}
                        onClick={() => demo().close()}
                    >
                        <Icon icon="panel-right" />
                    </Button>
                </span>
            </Header>

            {/* Text, fields, links and activity */}
            <div {...style.attrs(styles.body)}>
                <Show when={properties.object.id} keyed>
                    <ObjectEditor object={properties.object} size="sm" />
                </Show>
                <ObjectFields object={properties.object} />
                <ObjectLinks object={properties.object} />
                <ObjectActivity object={properties.object} />
            </div>
        </>
    );
}

/** Draw the fields an object's type has. */
function ObjectFields(properties: { readonly object: SpaceObject }) {
    // write dates and times in the reader's language
    const demo = useDemo();
    const locale = useLocale();
    const zone = () => demo().story.zone;
    const day = (at: number) =>
        locale().date(at, {
            weekday: "short",
            hour: "numeric",
            minute: "2-digit",
            timeZone: zone(),
        });
    const tracked = (task: string) =>
        demo()
            .space.entries.all()
            .filter((entry) => entry.task === task)
            .reduce((sum, { start, end }) => sum + (end ?? demo().story.now) - start, 0);
    const fields = (): readonly (readonly [label: Message | string, value: JSX.Element])[] => {
        const { object } = properties;
        switch (object.type) {
            case "task":
                return [
                    [t.context("label")`Status`, <TaskStateMenu id={object.id} />],
                    [t.context("label")`Priority`, <PriorityMenu id={object.id} />],
                    [t.context("label")`Assignee`, <AssigneeMenu id={object.id} />],
                    [
                        t.context("label")`Project`,
                        <span {...style.attrs(styles.topic)}>
                            <TopicIcon topic={object.project} />
                            {locale().render(TOPICS[object.project].label)}
                        </span>,
                    ],
                    [
                        t.context("label")`Due`,
                        <span data-due={object.id}>
                            {locale().plainDate(object.due, { month: "short", day: "numeric" })}
                        </span>,
                    ],
                    ...(tracked(object.id) === 0
                        ? []
                        : [
                              [
                                  t.context("label")`Tracked`,
                                  <span data-note="tracked">
                                      {locale().number(tracked(object.id) / HOUR, {
                                          style: "unit",
                                          unit: "hour",
                                          maximumFractionDigits: 1,
                                      })}
                                  </span>,
                              ] as const,
                          ]),
                ];
            case "contact":
                return [
                    [t.context("label")`Role`, object.role],
                    ...(object.address === ""
                        ? []
                        : [[t.context("label")`Email`, object.address] as const]),
                ];
            case "event": {
                const { start, end } = object.span;

                return [
                    [
                        t.context("label")`When`,
                        typeof start === "number" && typeof end === "number"
                            ? `${day(start)} – ${locale().date(end, { hour: "numeric", minute: "2-digit", timeZone: zone() })}`
                            : typeof start === "string"
                              ? locale().plainDate(start, { weekday: "long", day: "numeric" })
                              : "",
                    ],
                ];
            }
            case "entry":
                return [
                    [
                        t.context("label")`Person`,
                        demo().space.contacts.find(object.by)?.title ?? "",
                    ],
                    [
                        t.context("label")`Project`,
                        <span {...style.attrs(styles.topic)}>
                            <TopicIcon topic={object.project} />
                            {locale().render(TOPICS[object.project].label)}
                        </span>,
                    ],
                    [t.context("label")`Start`, day(object.start)],
                    [
                        t.context("label")`End`,
                        object.end === null
                            ? locale().render(t.context("label")`running`)
                            : day(object.end),
                    ],
                ];
            case "workout":
                return object.exercises.map(
                    ({ name, weight: lifted, sets, repetitions }) =>
                        [
                            name,
                            `${lifted === 0 ? "" : `${locale().number(lifted)} kg · `}${String(sets)} × ${String(repetitions)}`,
                        ] as const,
                );
            case "book":
                return [
                    [t.context("label")`Author`, object.author],
                    [t.context("label")`Shelf`, locale().render(SHELVES[object.shelf])],
                    [t.context("label")`Pages`, locale().number(object.pages)],
                    [t.context("label")`Rating`, <BookRating id={object.id} />],
                    ...(object.finished === null
                        ? []
                        : [
                              [
                                  t.context("option")`Finished`,
                                  locale().plainDate(object.finished, {
                                      month: "short",
                                      day: "numeric",
                                  }),
                              ] as const,
                          ]),
                    ...(object.advisor === null
                        ? []
                        : [
                              [
                                  t.context("label")`Recommended by`,
                                  demo().space.contacts.find(object.advisor)?.title ?? "",
                              ] as const,
                          ]),
                ];
            case "payment":
                return [
                    [t.context("label")`Amount`, <AmountField payment={object} />],
                    [t.context("label")`Category`, <CategoryMenu id={object.id} />],
                    [
                        t.context("label")`Day`,
                        locale().plainDate(object.day, { month: "short", day: "numeric" }),
                    ],
                ];
            case "recipe":
                return [
                    [
                        t.context("label")`Time`,
                        locale().number(object.minutes, {
                            style: "unit",
                            unit: "minute",
                            unitDisplay: "short",
                        }),
                    ],
                    [t.context("label")`People`, locale().number(object.people)],
                    [t.context("label")`Rating`, <RecipeRating id={object.id} />],
                    ...(object.cooked === null
                        ? []
                        : [
                              [
                                  t.context("label")`Last cooked`,
                                  locale().plainDate(object.cooked, {
                                      month: "short",
                                      day: "numeric",
                                  }),
                              ] as const,
                          ]),
                    ...(object.day === null
                        ? []
                        : [
                              [
                                  t.context("label")`Planned`,
                                  locale().plainDate(object.day, {
                                      weekday: "short",
                                      month: "short",
                                      day: "numeric",
                                  }),
                              ] as const,
                          ]),
                    ...object.ingredients.map(
                        (ingredient) =>
                            [
                                ingredient.name,
                                <Amount ingredient={ingredient} people={object.people} />,
                            ] as const,
                    ),
                ];
            case "email":
                return [
                    [t.context("label")`From`, object.sender],
                    ...(object.topic === null
                        ? []
                        : [[t.context("label")`Tag`, <TopicTag topic={object.topic} />] as const]),
                ];
            case "page":
            case "canvas":
                return [];
        }
    };

    return (
        <dl {...style.attrs(text.sm, styles.fields)}>
            <For each={fields()}>
                {([label, value]) => (
                    <>
                        <dt {...style.attrs(part.quiet)}>
                            {typeof label === "string" ? label : locale().render(label)}
                        </dt>
                        <dd {...style.attrs(styles.value)}>{value}</dd>
                    </>
                )}
            </For>
        </dl>
    );
}

/** Draw the stars of a book, which rate it. */
function BookRating(properties: { readonly id: string }) {
    // rate the book, and log it
    const demo = useDemo();
    const locale = useLocale();
    const rate = (rating: number) => {
        demo().space.books.update(properties.id, { rating });
        demo().space.log(properties.id, "florian", locale().render(t.context("label")`rated this`));
    };

    return <Stars rating={demo().space.books.find(properties.id)?.rating ?? 0} onRate={rate} />;
}

/** Draw the stars of a recipe, which rate it. */
function RecipeRating(properties: { readonly id: string }) {
    // rate the recipe, and log it
    const demo = useDemo();
    const locale = useLocale();
    const rate = (rating: number) => {
        demo().space.recipes.update(properties.id, { rating });
        demo().space.log(properties.id, "florian", locale().render(t.context("label")`rated this`));
    };

    return <Stars rating={demo().space.recipes.find(properties.id)?.rating ?? 0} onRate={rate} />;
}

/** Draw the amount of a payment as a field that changes it. */
function AmountField(properties: { readonly payment: Payment }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <NumberField
            aria-label={locale().render(t.context("label")`Amount`)}
            value={properties.payment.amount / CENTIMES}
            min={0}
            format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}
            onValueChange={(amount) =>
                demo().space.payments.update(properties.payment.id, {
                    amount: Math.round((amount ?? 0) * CENTIMES),
                })
            }
        />
    );
}

/** Draw a task's state as a menu of the others. */
function TaskStateMenu(properties: { readonly id: string }) {
    // move the task, and log the move
    const demo = useDemo();
    const locale = useLocale();
    const task = () => demo().space.tasks.find(properties.id);

    return (
        <Show when={task()}>
            {(shown) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                data-note="status"
                                size="sm"
                                variant="ghost"
                                xstyle={styles.pick}
                            />
                        )}
                    >
                        <StateIcon state={shown().state} />
                        {locale().render(TASK_STATES[shown().state].label)}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <For each={TASK_ORDER}>
                            {(each) => (
                                <DropdownMenuItem
                                    onSelect={() => {
                                        const name = locale().render(TASK_STATES[each].label);
                                        demo().space.move(
                                            properties.id,
                                            "florian",
                                            each,
                                            locale().render(t`moved this to ${name}`),
                                        );
                                    }}
                                >
                                    <StateIcon state={each} />
                                    {locale().render(TASK_STATES[each].label)}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** Draw a task's priority as a menu of the others. */
function PriorityMenu(properties: { readonly id: string }) {
    // change the priority, and log the change
    const demo = useDemo();
    const locale = useLocale();
    const task = () => demo().space.tasks.find(properties.id);
    const choose = (priority: Priority) => {
        const name = locale().render(PRIORITIES[priority].label);
        demo().space.tasks.update(properties.id, { priority });
        demo().space.log(
            properties.id,
            "florian",
            locale().render(t`changed the priority to ${name}`),
        );
    };

    return (
        <Show when={task()}>
            {(shown) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                data-note="priority"
                                size="sm"
                                variant="ghost"
                                xstyle={styles.pick}
                            />
                        )}
                    >
                        <PriorityIcon priority={shown().priority} />
                        {locale().render(PRIORITIES[shown().priority].label)}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <For each={PRIORITY_ORDER}>
                            {(each) => (
                                <DropdownMenuItem onSelect={() => choose(each)}>
                                    <PriorityIcon priority={each} />
                                    {locale().render(PRIORITIES[each].label)}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** Draw a payment's category as a menu of the others. */
function CategoryMenu(properties: { readonly id: string }) {
    // change the category, and log the change
    const demo = useDemo();
    const locale = useLocale();
    const payment = () => demo().space.payments.find(properties.id);
    const choose = (category: Category) => {
        const name = locale().render(CATEGORIES[category].label);
        demo().space.payments.update(properties.id, { category });
        demo().space.log(properties.id, "florian", locale().render(t`moved this to ${name}`));
    };

    return (
        <Show when={payment()}>
            {(shown) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                data-note="category"
                                size="sm"
                                variant="ghost"
                                xstyle={styles.pick}
                            />
                        )}
                    >
                        <CategoryIcon category={shown().category} />
                        {locale().render(CATEGORIES[shown().category].label)}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <For each={CATEGORY_ORDER}>
                            {(each) => (
                                <DropdownMenuItem onSelect={() => choose(each)}>
                                    <CategoryIcon category={each} />
                                    {locale().render(CATEGORIES[each].label)}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** Draw a task's assignee as a menu of the people and agents. */
function AssigneeMenu(properties: { readonly id: string }) {
    // read the task's assignee
    const demo = useDemo();
    const locale = useLocale();
    const contact = () => {
        const task = demo().space.tasks.find(properties.id);

        return task === undefined ? undefined : demo().space.contacts.find(task.assignee);
    };

    return (
        <Show when={contact()}>
            {(shown) => (
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                data-note="assignee"
                                size="sm"
                                variant="ghost"
                                xstyle={styles.pick}
                            />
                        )}
                    >
                        <Face contact={shown()} />
                        {shown().title}
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <For
                            each={demo()
                                .space.contacts.all()
                                .filter(({ kind }) => kind !== "company")}
                        >
                            {(each) => (
                                <DropdownMenuItem
                                    onSelect={() => {
                                        demo().space.tasks.update(properties.id, {
                                            assignee: each.id,
                                        });
                                        demo().space.log(
                                            properties.id,
                                            "florian",
                                            locale().render(t`assigned this to ${each.title}`),
                                        );
                                    }}
                                >
                                    <Face contact={each} />
                                    {each.title}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </Show>
    );
}

/** Draw what an object is linked to, with a menu of more to link. */
function ObjectLinks(properties: { readonly object: SpaceObject }) {
    // offer the objects that are not linked yet, emails aside
    const demo = useDemo();
    const locale = useLocale();
    const linked = () => demo().space.linked(properties.object.id);
    const others = () => {
        const taken = new Set([properties.object.id, ...linked().map(({ id }) => id)]);

        return demo()
            .space.objects()
            .filter(({ id, type }) => !taken.has(id) && type !== "email");
    };

    return (
        <section data-note="links" {...style.attrs(text.sm, styles.section)}>
            <div {...style.attrs(styles.heading)}>
                <span>{locale().render(t.context("title")`Linked`)}</span>
                <DropdownMenu>
                    <DropdownMenuTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                aria-label={locale().render(t.context("action")`Link an object`)}
                            />
                        )}
                    >
                        <Icon icon="plus" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <For each={others()}>
                            {(other) => (
                                <DropdownMenuItem
                                    onSelect={() => {
                                        demo().space.link(properties.object.id, other.id);
                                        demo().space.log(
                                            properties.object.id,
                                            "florian",
                                            locale().render(t`linked ${other.title}`),
                                        );
                                    }}
                                >
                                    <DropdownMenuMedia>
                                        <Icon icon={iconOf(other)} />
                                    </DropdownMenuMedia>
                                    {other.title}
                                </DropdownMenuItem>
                            )}
                        </For>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            <For each={linked()}>
                {(other) => (
                    <div>
                        <ObjectChip object={other} />
                    </div>
                )}
            </For>
        </section>
    );
}

/** Draw an object's activity, and a field to comment. */
function ObjectActivity(properties: { readonly object: SpaceObject }) {
    // read the lines about the object
    const demo = useDemo();
    const locale = useLocale();
    const lines = () =>
        demo()
            .space.changes.all()
            .filter(({ object }) => object === properties.object.id);

    // comment on the object
    const [draft, setDraft] = createSignal("");
    const send = () => {
        const written = draft().trim();
        if (written !== "") {
            demo().space.log(properties.object.id, "florian", written, "commented");
            setDraft("");
        }
    };
    const label = () => locale().render(t`Add a comment`);

    return (
        <section data-note="activity" {...style.attrs(text.sm, styles.section)}>
            {/* Lines */}
            <span>{locale().render(t.context("title")`Activity`)}</span>
            <For each={lines()}>
                {(line) => (
                    <div
                        data-comment={line.act === "commented" ? "" : undefined}
                        {...style.attrs(styles.change)}
                    >
                        <ContactFace id={line.by} />
                        <span>
                            <b {...style.attrs(styles.author)}>
                                {demo().space.contacts.find(line.by)?.title}
                            </b>{" "}
                            <span {...style.attrs(line.act !== "commented" && part.quiet)}>
                                {line.text}
                            </span>
                            <Reactions reactions={line.reactions} />
                        </span>
                    </div>
                )}
            </For>

            {/* Field */}
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    send();
                }}
                {...style.attrs(styles.form)}
            >
                <input
                    value={draft()}
                    aria-label={label()}
                    placeholder={label()}
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    {...style.attrs(text.sm, state.focus, styles.input)}
                />
                <Button type="submit" isIconOnly size="sm" variant="ghost" aria-label={label()}>
                    <Icon icon="arrow-up" />
                </Button>
            </form>
        </section>
    );
}

/** Draw the buttons to follow an object and to share it, the same for every type. */
export function ObjectFollowing(properties: { readonly id: string }) {
    // follow it at first
    const locale = useLocale();
    const [isFollowed, setFollowed] = createSignal(true);

    return (
        <span data-note="following" {...style.attrs(styles.following)}>
            {/* Follow */}
            <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-pressed={isFollowed() ? "true" : "false"}
                aria-label={locale().render(
                    isFollowed() ? t.context("action")`Unfollow` : t.context("action")`Follow`,
                )}
                onClick={() => void setFollowed((is) => !is)}
            >
                <Icon icon={isFollowed() ? "bell-ring" : "bell"} />
            </Button>

            {/* Share */}
            <ObjectShare id={properties.id} />
        </span>
    );
}

/** The styles of an open object. */
const styles = style.create({
    body: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[4],
        minHeight: 0,
        overflowY: "auto",
        padding: space[3],
    },
    following: { alignItems: "center", display: "flex", gap: space[1] },
    fields: {
        alignItems: "center",
        columnGap: space[4],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        margin: 0,
        rowGap: space[1],
    },
    value: {
        margin: 0,
        minBlockSize: "1.625rem",
        alignContent: "center",
        overflowWrap: "anywhere",
    },
    // align a menu's button with the plain values
    pick: { marginInlineStart: `calc(-1 * ${space[2]})`, paddingInline: space[2] },
    topic: { alignItems: "center", display: "flex", gap: space[2] },
    section: { display: "grid", gap: space[2], gridTemplateColumns: "minmax(0, 1fr)" },
    heading: {
        alignItems: "center",
        display: "flex",
        justifyContent: "space-between",
    },
    change: {
        columnGap: space[2],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
    },
    author: { fontWeight: weight.semibold },
    form: {
        alignItems: "center",
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "flex",
        paddingInlineEnd: space[1],
    },
    input: {
        backgroundColor: "transparent",
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        flexGrow: 1,
        minWidth: 0,
        padding: space[2],
    },
});
