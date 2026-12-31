import { Search } from "@destack/db";
import { MarkdownLine } from "@destack/object";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { markup, render } from "@destack/view/test";
import { SearchContext } from "../highlight/index.ts";
import { OpenState, Overlay } from "../layer/index.ts";
import { LineText } from "./index.ts";

test("draw the code of a title, and the matches of a search in it", () => {
    const { container } = render(() => (
        <>
            <p>
                <LineText text="Fix `sorts()` and **bold**" />
            </p>
            <p>
                <LineText text="Fix `sorts()`" search={Search.of("sor")} />
            </p>
            <p>
                <LineText text="Read `code` alone" line={new MarkdownLine([])} />
            </p>
        </>
    ));
    flush();

    expect(markup(container)).toBe(
        [
            '<p>Fix <code data-slot="line-text-code">sorts()</code> and **bold**</p>',
            '<p><span data-slot="highlight">Fix </span><code data-slot="line-text-code">',
            '<span data-slot="highlight"><mark>sor</mark>ts()</span></code></p>',
            "<p>Read `code` alone</p>",
        ].join(""),
    );
});

test("mark the search around", () => {
    // draw a title in a searched list, one by its own search, and one in an overlay there
    const { container } = render(() => (
        <SearchContext value={() => Search.of("launch")}>
            <p>
                <LineText text="Launch plan" />
            </p>
            <p>
                <LineText text="Launch plan" search={Search.of("plan")} />
            </p>
            <Overlay state={new OpenState({}, "overlay")}>
                <p>
                    <LineText text="Launch plan" />
                </p>
            </Overlay>
        </SearchContext>
    ));
    flush();

    expect(markup(container)).toBe(
        [
            '<p><span data-slot="highlight"><mark>Launch</mark> plan</span></p>',
            '<p><span data-slot="highlight">Launch <mark>plan</mark></span></p>',
            "<p>Launch plan</p>",
        ].join(""),
    );
});
