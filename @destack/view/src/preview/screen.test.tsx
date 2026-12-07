import { expect, test } from "@destack/test";
import { Screen } from "./screen.ts";

test("count only the texts a person sees", () => {
    // draw a status beside a closed menu that offers it, and a hidden copy
    const container = document.createElement("div");
    container.innerHTML = `
        <span>Started</span>
        <div popover="auto"><div>Started</div></div>
        <div hidden><span>Started</span></div>
    `;
    document.body.append(container);
    const screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // the closed menu and the hidden copy stay out of the count
    const counted = screen.observe({ count: { text: "Started" } });
    container.remove();

    expect(counted).toBe(1);
});
