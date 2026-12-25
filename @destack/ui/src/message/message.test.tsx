import { expect, test } from "@destack/test";
import { flush, LocaleContext } from "@destack/view";
import { Localization } from "@destack/locale";
import { markup, render, testWorld } from "@destack/view/test";
import { ToolbarButton } from "../toolbar/index.ts";
import {
    Message,
    MessageToolbar,
    MessageAuthor,
    MessageAvatar,
    MessageContent,
    MessageDescription,
    MessageFooter,
    MessageHeader,
    MessageTime,
} from "./index.ts";

/** Send a finger's event to an element at a place. */
function touch(element: Element, type: string, x: number, y: number, pointerId = 1): void {
    const finger = { bubbles: true, pointerId, pointerType: "touch", clientX: x, clientY: y };
    element.dispatchEvent(new PointerEvent(type, finger));
    flush();
}

/** Report whether the browser's click after a finger's lift is refused. */
function isLiftRefused(element: Element): boolean {
    const lift = new Event("touchend", { bubbles: true, cancelable: true });
    element.dispatchEvent(lift);

    return lift.defaultPrevented;
}

/** Find the message of a container. */
function messageOf(container: Element): Element {
    const message = container.querySelector("[data-slot=message]");
    if (message === null) {
        throw new TypeError("the test message did not render");
    }

    return message;
}

test("render message parts", () => {
    const { container } = render(() => (
        <Message align="end">
            <MessageAvatar>AL</MessageAvatar>
            <MessageContent>
                <MessageHeader>
                    <MessageAuthor>Ada</MessageAuthor>
                </MessageHeader>
                Hello
                <MessageFooter>Read</MessageFooter>
            </MessageContent>
            <MessageToolbar aria-label="Actions">
                <ToolbarButton>Reply</ToolbarButton>
            </MessageToolbar>
        </Message>
    ));

    expect(markup(container)).toBe(
        [
            '<div data-slot="message" data-align="end">',
            '<div data-slot="message-avatar">AL</div>',
            '<div data-slot="message-content">',
            '<div data-slot="message-header"><span data-slot="message-author">Ada</span></div>',
            'Hello<div data-slot="message-footer">Read</div></div>',
            '<div role="toolbar" aria-orientation="horizontal" data-slot="message-toolbar" aria-label="Actions">',
            '<fieldset role="none">',
            '<button data-variant="ghost" data-size="default" type="button" data-slot="toolbar-button">Reply</button>',
            "</fieldset></div></div>",
        ].join(""),
    );
});

test("render a time and a description", () => {
    const { container } = render(() => (
        <MessageHeader>
            <MessageAuthor>Ada</MessageAuthor>
            <MessageTime>Monday</MessageTime>
            <MessageDescription>to Studio</MessageDescription>
        </MessageHeader>
    ));

    expect(markup(container)).toBe(
        [
            '<div data-slot="message-header"><span data-slot="message-author">Ada</span>',
            '<span data-slot="message-time">Monday</span>',
            '<div data-slot="message-description">to Studio</div></div>',
        ].join(""),
    );
});

test("show actions on rest", async () => {
    const { simulation, tab } = testWorld();
    const { container } = render(
        () => (
            <Message>
                <MessageContent>Hello</MessageContent>
                <MessageToolbar aria-label="Actions">
                    <ToolbarButton>Reply</ToolbarButton>
                </MessageToolbar>
            </Message>
        ),
        { environment: tab },
    );
    const message = messageOf(container);
    const isActive = (): boolean => message.hasAttribute("data-active");
    const rest = async (milliseconds: number): Promise<boolean> => {
        await simulation.jump(simulation.clock.now() + milliseconds);
        flush();

        return isActive();
    };

    // rest too short, drift too far, use two fingers, then rest
    touch(message, "pointerdown", 100, 100);
    const early = await rest(400);
    const short = isLiftRefused(message);
    touch(message, "pointerup", 100, 100);
    touch(message, "pointerdown", 100, 100);
    touch(message, "pointermove", 100, 120);
    const drifted = await rest(600);
    touch(message, "pointerup", 100, 120);
    touch(message, "pointerdown", 100, 100);
    touch(message, "pointerdown", 120, 100, 2);
    const double = await rest(600);
    touch(message, "pointerup", 100, 100);
    touch(message, "pointerup", 120, 100, 2);
    touch(message, "pointerdown", 100, 100);
    const rested = await rest(600);
    const long = isLiftRefused(message);
    touch(message, "pointerup", 100, 100);

    // press inside, then elsewhere
    message.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flush();
    const inside = isActive();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    flush();

    expect({ early, short, long, drifted, double, rested, inside, elsewhere: isActive() }).toEqual({
        early: false,
        short: false,
        long: true,
        drifted: false,
        double: false,
        rested: true,
        inside: true,
        elsewhere: false,
    });
});

test.for([
    ["en", 1],
    ["ar", -1],
] as const)("answer a message pulled aside far enough in %s", ([tag, sign]) => {
    let answers = 0;
    const { container } = render(() => (
        <LocaleContext value={() => Localization.of(tag, [], { timeZone: "UTC" })}>
            <Message onSwipe={() => (answers += 1)}>Hello</Message>
        </LocaleContext>
    ));
    const message = messageOf(container);
    const pull = (from: number, by: number, down = 0): [boolean, number] => {
        touch(message, "pointerdown", from, 100);
        touch(message, "pointermove", from + sign * by, 100 + down);
        const isSwiping = message.hasAttribute("data-swiping");
        touch(message, "pointerup", from + sign * by, 100 + down);

        return [isSwiping, answers];
    };

    // pull a little, back, from the edge, down, then far enough
    expect([pull(200, 30), pull(200, -80), pull(10, 80), pull(200, 80, 80), pull(200, 80)]).toEqual(
        [
            [true, 0],
            [false, 0],
            [false, 0],
            [false, 0],
            [true, 1],
        ],
    );
});
