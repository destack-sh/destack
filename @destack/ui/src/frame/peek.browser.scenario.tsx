import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, Layout, Place, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, LayoutCatalog, LayoutQuery, place, useClient, useQuery } from "@destack/view";
import { defineRoutes, defineView } from "@destack/view/declare";
import type { ObjectReference } from "@destack/sync";
import { viewInteraction } from "@destack/view/scenario";
import { HeaderTitle } from "../header/index.ts";
import {
    ObjectLayoutContent,
    ObjectLayoutDisplay,
    ObjectLayoutTitle,
} from "../object-layout/index.ts";
import { Breadcrumb, BreadcrumbList, ObjectTrail } from "../breadcrumb/index.ts";
import { Page } from "../page/index.ts";
import { FrameHeader, FrameRoot } from "./frame.tsx";

/** A recipe, which its list opens beside itself. */
const recipe = defineObject(
    {
        name: "recipe",
        plural: "recipes",
        title: t`${plural(argument("count"), { one: "recipe", other: "recipes" })}`,
        icon: "file",
        scope: [principal.space],
        fields: {
            /** The name of the dish. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({
                title: "title",
                layouts: [
                    Layout.of({
                        name: "all",
                        title: t.context("title")`All recipes`,
                        icon: "file",
                        orderBy: { title: "asc" },
                        display: { kind: "list" },
                        placement: "peek",
                    }),
                ],
            }),
        ],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** The routes of the recipes. */
const routes = defineRoutes(recipe, {
    list: async () => ({ default: Recipes }),
    object: async () => ({ default: Recipe }),
});

/** A view of recipes. */
const cookbook = defineView({
    name: "cookbook",
    title: t.context("title")`Cookbook`,
    objects: [recipe],
    routes: [routes.list, routes.object],
    component: async () => ({ default: () => <FrameRoot view={cookbook} /> }),
});

/** Render the recipes as their list. */
function Recipes(): JSX.Element {
    const client = useClient({ recipe });
    const query = new LayoutQuery(client.recipe, {
        catalog: new LayoutCatalog(recipe),
        within: {},
    });

    return (
        <>
            <FrameHeader>
                <HeaderTitle>
                    <ObjectLayoutTitle query={query} />
                </HeaderTitle>
            </FrameHeader>
            <Page>
                <ObjectLayoutContent query={query}>
                    <ObjectLayoutDisplay query={query} scroll="self" />
                </ObjectLayoutContent>
            </Page>
        </>
    );
}

/** Render the page of a recipe. */
function Recipe(properties: {
    readonly parameters: { readonly recipe: ObjectReference };
}): JSX.Element {
    // follow the recipe
    const client = useClient({ recipe });
    const reference = () => properties.parameters.recipe;
    const shown = useQuery(() => client.recipe.get(reference()));

    return (
        <div ref={place(() => Place.current(reference()))}>
            <FrameHeader>
                <Breadcrumb>
                    <BreadcrumbList>
                        <ObjectTrail view={cookbook} reference={reference()} />
                    </BreadcrumbList>
                </Breadcrumb>
            </FrameHeader>
            <Page>
                <h2>{shown().title}</h2>
            </Page>
        </div>
    );
}

/** The dishes of the list, in order. */
const DISHES = ["Bread", "Lentil soup", "Pancakes"] as const;

/** Select the page of a dish beside the list. */
const beside = (title: string) => ({ role: "complementary", name: title }) as const;

/** Select the heading of a dish on its page. */
const heading = (title: string) => ({ role: "heading", name: title }) as const;

/** Select the row of a dish in the list. */
const row = (title: string) => ({ role: "gridcell", name: title }) as const;

/** The step of the page's trail back to the list. */
const LIST = {
    role: "link",
    name: "All recipes",
    within: { role: "navigation", name: "Breadcrumb" },
} as const;

/** List three recipes in a wide window. */
export const peekRecipes = defineScenario({
    of: cookbook,
    interaction: viewInteraction,
    name: "recipes",
    layout: "fullscreen",
    globals: { width: 1440 },
    parameters: {},
    when: [
        ...DISHES.map(
            (title) => ({ call: "recipe.create", as: "owner", input: { title } }) as const,
        ),
        { set: { path: "/recipes" } },
    ],
    then: [{ count: row("Bread"), is: 1 }],
});

/** Keep a recipe beside the list under the pointer and a menu, step with a key, and close it. */
export const peekStep = defineScenario({
    of: cookbook,
    interaction: viewInteraction,
    name: "step",
    layout: "fullscreen",
    globals: { width: 1440 },
    from: peekRecipes,
    parameters: {},
    when: [
        {
            click: row("Bread"),
            then: [
                { count: beside("Bread"), is: 1 },
                { count: row("Pancakes"), is: 1 },
            ],
        },
        { pointerMove: row("Pancakes"), then: [{ focused: {}, is: "Pancakes" }] },
        {
            click: row("Pancakes"),
            button: "secondary",
            then: [{ count: { role: "menu" }, is: 1 }],
        },
        {
            press: "Escape",
            then: [
                { count: { role: "menu" }, is: 0 },
                { count: beside("Bread"), is: 1 },
            ],
        },
        { press: "ArrowUp", then: [{ count: beside("Lentil soup"), is: 1 }] },
        {
            press: "Escape",
            then: [
                { count: beside("Lentil soup"), is: 0 },
                { focused: {}, is: "Lentil soup" },
            ],
        },
    ],
});

/** Open a recipe as its page, and return to the list beside it. */
export const peekExpand = defineScenario({
    of: cookbook,
    interaction: viewInteraction,
    name: "expand",
    layout: "fullscreen",
    globals: { width: 1440 },
    from: peekRecipes,
    parameters: {},
    when: [
        { click: row("Pancakes"), then: [{ count: beside("Pancakes"), is: 1 }] },
        {
            click: { role: "button", name: "Open as page" },
            then: [
                { count: row("Bread"), is: 0 },
                { count: heading("Pancakes"), is: 1 },
            ],
        },
        {
            click: LIST,
            then: [
                { count: row("Bread"), is: 1 },
                { count: beside("Pancakes"), is: 1 },
            ],
        },
    ],
});

/** Open a recipe as its page on a phone. */
export const peekPhone = defineScenario({
    of: cookbook,
    interaction: viewInteraction,
    name: "phone",
    layout: "fullscreen",
    globals: { device: "phone" },
    from: peekRecipes,
    parameters: {},
    when: [
        {
            click: row("Bread"),
            then: [
                { count: heading("Bread"), is: 1 },
                { count: row("Pancakes"), is: 0 },
                { count: { role: "button", name: "Open as page" }, is: 0 },
            ],
        },
    ],
});

/** Open a recipe as its page in a window too narrow for both. */
export const peekNarrow = defineScenario({
    of: cookbook,
    interaction: viewInteraction,
    name: "narrow",
    layout: "fullscreen",
    globals: { width: 560 },
    from: peekRecipes,
    parameters: {},
    when: [
        {
            click: row("Bread"),
            then: [
                { count: heading("Bread"), is: 1 },
                { count: row("Pancakes"), is: 0 },
                { count: { role: "button", name: "Open as page" }, is: 0 },
            ],
        },
    ],
});
