import { argument, type Message, t } from "@destack/locale";
import { PlainDate } from "@destack/schema";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { For, Show, useLocale } from "@destack/view";
import { Cover } from "./cover";
import { palette } from "../palette.stylex";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { type Book, SHELVES } from "./object";
import { ContactFace, part, RowGroup, RowList } from "./part";
import { Stars } from "./stars";

/** The pages a click on the reading progress adds. */
const STEP = 25;

/** The minutes a page takes, about 250 words at an easy pace. */
const PAGE_MINUTES = 1.5;

/** The books you want to read a year, an example goal. */
const GOAL = 10;

/** The months of a year. */
const MONTHS = Array.from({ length: 12 }, (_, month) => month + 1);

/** The shelves below the books you read. */
const STANDING = ["next", "finished"] as const;

/** The views of your books. */
const VIEWS: readonly AppView[] = [
    { name: "shelf", icon: "book-open", title: t.context("title")`Shelf` },
    { name: "reading", icon: "bookmark", title: SHELVES.reading },
    { name: "next", icon: "clock", title: SHELVES.next },
    { name: "finished", icon: "circle-check", title: SHELVES.finished },
    { name: "year", icon: "chart-column", title: t.context("title")`Your year` },
];

/** Draw Books: how far you are in the books you read, over the shelves of the others. */
export function Books() {
    // read the books of a shelf
    const demo = useDemo();
    const locale = useLocale();
    const booksOn = (shelf: Book["shelf"]) =>
        demo()
            .space.books.all()
            .filter((book) => book.shelf === shelf);

    // show every shelf, or the one of the view
    const isShown = (shelf: Book["shelf"]) => {
        const view = demo().view() ?? "shelf";

        return view === "shelf" || view === shelf;
    };

    // put a new book on the shelf of those to read
    const create = () => {
        // fill the book
        const { space: store } = demo();
        const book: Book = {
            type: "book",
            body: bufferOf(""),
            id: store.newId(),
            title: locale().render(t.context("title")`New book`),
            author: "",
            shelf: "next",
            rating: 0,
            cover: "green",
            art: "leaf",
            page: 0,
            pages: 200,
            finished: null,
            advisor: null,
        };
        store.books.add(book);
        store.log(book.id, "florian", locale().render(t.context("label")`created this`), "created");
        demo().open(book);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`Add book`, run: create }}
            types={["book"]}
        >
            <RowList>
                {/* Year */}
                <Show when={(demo().view() ?? "shelf") === "shelf"}>
                    <Challenge books={booksOn("finished")} />
                </Show>
                <Show when={demo().view() === "year"}>
                    <Year books={booksOn("finished")} />
                </Show>

                {/* Reading */}
                <Show when={isShown("reading")}>
                    <RowGroup count={booksOn("reading").length}>
                        {locale().render(SHELVES.reading)}
                    </RowGroup>
                    <div {...style.attrs(styles.reading)}>
                        <For each={booksOn("reading")} keyed={({ id }) => id}>
                            {(book) => <Reading book={book()} />}
                        </For>
                    </div>
                </Show>

                {/* Shelves */}
                <For each={STANDING}>
                    {(shelf) => (
                        <Show when={isShown(shelf) && booksOn(shelf).length > 0}>
                            <RowGroup count={booksOn(shelf).length}>
                                {locale().render(SHELVES[shelf])}
                            </RowGroup>
                            <div {...style.attrs(styles.shelf)}>
                                <For each={booksOn(shelf)} keyed={({ id }) => id}>
                                    {(book) => (
                                        <div {...style.attrs(styles.place)}>
                                            <span {...style.attrs(styles.stand)}>
                                                <BookButton book={book()} />
                                                <Show when={book().advisor}>
                                                    {(advisor) => <Advisor id={advisor()} />}
                                                </Show>
                                            </span>
                                            <span
                                                {...style.attrs(styles.board(swatches.brown.seed))}
                                            />
                                            <Show when={book().rating > 0}>
                                                <Stars rating={book().rating} />
                                            </Show>
                                        </div>
                                    )}
                                </For>
                            </div>
                        </Show>
                    )}
                </For>
            </RowList>
        </AppFrame>
    );
}

/** Draw how many books you finished of those you want to this year, as spines on a board. */
function Challenge(properties: { readonly books: readonly Book[] }) {
    // stand the books in the order you finished them, then the places left
    const demo = useDemo();
    const locale = useLocale();
    const books = () => properties.books.toSorted(byFinished);
    const left = () => Array.from({ length: Math.max(0, GOAL - books().length) }, (_, at) => at);

    return (
        <button
            type="button"
            onClick={() => demo().show("Books", "year")}
            {...style.attrs(state.focus, styles.challenge)}
        >
            <span {...style.attrs(styles.count)}>
                <span {...style.attrs(styles.figure)}>
                    {locale().render(t`${argument("count")} of ${argument("goal")}`, {
                        count: String(books().length),
                        goal: String(GOAL),
                    })}
                </span>
                <span {...style.attrs(text.xs, part.quiet)}>
                    {locale().render(t`books this year`)}
                </span>
            </span>
            <span aria-hidden="true" {...style.attrs(styles.spines(swatches.brown.seed))}>
                <For each={books()}>
                    {(book) => (
                        <span
                            {...style.attrs(
                                styles.spine(
                                    `${String(spineOf(book))}rem`,
                                    swatches[book.cover].seed,
                                ),
                            )}
                        />
                    )}
                </For>
                <For each={left()}>{() => <span {...style.attrs(styles.gap)} />}</For>
            </span>
        </button>
    );
}

/** Draw your year: its numbers, and the covers of each month's books stacked. */
function Year(properties: { readonly books: readonly Book[] }) {
    // read the books of a month
    const demo = useDemo();
    const locale = useLocale();
    const booksIn = (month: number) =>
        properties.books
            .filter(({ finished }) => finished !== null && Number(finished.slice(5, 7)) === month)
            .toSorted(byFinished);
    const pages = () => properties.books.reduce((sum, book) => sum + book.pages, 0);
    const rated = () => properties.books.filter(({ rating }) => rating > 0);
    const rating = () =>
        rated().reduce((sum, book) => sum + book.rating, 0) / Math.max(1, rated().length);
    const monthOf = (month: number) =>
        locale().plainDate(
            PlainDate.parse(
                `${demo().story.monday.slice(0, 4)}-${String(month).padStart(2, "0")}-01`,
            ),
            { month: "narrow" },
        );
    const figures = (): readonly (readonly [value: string, label: Message])[] => [
        [locale().number(properties.books.length), t.context("label")`books`],
        [locale().number(pages()), t.context("label")`pages`],
        [
            locale().number(rating(), { maximumFractionDigits: 1 }),
            t.context("label")`stars on average`,
        ],
    ];

    return (
        <>
            {/* Numbers */}
            <div {...style.attrs(styles.figures)}>
                <For each={figures()}>
                    {([value, label]) => (
                        <span {...style.attrs(styles.count)}>
                            <span {...style.attrs(styles.figure)}>{value}</span>
                            <span {...style.attrs(text.xs, part.quiet)}>
                                {locale().render(label)}
                            </span>
                        </span>
                    )}
                </For>
            </div>

            {/* Months */}
            <div {...style.attrs(styles.months)}>
                <For each={MONTHS}>
                    {(month) => (
                        <span {...style.attrs(text.xs, part.quiet, styles.month)}>
                            <For each={booksIn(month)} keyed={({ id }) => id}>
                                {(book) => <BookButton book={book()} />}
                            </For>
                            <span {...style.attrs(styles.initial)}>{monthOf(month)}</span>
                        </span>
                    )}
                </For>
            </div>

            {/* Favorites */}
            <RowGroup count={properties.books.filter(({ rating: stars }) => stars === 5).length}>
                {locale().render(t.context("title")`Your favorites`)}
            </RowGroup>
            <div {...style.attrs(styles.shelf)}>
                <For
                    each={properties.books.filter(({ rating: stars }) => stars === 5)}
                    keyed={({ id }) => id}
                >
                    {(book) => (
                        <div {...style.attrs(styles.place)}>
                            <BookButton book={book()} />
                            <span {...style.attrs(styles.board(swatches.brown.seed))} />
                        </div>
                    )}
                </For>
            </div>
        </>
    );
}

/** Draw who recommended a book, on the corner of its cover. */
function Advisor(properties: { readonly id: string }) {
    const demo = useDemo();
    const locale = useLocale();

    return (
        <span
            title={locale().render(t`recommended by ${argument("name")}`, {
                name: demo().space.contacts.find(properties.id)?.title ?? "",
            })}
            {...style.attrs(styles.advisor)}
        >
            <span data-note="advisor" {...style.attrs(styles.face)}>
                <ContactFace id={properties.id} />
            </span>
        </span>
    );
}

/** Compare two books by the day you finished them. */
function byFinished(one: Book, other: Book): number {
    return (one.finished ?? "").localeCompare(other.finished ?? "");
}

/** Measure the width of a book's spine by its pages, in rem. */
function spineOf({ pages }: Book): number {
    return 0.5 + Math.min(1, pages / 800);
}

/** Draw a book you read: its cover, how far you are, and a button to go on. */
function Reading(properties: { readonly book: Book }) {
    // turn pages, and finish the book on its last one
    const demo = useDemo();
    const locale = useLocale();
    const read = () => {
        // count the pages
        const { id, page, pages } = properties.book;
        const next = Math.min(page + STEP, pages);
        const isFinished = next === pages;
        demo().space.books.update(id, {
            page: next,
            finished: isFinished ? demo().story.date(0) : null,
            shelf: isFinished ? "finished" : "reading",
        });

        // log what you read
        demo().space.log(
            id,
            "florian",
            isFinished
                ? locale().render(t.context("label")`finished this`)
                : locale().render(t`read to page ${argument("page")}`, { page: String(next) }),
        );
    };

    return (
        <div {...style.attrs(styles.open)}>
            <span {...style.attrs(styles.small)}>
                <BookButton book={properties.book} />
            </span>
            <span {...style.attrs(styles.about)}>
                <span {...style.attrs(styles.name)}>{properties.book.title}</span>
                <span {...style.attrs(text.xs, part.quiet)}>{properties.book.author}</span>
                <span {...style.attrs(styles.track)}>
                    <span
                        {...style.attrs(
                            styles.progress(
                                `${String((100 * properties.book.page) / properties.book.pages)}%`,
                                swatches[properties.book.cover].seed,
                            ),
                        )}
                    />
                </span>
                <span {...style.attrs(styles.foot)}>
                    <span {...style.attrs(text.xs, part.quiet, part.grow)}>
                        {locale().render(t`${argument("share")} · ${argument("time")} left`, {
                            share: locale().number(properties.book.page / properties.book.pages, {
                                style: "percent",
                            }),
                            time: locale().number(
                                Math.ceil(
                                    ((properties.book.pages - properties.book.page) *
                                        PAGE_MINUTES) /
                                        60,
                                ),
                                { style: "unit", unit: "hour", unitDisplay: "short" },
                            ),
                        })}
                    </span>
                    <Button
                        size="sm"
                        variant="secondary"
                        aria-label={locale().render(t`read ${argument("count")} pages`, {
                            count: String(STEP),
                        })}
                        onClick={read}
                    >
                        {`+${String(STEP)}`}
                    </Button>
                </span>
            </span>
        </div>
    );
}

/** Draw the cover of a book as a button that opens it. */
function BookButton(properties: { readonly book: Book }) {
    const demo = useDemo();

    return (
        <button
            type="button"
            data-object={properties.book.id}
            aria-label={properties.book.title}
            onClick={() => demo().open(properties.book)}
            {...style.attrs(state.focus, styles.book)}
        >
            <Cover book={properties.book} />
        </button>
    );
}

/** The styles of Books. */
const styles = style.create({
    // stand the spines of the year on their board
    challenge: {
        alignItems: "end",
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        font: "inherit",
        gap: space[5],
        inlineSize: "100%",
        justifyContent: "space-between",
        paddingBlock: space[3],
        paddingInline: space[2],
        textAlign: "start",
    },
    count: { display: "grid" },
    figure: { fontSize: "1.5rem", fontWeight: weight.semibold, lineHeight: 1.2 },
    spines: (edge: string) => ({
        alignItems: "end",
        borderBlockEndColor: edge,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: 4,
        display: "flex",
        gap: 2,
        paddingInline: space[2],
    }),
    spine: (inlineSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize: `calc(2rem + ${inlineSize})`,
        borderStartEndRadius: 2,
        borderStartStartRadius: 2,
        boxShadow: `inset 0 6px 0 color-mix(in srgb, ${palette.ink} 18%, transparent), inset 0 -6px 0 color-mix(in srgb, ${palette.ink} 18%, transparent)`,
        inlineSize,
    }),
    gap: {
        blockSize: "2.5rem",
        borderColor: color.border,
        borderStartEndRadius: 2,
        borderStartStartRadius: 2,
        borderStyle: "dashed",
        borderWidth: 1.5,
        boxSizing: "border-box",
        inlineSize: "0.875rem",
    },

    // draw the year
    figures: { display: "flex", gap: space[6], paddingBlock: space[3], paddingInline: space[2] },
    months: {
        alignItems: "end",
        display: "grid",
        gap: space[1],
        gridTemplateColumns: "repeat(12, minmax(0, 1fr))",
        minBlockSize: "7rem",
        paddingInline: space[2],
    },
    month: { display: "grid", gap: space[1], justifyItems: "center" },
    initial: {
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: 1,
        inlineSize: "100%",
        paddingBlockStart: space[1],
        textAlign: "center",
    },
    stand: { display: "grid", inlineSize: "min(100%, 5.75rem)", position: "relative" },
    face: { display: "block" },
    advisor: { insetBlockStart: -6, insetInlineEnd: -8, position: "absolute" },
    reading: {
        display: "grid",
        gap: space[3],
        gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
        paddingBlock: space[2],
    },
    open: {
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: 1,
        display: "flex",
        gap: space[4],
        padding: space[3],
    },
    small: { flexShrink: 0, inlineSize: "5.5rem" },
    about: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[1],
        minInlineSize: 0,
    },
    name: { fontWeight: weight.semibold },
    track: {
        backgroundColor: color.muted,
        blockSize: "0.375rem",
        borderRadius: radius[2],
        display: "block",
        marginBlockStart: "auto",
        overflow: "hidden",
    },
    progress: (inlineSize: string, backgroundColor: string) => ({
        backgroundColor,
        blockSize: "100%",
        display: "block",
        inlineSize,
    }),
    foot: { alignItems: "center", display: "flex", gap: space[2] },
    shelf: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(7rem, 1fr))",
        paddingBlock: space[2],
        rowGap: space[4],
    },
    // join the boards of the places into one shelf
    place: { alignContent: "end", display: "grid", justifyItems: "center" },
    board: (backgroundColor: string) => ({
        backgroundColor,
        blockSize: "0.5rem",
        inlineSize: "100%",
        marginBlockEnd: space[2],
    }),
    book: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "block",
        inlineSize: "min(100%, 5.75rem)",
        padding: 0,
    },
});
