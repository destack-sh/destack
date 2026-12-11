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

test("locate a frame by its title and refuse searching its page", () => {
    // draw two frames beside each other
    const container = document.createElement("div");
    container.innerHTML = `<iframe title="Notes"></iframe><iframe title="Tasks"></iframe>`;
    document.body.append(container);
    const screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // find one frame, and refuse a search in the page of the frame
    const counted = screen.observe({ count: { frame: "Notes" } });
    const searched = () =>
        screen.observe({ count: { role: "listitem", within: { frame: "Notes" } } });
    expect(searched).toThrow(
        new TypeError(
            `{"role":"listitem","within":{"frame":"Notes"}} is invalid: only a browser driver searches the page in a frame`,
        ),
    );
    container.remove();

    expect(counted).toBe(1);
});

test("read the value of a select", () => {
    // draw a time zone select with one zone chosen
    const container = document.createElement("div");
    container.innerHTML = `<label>Time zone <select><option>Asia/Tokyo</option><option selected>Europe/Zurich</option></select></label>`;
    document.body.append(container);
    const screen = new Screen(container, async () => {}, { sleep: async () => {} });

    // read the chosen zone as a person reads the field
    const value = screen.observe({ value: { role: "combobox", name: "Time zone" } });
    container.remove();

    expect(value).toBe("Europe/Zurich");
});
