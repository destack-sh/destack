import { expect, test } from "@destack/test";
import { classes, markup, render } from "@destack/view/test";
import { flush } from "@destack/view";
import {
    Avatar,
    AvatarFallback,
    AvatarGroup,
    AvatarGroupCount,
    AvatarImage,
    type AvatarImageStatus,
} from "./index.ts";

/** Render an avatar with a picture and initials, recording the picture's status. */
function drawAvatar(statuses: AvatarImageStatus[]): HTMLElement {
    return render(() => (
        <Avatar>
            <AvatarImage
                src="/people/ada.jpg"
                alt="Ada Lovelace"
                onStatusChange={(status) => statuses.push(status)}
            />
            <AvatarFallback>AL</AvatarFallback>
        </Avatar>
    )).container;
}

test("show the fallback until loaded", () => {
    const statuses: AvatarImageStatus[] = [];
    const container = drawAvatar(statuses);
    const before = markup(container);
    container.querySelector("img")?.dispatchEvent(new Event("load"));
    flush();
    expect([before, markup(container), statuses]).toEqual([
        '<span data-slot="avatar" data-size="default"><img data-slot="avatar-image" src="/people/ada.jpg" alt="Ada Lovelace"><span data-slot="avatar-fallback">AL</span></span>',
        '<span data-slot="avatar" data-size="default"><img data-slot="avatar-image" src="/people/ada.jpg" alt="Ada Lovelace"></span>',
        ["loaded"],
    ]);
});

test("fall back on a failed image", () => {
    const statuses: AvatarImageStatus[] = [];
    const container = drawAvatar(statuses);
    container.querySelector("img")?.dispatchEvent(new Event("error"));
    flush();
    expect([markup(container), statuses]).toEqual([
        '<span data-slot="avatar" data-size="default"><span data-slot="avatar-fallback">AL</span></span>',
        ["error"],
    ]);
});

test("fill the fallback color", () => {
    const { container } = render(() => (
        <>
            <Avatar color="cyan">
                <AvatarFallback>F</AvatarFallback>
            </Avatar>
            <Avatar>
                <AvatarFallback>K</AvatarFallback>
            </Avatar>
        </>
    ));
    const fallbacks = [...container.querySelectorAll<HTMLElement>("[data-slot=avatar-fallback]")];

    // the colored fallback takes the swatch's solid and label, the plain one neither
    expect([
        container.querySelector("[data-slot=avatar]")?.getAttribute("data-color"),
        fallbacks.map((each) => each.getAttribute("style")),
    ]).toEqual([
        "cyan",
        [
            "--x-backgroundColor: var(--destack-swatch-cyan-solid); --x-color: var(--destack-swatch-cyan-label);",
            null,
        ],
    ]);
});

test("set a picture on the plate of a robot", () => {
    // draw a robot with a color and one without
    const { container } = render(() => (
        <>
            <Avatar shape="bot" color="cyan">
                <AvatarImage src="/people/ada.jpg" alt="Ada" />
            </Avatar>
            <Avatar shape="bot">
                <AvatarImage src="/people/ada.jpg" alt="Ada" />
            </Avatar>
        </>
    ));
    const plates = Array.from(container.querySelectorAll("img"), (image) =>
        image.getAttribute("style"),
    );

    expect(plates).toEqual([
        "--x-backgroundColor: var(--destack-swatch-cyan-solid);",
        "--x-backgroundColor: var(--destack-color-muted);",
    ]);
});

test("overlap avatars in a group", () => {
    const { container } = render(() => (
        <>
            <Avatar>
                <AvatarFallback>AL</AvatarFallback>
            </Avatar>
            <AvatarGroup>
                <Avatar>
                    <AvatarFallback>GH</AvatarFallback>
                </Avatar>
            </AvatarGroup>
        </>
    ));
    const grouped = container.querySelector("[data-slot=avatar-group] [data-slot=avatar]");
    expect(grouped?.className).not.toBe(classes(container)[0]);
});

test("size a group's avatars alike", () => {
    // a large group of one avatar at the group's size and one at its own small size
    const { container } = render(() => (
        <AvatarGroup size="lg">
            <Avatar>
                <AvatarFallback>AL</AvatarFallback>
            </Avatar>
            <Avatar size="sm">
                <AvatarFallback>GH</AvatarFallback>
            </Avatar>
            <AvatarGroupCount>+4</AvatarGroupCount>
        </AvatarGroup>
    ));

    expect(
        [...container.querySelectorAll("[data-size]")].map((element) => [
            element.getAttribute("data-slot"),
            element.getAttribute("data-size"),
        ]),
    ).toEqual([
        ["avatar", "lg"],
        ["avatar", "sm"],
        ["avatar-group-count", "lg"],
    ]);
});

test("read the initials of first and last words, the first alone at xs", () => {
    const names = ["Ada Lovelace", "grace brewster hopper", "Émile", "👩🏽‍💻 Ada", ""];

    expect(names.map((name) => Avatar.initials(name, "sm"))).toEqual(["AL", "GH", "É", "👩🏽‍💻A", ""]);
    expect(names.map((name) => Avatar.initials(name, "xs"))).toEqual(["A", "G", "É", "👩🏽‍💻", ""]);
});
