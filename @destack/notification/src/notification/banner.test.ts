import { PUSH_DATA_BYTES, PushContent } from "@destack/message/object";
import { expect, test } from "@destack/test";
import { Banner } from "./banner.ts";

/** A banner of a mention. */
const MENTION = Banner.parse({
    id: "notification-019f5530-8000-7000-8000-000000000011",
    scope: "space-019f5530-8000-7000-8000-000000000005",
    notice: {
        scope: "space-019f5530-8000-7000-8000-000000000004",
        id: "notice-019f5530-8000-7000-8000-000000000011",
    },
    object: {
        packageId: "package-019f5530-8000-7000-8000-000000000009",
        type: "document",
        scope: "space-019f5530-8000-7000-8000-000000000004",
        id: "document-019f5530-8000-7000-8000-000000000011",
    },
    title: "Ada mentioned you",
    subtitle: "Launch plan",
    body: "",
    interruption: "active",
    actions: [{ name: "reply", title: "Reply", text: { placeholder: "Reply", button: "Send" } }],
});

/** Count the bytes of a value's JSON. */
function bytesOf(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Read the banner inside a push. */
function push(banner: Banner): Banner {
    const content = PushContent.parse(Banner.push(banner, 60));

    return Banner.parse(content.data);
}

test("cut the body of a push", () => {
    // fill the push to its last byte with a family emoji of 25 bytes, a newline of 2 and letters
    const free = PUSH_DATA_BYTES - bytesOf(MENTION);
    const family = "👨‍👩‍👧‍👦";
    const count = Math.floor((free - 2) / 25);
    const body = `\n${family.repeat(count)}${"a".repeat(free - 2 - count * 25)}`;
    const full = { ...MENTION, body };
    expect([bytesOf(full), push(full)]).toEqual([PUSH_DATA_BYTES, full]);

    // cut one more emoji, whole, for the ellipsis
    const families = `\n${family.repeat(count + 1)}`;
    const fitting = Math.floor((free - 2 - 3) / 25);
    expect(push({ ...MENTION, body: families })).toEqual({
        ...MENTION,
        body: `\n${family.repeat(fitting)}…`,
    });
});

test("cut the titles of a push", () => {
    // leave an ellipsis of the body, and cut the subtitle to the last byte
    const long = { ...MENTION, subtitle: "é".repeat(PUSH_DATA_BYTES), body: "words" };
    const free = PUSH_DATA_BYTES - bytesOf({ ...MENTION, subtitle: "…", body: "…" });
    expect(push(long)).toEqual({
        ...MENTION,
        subtitle: `${"é".repeat(Math.floor(free / 2))}…`,
        body: "…",
    });
});
