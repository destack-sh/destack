import { expect, test, vi } from "@destack/test";
import { flush } from "solid-js";
import { createPageRoot } from "../test/dom.ts";
import { createPageBottom, PageWindow } from "./window.ts";

test("measure the page's bottom once read, and again as the device turns", () => {
    // resolve the room of a phone held upright, then on its side
    let room = "34px";
    const measure = vi
        .spyOn(CSSStyleDeclaration.prototype, "getPropertyValue")
        .mockImplementation(() => room);
    const observed = createPageRoot((dispose) => {
        const bottom = createPageBottom();
        flush();
        const unread = measure.mock.calls.length;
        const upright = [bottom(), bottom(), measure.mock.calls.length];
        room = "21px";
        window.dispatchEvent(new Event("resize"));
        flush();
        const turned = [bottom(), measure.mock.calls.length];
        dispose();

        return { unread, upright, turned };
    });
    measure.mockRestore();

    expect(observed).toEqual({ unread: 0, upright: [34, 34, 1], turned: [21, 2] });
});

test("read the shell's bottom without measuring the page's own", () => {
    const own = vi.fn(() => 0);
    const observed = createPageRoot((dispose) => {
        const pageWindow = new PageWindow(() => "compact", own);
        pageWindow.follow("compact", 34, false);
        flush();
        const bottom = pageWindow.bottom();
        dispose();

        return bottom;
    });

    expect([observed, own.mock.calls.length]).toEqual([34, 0]);
});
