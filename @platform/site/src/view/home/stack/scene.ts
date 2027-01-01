import { type Message, t } from "@destack/locale";
import { bufferOf } from "../../demo/content";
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

/** The identifier of the reminder your agent creates. */
const REMINDER = "reminder";

/** The task your agent closes. */
const TRANSLATION = "TASK-4";

/** The summaries your agent has Mail write, by email. */
export const SUMMARIES: Readonly<Record<string, Message>> = {
    "mail-website": t.context("label")`7 languages`,
    "mail-check": t`one type is left to remove`,
    "mail-planet": t`all three drawings are done`,
    "mail-groceries": t`all for the tomato soup`,
    "mail-cookbook": t`recipes, a week plan and a list`,
    "mail-server": t`CHF 24, already paid`,
    "mail-2026.12.206": t`faster requests to your space, and builds are measured`,
    "mail-2026.12.204": t`apps can have guests`,
};

/** Tell how your agent builds Time Tracker, from your message to the app in your rail. */
function buildingOf(render: Render): Scene {
    return Scene.of([
        { kind: "ask", text: render(t`build me a time tracker for my tasks`) },
        {
            kind: "call",
            running: "new @florian/time-tracker",
            title: "new @florian/time-tracker",
            request: "destack new @florian/time-tracker",
            response: render(t.context("label")`package created`),
            isExpanded: false,
        },
        {
            kind: "call",
            running: "dev",
            title: "dev",
            request: "destack dev",
            response: render(t`“time-tracker” is ready`),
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
            response: render(t.context("label")`“time-tracker” published`),
            isExpanded: false,
        },
        {
            kind: "app",
            title: render(t.context("title")`Time Tracker`),
            badge: render(t.context("label")`live`),
            rows: () => [
                [
                    render(t.context("label")`entries`),
                    render(t.context("label")`object`),
                    render(t.context("label")`synced`),
                ],
                [
                    render(t.context("label")`timer`),
                    render(t.context("label")`view`),
                    render(t.context("label")`web and phone`),
                ],
            ],
        },
        {
            kind: "reply",
            text: render(t`Time Tracker is in your rail. You can start it on any task.`),
        },
    ]);
}

/** Tell how your agent changes Mail, from a fork of the standard app to a release of yours. */
function changingOf(render: Render): Scene {
    return Scene.of([
        { kind: "ask", text: render(t`put a short summary on every email in Mail`) },
        {
            kind: "call",
            running: "dev --fork",
            title: "dev --fork",
            request: "destack dev --fork",
            response: render(t.context("label")`@destack/mail forked to @florian/mail`),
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
            response: render(t.context("label")`@florian/mail published`),
            isExpanded: false,
        },
        {
            kind: "reply",
            text: render(t`Every email in Mail has a summary now, new ones too.`),
        },
    ]);
}

/** Tell how your agent closes a task and plans the essay. */
function planningOf(render: Render): Scene {
    return Scene.of([
        {
            kind: "ask",
            text: render(
                t`the translations are fine. close the task and remind me on Thursday to publish the essay`,
            ),
        },
        {
            kind: "call",
            running: render(t.context("label")`Reading Tasks`),
            title: render(t.context("label")`Read Tasks`),
            request: 'find({ object: "task", filter: "status:review" })',
            response: render(t.context("title")`Translate the website`),
            isExpanded: true,
        },
        {
            kind: "approval",
            text: render(t`wants to close a task and create an event`),
            outcome: render(t.context("label")`Allowed once`),
            grant: "once",
        },
        {
            kind: "call",
            running: render(t`Creating an event`),
            title: render(t`Created an event`),
            request: 'call({ object: "event", method: "create" })',
            response: render(t`Publish the essay, 11:00 to 12:00`),
            isExpanded: true,
        },
        {
            kind: "reply",
            text: render(t`The task is closed, and the reminder is in Calendar.`),
        },
    ]);
}

/** Find the conversation an agent has about an app. */
export function conversationOf(app: string): Conversation {
    // build your own app
    if (app === "Time") {
        return CONVERSATIONS.building;
    }
    // change a standard one
    else if (app === "Mail") {
        return CONVERSATIONS.changing;
    }
    // work in the others
    else {
        return CONVERSATIONS.planning;
    }
}

/** The conversations: an app of your own, a change to Mail, and a plan for your week. */
const CONVERSATIONS: Readonly<Record<"building" | "changing" | "planning", Conversation>> = {
    building: {
        title: t.context("title")`Build a time tracker`,
        assistant: "Claude Code",
        tell: buildingOf,
        // show the app built from the start
        finish: () => undefined,
    },
    changing: {
        title: t.context("title")`Summaries in Mail`,
        assistant: "Claude Code",
        tell: changingOf,
        finish: ({ space }, render) => {
            for (const [id, summary] of Object.entries(SUMMARIES)) {
                space.emails.update(id, { summary: render(summary) });
            }
        },
    },
    planning: {
        title: t.context("title")`Publish the essay`,
        assistant: "Claude",
        tell: planningOf,
        finish: ({ space, story }, render) => {
            // act once
            if (space.events.find(REMINDER) !== undefined) {
                return;
            }

            // close the task
            space.move(TRANSLATION, "claude", "done", render(t.context("label")`finished this`));

            // add the reminder
            space.events.add({
                type: "event",
                body: bufferOf(""),
                id: REMINDER,
                title: render(t.context("title")`Publish the essay`),
                color: "orange",
                calendar: "destack",
                span: {
                    start: story.at(3, wallTimeOf(11)),
                    end: story.at(3, wallTimeOf(12)),
                },
            });
            space.link(REMINDER, "TASK-6");
            space.log(REMINDER, "claude", render(t.context("label")`created this`), "created");
        },
    },
};
