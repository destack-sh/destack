import { principal } from "@destack/access";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { defineObject, field, nested, orderable } from "@destack/object";
import { ViewDescription } from "@destack/package/manifest";
import { Digest, present, schema } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { space } from "@destack/theme/tokens.stylex";
import { destackTheme } from "@destack/theme/declare";
import {
    ActionHost,
    ActionRegistry,
    createSignal,
    flush,
    IconSpriteDocument,
    type JSX,
    onCleanup,
    type QueryStatus,
    useActions,
    ViewMount,
} from "@destack/view";
import { defineRoute, defineView, ViewContext } from "@destack/view/declare";
import { renderView, testBrowser } from "@destack/view/test";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { FrameContext } from "../frame/context.ts";
import { ObjectTree } from "./tree.tsx";

/** The scope the pages live in. */
const SCOPE = "wiki-1";

/** The pixels a level of depth indents by in the test's layout. */
const INDENT = 16;

/** A wiki holding pages. */
const wiki = defineObject({
    name: "wiki",
    plural: "wikis",
    title: t`${plural(argument("count"), { one: "wiki", other: "wikis" })}`,
    scope: Scope.universe.id,
    fields: {},
    container: "scope",
});

/** A page, nested under another page and placed among its siblings. */
const page = defineObject({
    name: "page",
    plural: "pages",
    icon: "file-text",
    title: t`${plural(argument("count"), { one: "page", other: "pages" })}`,
    scope: wiki,
    fields: {
        /** The page's title. */
        title: field.string(schema.string()).labeled(t.context("label")`title`),
    },
    traits: [
        nested({ in: "self", optional: true, delete: "trash", add: "write", move: "write" }),
        orderable(),
    ],
});

/** A page as the tree reads it. */
type Page = {
    /** The page's identifier. */
    readonly id: string;
    /** The wiki's scope. */
    readonly scope: string;
    /** What the page is called. */
    readonly title: string;
    /** The page it nests under, null at the top. */
    readonly parent: ObjectReference | null;
};

/** The guide's identifier. */
const GUIDE = "page-01996ab0-0000-7000-8000-000000000001";

/** The identifier of the setup inside the guide. */
const SETUP = "page-01996ab0-0000-7000-8000-000000000002";

/** The identifier of a second page inside the guide. */
const INSTALL = "page-01996ab0-0000-7000-8000-000000000005";

/** The wiki's pages: a guide with its setup, the changelog, then the questions. */
const PAGES: readonly Page[] = [
    { id: GUIDE, scope: SCOPE, title: "Guide", parent: null },
    {
        id: SETUP,
        scope: SCOPE,
        title: "Setup",
        parent: page.reference(SCOPE, GUIDE),
    },
    {
        id: "page-01996ab0-0000-7000-8000-000000000003",
        scope: SCOPE,
        title: "Changelog",
        parent: null,
    },
    { id: "page-01996ab0-0000-7000-8000-000000000004", scope: SCOPE, title: "FAQ", parent: null },
];

/** The wiki's view: its pages listed, and one page shown. */
const view = defineView({
    name: "wiki",
    title: t.context("title")`Wiki`,
    objects: [page],
    routes: [
        defineRoute("/pages", {
            collection: page,
            component: async () => ({ default: () => null }),
        }),
        defineRoute("/pages/:page", {
            parameters: { page },
            component: async () => ({ default: () => null }),
        }),
    ],
    component: async () => ({ default: () => null }),
});

/** Refuse a call the tree never makes. */
function refuse(): never {
    throw new TypeError("the tree makes no such call");
}

/** Render the pages' tree in the wiki's view, moving each page where the type's move places it. */
function renderTree(shown: () => JSX.Element = Tree): HTMLElement {
    // lay every element out a row high, the indent probe an indent wide
    const measure = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect");
    Element.prototype.getBoundingClientRect = function (this: Element) {
        const isIndent = this instanceof HTMLElement && this.style.width === space[4];

        return new DOMRect(0, 0, isIndent ? INDENT : 200, 28);
    };
    onTestFinished(() => {
        if (measure !== undefined) {
            Object.defineProperty(Element.prototype, "getBoundingClientRect", measure);
        }
    });

    // mount the view at its list of pages
    const tab = testBrowser();
    const root = ViewDescription.root(view.name, view);
    tab.navigation.assign(new URL(`${root}/pages`, tab.navigation.currentEntry.url).href);
    const element = document.createElement("main");
    document.body.append(element);
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    onTestFinished(() => element.remove());
    actions.attach(
        {
            open: ActionHost.closed,
            clients: new Map(),
            scope: SCOPE,
            person: principal.user.reference(
                Scope.universe.id,
                "user-01996ab0-0000-7000-8000-000000000003",
            ),
            installation: "installation-1",
        },
        attaching.signal,
    );
    onTestFinished(
        renderView(shown, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.of({
                context: ViewContext.parse({
                    installation: {
                        id: "installation-01996ab0-0000-7000-8000-000000000003",
                        name: "home",
                    },
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: view.name,
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    link: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    root,
                    universe: "https://destack.app",
                    pages: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: principal.anonymous.reference(Scope.universe.id, "anonymous"),
                }),
                clients: () => new Map(),
                signal: new AbortController().signal,
                open: refuse,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );
    flush();

    return element;
}

/** Render the tree, moving a page under its new parent after the sibling given, else first. */
function Tree(): JSX.Element {
    // keep the pages in their order
    const [rows, setRows] = createSignal<readonly Page[]>(PAGES);
    const actions = useActions();
    onCleanup(
        actions.handle(page.action("move"), {
            run: ({ values }) => {
                // read the page, the sibling before it and its parent
                const [target] = schema.array(ObjectReference).parse(values["id"]);
                const after = schema.string().nullable().parse(values["after"]);
                const moved = rows().find((each) => each.id === target?.id);
                if (moved === undefined) {
                    throw new TypeError(`page '${String(target?.id)}' is missing`);
                }
                const parent =
                    values["parent"] === undefined
                        ? moved.parent
                        : ObjectReference.nullable().parse(values["parent"]);

                // place it after the sibling, else before the parent's first child
                const others = rows().filter((each) => each.id !== moved.id);
                const first = others.find((each) => each.parent?.id === parent?.id);
                const anchor = after ?? first?.id;
                const at = others.findIndex((each) => each.id === anchor);
                const index = at === -1 ? others.length : after === null ? at : at + 1;
                setRows(others.toSpliced(index, 0, { ...moved, parent }));
            },
        }),
    );

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <FrameContext value={view}>
                <ObjectTree
                    type={page}
                    isOpening={false}
                    rows={rows()}
                    status="complete"
                    order="ascending"
                    toggle="hover"
                    creation={page.creation()}
                    current={undefined}
                    onPick={refuse}
                />
            </FrameContext>
        </ObjectNavigationContext>
    );
}

/** Read the shown rows as their titles, indented by their level. */
function rowsOf(element: HTMLElement): string[] {
    return [...element.querySelectorAll<HTMLElement>("[role=treeitem]")]
        .filter((item) => item.closest("[hidden]") === null)
        .map((item) => {
            const level = Number(item.getAttribute("aria-level"));
            const title = item.querySelector("[data-slot=tree-item-title]")?.textContent ?? "";

            return `${"  ".repeat(level - 1)}${title}`;
        });
}

/** Press a key on a row. */
function press(element: HTMLElement, title: string, event: KeyboardEventInit): void {
    // find the row by its title and press the key on it
    const item = [...element.querySelectorAll<HTMLElement>("[role=treeitem]")].find(
        (each) => each.querySelector("[data-slot=tree-item-title]")?.textContent === title,
    );
    if (item === undefined) {
        throw new TypeError(`row '${title}' is missing`);
    }
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...event }));
    flush();
}

test("nest and outdent a row by the move keys", () => {
    // nest the questions under the changelog, then take them out again
    const element = renderTree();
    const start = rowsOf(element);
    press(element, "FAQ", { key: "ArrowRight", ctrlKey: true, shiftKey: true });
    const indented = rowsOf(element);
    press(element, "FAQ", { key: "ArrowLeft", ctrlKey: true, shiftKey: true });

    expect({ start, indented, outdented: rowsOf(element) }).toEqual({
        start: ["Guide", "Changelog", "FAQ"],
        // the changelog opens to show the questions under it
        indented: ["Guide", "Changelog", "  FAQ"],
        outdented: ["Guide", "Changelog", "FAQ"],
    });
});

test("move a row up past the row before", async () => {
    // move the changelog above the guide, which keeps its setup folded inside
    const element = renderTree();
    press(element, "Changelog", { key: "ArrowUp", ctrlKey: true, shiftKey: true });

    await vi.waitFor(() => {
        flush();
        expect(rowsOf(element)).toEqual(["Changelog", "Guide", "FAQ"]);
    });
});

test("move a row beside another tree", async () => {
    // move the changelog above the guide, with a tree of one other page below
    const home: Page = { id: INSTALL, scope: SCOPE, title: "Home", parent: null };
    const element = renderTree(() => (
        <>
            <Tree />
            <FrameContext value={view}>
                <ObjectTree
                    type={page}
                    isOpening={false}
                    rows={[home]}
                    status="complete"
                    order="ascending"
                    toggle="hover"
                    creation={undefined}
                    current={undefined}
                    onPick={refuse}
                />
            </FrameContext>
        </>
    ));
    press(element, "Changelog", { key: "ArrowUp", ctrlKey: true, shiftKey: true });

    await vi.waitFor(() => {
        flush();
        expect(rowsOf(element)).toEqual(["Changelog", "Guide", "FAQ", "Home"]);
    });
});

test("lift a row, carry it in, and drop it", () => {
    // lift the questions with Space, step a level in, and drop with Space
    const element = renderTree();
    press(element, "FAQ", { key: " " });
    press(element, "FAQ", { key: "ArrowRight" });
    press(element, "FAQ", { key: " " });

    expect(rowsOf(element)).toEqual(["Guide", "Changelog", "  FAQ"]);
});

test("open the rows above each row shown, leaving them as a person folds them", () => {
    // outline the pages with a second one in the guide, as the test selects and rewrites them
    const install: Page = {
        id: INSTALL,
        scope: SCOPE,
        title: "Install",
        parent: page.reference(SCOPE, GUIDE),
    };
    let select: (id: string) => void = refuse;
    let rewrite: () => void = refuse;
    const element = renderTree(() => {
        const [rows, setRows] = createSignal<readonly Page[]>([...PAGES, install]);
        const [current, setCurrent] = createSignal<string>();
        select = (id) => void setCurrent(id);
        rewrite = () => void setRows((all) => all.map((each) => ({ ...each })));

        return (
            <FrameContext value={view}>
                <ObjectTree
                    type={page}
                    isOpening={false}
                    rows={rows()}
                    status="complete"
                    order="ascending"
                    toggle="always"
                    creation={undefined}
                    current={current()}
                    onPick={refuse}
                />
            </FrameContext>
        );
    });
    const start = rowsOf(element);

    // select the setup inside the guide, then fold the guide
    select(SETUP);
    flush();
    const selected = rowsOf(element);
    const caret = element.querySelector<HTMLElement>("[data-slot=tree-item-toggle]");
    present(caret, "the guide's caret").click();
    flush();
    const folded = rowsOf(element);

    // write every page anew, then select the other page inside the guide
    rewrite();
    flush();
    const rewritten = rowsOf(element);
    select(INSTALL);
    flush();

    const closed = ["Guide", "Changelog", "FAQ"];
    const opened = ["Guide", "  Setup", "  Install", "Changelog", "FAQ"];
    expect({ start, selected, folded, rewritten, sibling: rowsOf(element) }).toEqual({
        start: closed,
        selected: opened,
        folded: closed,
        // the guide stays folded while the same page is shown
        rewritten: closed,
        sibling: opened,
    });
});

test("show a page without its parent", () => {
    // show the setup without the guide around it, then give the guide
    const others = PAGES.slice(1);
    let arrive: () => void = refuse;
    let complete: () => void = refuse;
    const element = renderTree(() => {
        const [rows, setRows] = createSignal<readonly Page[]>(others);
        const [status, setStatus] = createSignal<QueryStatus>("pending");
        complete = () => void setStatus("complete");
        arrive = () => void setRows(PAGES);

        return (
            <FrameContext value={view}>
                <ObjectTree
                    type={page}
                    isOpening={false}
                    rows={rows()}
                    status={status()}
                    order="ascending"
                    toggle="always"
                    creation={undefined}
                    current={SETUP}
                    onPick={refuse}
                />
            </FrameContext>
        );
    });
    const pending = rowsOf(element);
    complete();
    flush();
    const absent = rowsOf(element);
    arrive();
    flush();

    expect({ pending, absent, arrived: rowsOf(element) }).toEqual({
        pending: ["Changelog", "FAQ"],
        absent: ["Setup", "Changelog", "FAQ"],
        // open the guide, as the page inside it is shown
        arrived: ["Guide", "  Setup", "Changelog", "FAQ"],
    });
});
