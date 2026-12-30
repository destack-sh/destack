import { type Message, t } from "@destack/locale";
import { cancellationsOf } from "../../demo/content";
import type { Demo } from "../../demo/demo";
import { wallTimeOf } from "../../demo/story";
import { Scene } from "../command/scene";
import type { Assistant } from "../figure/agent";

/** Render a message in the reader's language. */
type Render = (message: Message) => string;

/** A conversation with an assistant that works in your space. */
export type Conversation = {
    /** The title. */
    readonly title: Message;
    /** The assistant it starts with. */
    readonly assistant: Assistant;
    /** Tell the conversation. */
    readonly tell: (render: Render) => Scene;
    /** Bring its results into your space, once. */
    readonly finish: (demo: Demo, render: Render) => void;
};

/** The task your agent finishes once it cancelled your tools. */
const CANCELLING = "TASK-7";

/** The identifier of the event your agent creates. */
const WHEEL = "wheel";

/** The subscriptions the agent cancels, each with its plan. */
const SUBSCRIPTIONS = [
    ["Notion", "Business plan"],
    ["Linear", "Business plan"],
    ["Miro", "Business plan"],
    ["Slack", "Pro plan"],
    ["Superhuman", "Business plan"],
    ["Calendly", "Teams plan"],
    ["Airtable", "Team plan"],
    ["Zapier", "Professional plan"],
    ["Vercel", "Pro plan"],
] as const;

/** Tell your move into Destack: everything moved, then the old tools cancelled. */
export function chatOf(render: Render): Scene {
    const cancelled = render(t.context("label")`Cancelled`);

    return Scene.of([
        {
            kind: "ask",
            text: render(t`move all my stuff into Destack, then cancel the tools I don't need`),
        },
        {
            kind: "call",
            running: render(t`Moving Notion, Linear and Superhuman`),
            title: render(t`Moved Notion, Linear and Superhuman`),
            request: 'call({ object: "page", method: "create" })',
            response: render(t`pages, tasks and mail are in Destack`),
            isExpanded: false,
        },
        {
            kind: "approval",
            text: render(t`wants to cancel 9 subscriptions`),
            outcome: render(t.context("label")`Allowed once`),
            grant: "once",
        },
        {
            kind: "app",
            title: render(t.context("title")`Subscriptions`),
            badge: cancelled,
            rows: () => SUBSCRIPTIONS.map(([name, plan]) => [name, plan, cancelled] as const),
        },
        {
            kind: "reply",
            text: render(t`Done. All 9 are cancelled, and their confirmations are in your mail.`),
        },
    ]);
}

/** Tell how your agent builds Observatory, from your message to the app in your rail. */
function buildingOf(render: Render): Scene {
    return Scene.of([
        { kind: "ask", text: render(t`build me an app for my stargazing nights`) },
        {
            kind: "call",
            running: "new @florian/observatory",
            title: "new @florian/observatory",
            request: "destack new @florian/observatory",
            response: render(t.context("label")`package created`),
            isExpanded: false,
        },
        {
            kind: "call",
            running: "dev",
            title: "dev",
            request: "destack dev",
            response: render(t`“observatory” is ready`),
            isExpanded: false,
        },
        {
            kind: "call",
            running: "test",
            title: "test",
            request: "destack test",
            response: render(t`all tests pass`),
            isExpanded: false,
        },
        {
            kind: "call",
            running: "publish",
            title: "publish",
            request: "destack publish",
            response: render(t.context("label")`“observatory” published`),
            isExpanded: false,
        },
        {
            kind: "app",
            title: "Observatory",
            badge: render(t.context("label")`live`),
            rows: () => [
                [
                    render(t.context("label")`sightings`),
                    render(t.context("label")`object`),
                    render(t.context("label")`synced`),
                ],
                [
                    render(t.context("label")`night sky`),
                    render(t.context("label")`view`),
                    render(t.context("label")`web and phone`),
                ],
            ],
        },
        {
            kind: "reply",
            text: render(t`Observatory is in your rail. Your sightings show up in Calendar.`),
        },
    ]);
}

/** Tell how your agent reads your week and plans an hour in it. */
function planningOf(render: Render): Scene {
    return Scene.of([
        {
            kind: "ask",
            text: render(t`Jonas wants a rounder wheel on the logo. find me an hour tomorrow`),
        },
        {
            kind: "call",
            running: render(t.context("label")`Reading Calendar`),
            title: render(t.context("label")`Read Calendar`),
            request: 'find({ object: "event", filter: "start:@tomorrow" })',
            response: render(t`free from 11:00 to 14:00`),
            isExpanded: true,
        },
        {
            kind: "approval",
            text: render(t`wants to create an event`),
            outcome: render(t.context("label")`Allowed once`),
            grant: "once",
        },
        {
            kind: "call",
            running: render(t`Creating an event`),
            title: render(t`Created an event`),
            request: 'call({ object: "event", method: "create" })',
            response: render(t`Round the wheel, 11:00 to 12:00`),
            isExpanded: true,
        },
        {
            kind: "reply",
            text: render(t`Tomorrow at 11 is yours. The event links to the logo task.`),
        },
    ]);
}

/** The conversations, by the scene that shows them. */
export const CONVERSATIONS: Readonly<Record<"agents" | "build" | "mcp", Conversation>> = {
    agents: {
        title: t.context("title")`Move into Destack`,
        assistant: "Claude",
        tell: chatOf,
        finish: ({ space, story }, render) => {
            if (space.tasks.find(CANCELLING)?.state !== "done") {
                const arrived = cancellationsOf(story, render);
                space.emails.change((emails) => [...arrived, ...emails]);
                space.tasks.update(CANCELLING, { state: "done" });
                space.log(CANCELLING, "claude", render(t`cancelled 9 subscriptions`));
            }
        },
    },
    build: {
        title: t.context("title")`Build Observatory`,
        assistant: "Claude Code",
        tell: buildingOf,
        // show the app built from the start
        finish: () => undefined,
    },
    mcp: {
        title: t.context("title")`Plan the logo`,
        assistant: "ChatGPT",
        tell: planningOf,
        finish: ({ space, story }, render) => {
            if (space.events.find(WHEEL) === undefined) {
                space.events.add({
                    type: "event",
                    id: WHEEL,
                    title: render(t.context("title")`Round the wheel`),
                    color: "purple",
                    span: {
                        start: story.at(1, wallTimeOf(11)),
                        end: story.at(1, wallTimeOf(12)),
                    },
                });
                space.link(WHEEL, "TASK-8");
                space.log(WHEEL, "chatgpt", render(t.context("label")`created this`));
            }
        },
    },
};
