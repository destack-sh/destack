import { FALLBACKS } from "../page/fallback.tsx";
import { destackTheme } from "@destack/theme/declare";
import { IconLibrary, IconSprite } from "@destack/icon";
import { Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { principal } from "@destack/access";
import { Digest, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test } from "@destack/test";
import { defineScreen, defineView, type View } from "../declare/view.ts";
import { ActionRegistry } from "../page/action.ts";
import { ViewMount } from "../page/context.ts";
import { ViewContext } from "../declare/context.ts";
import { renderView } from "../page/mount.ts";
import { testBrowser } from "../test/browser.ts";
import { useLocation } from "./location.ts";
import { Outlet } from "./outlet.tsx";
import type { JSX } from "@solidjs/web";
import { defineObject, field } from "@destack/object";
import { space } from "@destack/account/object";
import { none } from "@destack/access";
import { IconSpriteDocument } from "../page/sprite.ts";

/** The visitor the pages render for. */
const VISITOR = principal.anonymous.reference(Scope.universe.id, "anonymous");

/** Refuse a call the pages never make. */
function refuse(): never {
    throw new Error("the page makes no calls");
}

/** Read the path a view's page shows at an address of its origin, and the address of its board. */
function shown(view: View, board: ReturnType<typeof defineScreen>, path: string): string {
    // render the view's location and the board's address
    const Location = () => {
        const [location, navigate] = useLocation(view);

        return (
            <p>
                {location().path} {navigate.href({ screen: board, parameters: {} })}
            </p>
        );
    };

    return show(view, path, Location).textContent;
}

/** Render a part at an address of a view's origin in its installation's mount. */
function show(
    view: View,
    path: string,
    Part: () => JSX.Element,
    open: () => Promise<never> = refuse,
): HTMLElement {
    // move the tab to the address
    const tab = testBrowser();
    tab.navigation.assign(new URL(path, tab.navigation.currentEntry.url).href);

    // render the part in the view's installation's mount
    const element = document.createElement("main");
    onTestFinished(
        renderView(() => <Part />, element, {
            package: import.meta.destack.package,
            fallbacks: FALLBACKS,
            actions: new ActionRegistry(),
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount: ViewMount.detached({
                context: ViewContext.parse({
                    installation: "installation-01996ab0-0000-7000-8000-000000000003",
                    space: "space-01996ab0-0000-7000-8000-000000000005",
                    account: "account-01996ab0-0000-7000-8000-000000000002",
                    address: "@example",
                    view: view.name,
                    objects: {},
                    build: Digest.parse(
                        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                    ),
                    base: "",
                    universe: "https://destack.app",
                    catalogs: [],
                    locale: "en",
                    timeZone: "UTC",
                    user: VISITOR,
                }),
                clients: () => new Map(),
                signal: new AbortController().signal,
                open,
            }),
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: tab,
        }),
    );

    return element;
}

/** Declare a board and a screen for every other path, as one view's own. */
function screens() {
    const board = defineScreen("/board", { component: async () => ({ default: () => <p /> }) });
    const any = defineScreen("/*path", {
        parameters: { path: schema.string() },
        component: async () => ({ default: () => <p /> }),
    });

    return { board, all: [board, any] };
}

test("read a main view's path with and without its name", () => {
    // declare a main view and a second view, each with a board
    const first = screens();
    const second = screens();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        screens: first.all,
        component: async () => ({ default: () => <p /> }),
    });
    const side = defineView({
        name: "side",
        title: t`Side`,
        screens: second.all,
        component: async () => ({ default: () => <p /> }),
    });

    // read the main view below its installation's root and below its name, and the other below its name alone
    expect([
        shown(main, first.board, "/tasks/today"),
        shown(main, first.board, "/main/tasks/today"),
        shown(side, second.board, "/side/tasks/today"),
    ]).toEqual(["/tasks/today /board", "/tasks/today /board", "/tasks/today /side/board"]);
});

test("keep the host's parameters in the addresses a page moves to", () => {
    // declare a main view with a board
    const first = screens();
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        screens: first.all,
        component: async () => ({ default: () => <p /> }),
    });

    // address the board from a page a shell opened on a panel, with a parameter of another owner
    const host = "host=https%3A%2F%2Fhome.example.test&category=main&panel=navigation";
    expect(shown(main, first.board, `/main/tasks?${host}&token=launch`)).toEqual(
        `/tasks /board?${host}`,
    );
});

test("read the address while its screen's object loads", async () => {
    // declare notes, and a main view with the address beside its outlet
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`Notes`,
        scope: space,
        key: "slug",
        fields: { slug: field.string() },
        access: { permissions: { read: none() } },
    });
    const opened = defineScreen("/:note", {
        parameters: { note },
        component: async () => ({ default: () => <p>Note</p> }),
    });
    const Address = () => {
        const [location] = useLocation(main);

        return (
            <p>
                {location().screen.path} {location().texts["note"]}
            </p>
        );
    };
    const main = defineView({
        name: "main",
        title: t`Main`,
        categories: ["main"],
        objects: [note],
        screens: [opened],
        component: async () => ({
            default: () => (
                <>
                    <Address />
                    <Outlet view={main} />
                </>
            ),
        }),
    });
    const Root = await main.load(FALLBACKS);

    // show the address while the note never loads
    const element = show(
        main,
        "/groceries",
        () => <Root />,
        () => new Promise<never>(() => {}),
    );
    expect(element.textContent).toEqual("/:note groceries");
});
