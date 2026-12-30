import { expect, test } from "@destack/test";
import {
    Breadcrumb,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "./index.ts";
import { present } from "@destack/schema";
import { frame, markup, render } from "@destack/view/test";

/** The markup of an icon whose body is left out. */
const ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg>';

test("mark the current page, with the menu left out while every step fits", async () => {
    const { container } = render(() => (
        <Breadcrumb>
            <BreadcrumbList>
                <BreadcrumbItem>
                    <BreadcrumbLink href="/">Home</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbEllipsis />
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbPage>Groceries</BreadcrumbPage>
                </BreadcrumbItem>
            </BreadcrumbList>
        </Breadcrumb>
    ));
    await frame();

    // list the steps that show
    const list = present(container.querySelector("ol"), "the trail");
    const shown = [...list.children].filter((each) => !each.hasAttribute("hidden"));
    expect(shown.map((each) => markup(each))).toEqual([
        '<a data-slot="breadcrumb-link" href="/">Home</a>',
        ICON,
        '<span data-slot="breadcrumb-page" aria-current="page">Groceries</span>',
    ]);
});
