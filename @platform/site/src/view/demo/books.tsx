import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { For, Show, useLocale } from "@destack/view";
import { Cover } from "./cover";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { type Book, SHELVES } from "./object";
import { part, RowGroup, RowList } from "./part";
import { Stars } from "./stars";

/** The pages a click on the reading progress adds. */
const STEP = 25;

/** The shelves below the books you read. */
const STANDING = ["next", "finished"] as const;

/** The views of your books. */
const VIEWS: readonly AppView[] = [
    { name: "shelf", icon: "book-open", title: t.context("title")`Shelf` },
    { name: "reading", icon: "bookmark", title: SHELVES.reading },
    { name: "next", icon: "clock", title: SHELVES.next },
    { name: "finished", icon: "circle-check", title: SHELVES.finished },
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
            id: store.newId(),
            title: locale().render(t.context("title")`New book`),
            author: "",
            shelf: "next",
            rating: 0,
            cover: "green",
            art: "leaf",
            page: 0,
            pages: 200,
        };
        store.books.add(book);
        store.log(book.id, "florian", locale().render(t.context("label")`created this`));
        demo().open(book);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`Add book`, run: create }}
            types={["book"]}
        >
            <RowList>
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
                                            <BookButton book={book()} />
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
                        {locale().render(t`page ${argument("page")} of ${argument("pages")}`, {
                            page: String(properties.book.page),
                            pages: String(properties.book.pages),
                        })}
                    </span>
                    <Button size="sm" variant="secondary" data-note="read" onClick={read}>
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
