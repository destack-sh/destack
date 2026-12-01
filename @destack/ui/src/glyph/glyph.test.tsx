import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { Glyph } from "./index.ts";

test("draw glyph kinds", () => {
    const { container: emoji } = render(() => <Glyph glyph={{ emoji: "📘" }} />);
    const { container: image } = render(() => (
        <Glyph glyph={{ source: "/files/cover.webp" }} size="lg" label="Roadmap" />
    ));

    expect([markup(emoji), markup(image)]).toEqual([
        '<span data-slot="glyph" data-size="default" aria-hidden="true">📘</span>',
        '<span data-slot="glyph" data-size="lg" role="img" aria-label="Roadmap"><img src="/files/cover.webp" alt=""></span>',
    ]);
});
