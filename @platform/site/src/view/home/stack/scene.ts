import { type Item, Scene } from "../command/scene";

/** What you ask your agent for. */
const ask: Item = {
    kind: "ask",
    text: "when I'm reading a mail, like ines's here about phase 2, show me my notes on her and when we last talked / next meet. right next to the mail pls",
};

/** What you ask once it works. */
const before: Item = {
    kind: "ask",
    text: "nice. and before a call put the open threads with them in the calendar event",
};

/** The conversation in your space: your mail and calendar changed, each in one call. */
export const scene = Scene.of([
    ask,
    {
        kind: "call",
        running: "Changing Mail",
        title: "Changed Mail",
        request: 'client.app.change("mail", { panel: "person", reads: ["notes", "calendar"] })',
        response: "person card · notes · last and next meeting",
        isExpanded: false,
    },
    {
        kind: "app",
        title: "Mail · Ines Ferreira",
        badge: "Live",
        rows: () => [
            ["Notes", "4 notes · wants cards at booking", "Notes"],
            ["Last talked", "Mon 11:30 · Call", "Calendar"],
            ["Next", "Wed 11:00 · Review", "Calendar"],
        ],
        note: "the same person card People shows",
    },
    {
        kind: "reply",
        text: "Done. Mail now shows her card from People, with your notes and meetings.",
    },
    before,
    {
        kind: "approval",
        text: "wants to change Calendar to show open threads in events",
        outcome: "Allowed once",
        grant: "once",
    },
    {
        kind: "call",
        running: "Changing Calendar",
        title: "Changed Calendar",
        request: 'client.app.change("calendar", { event: "threads", where: "attendees" })',
        response: "open threads with each attendee, kept current",
        isExpanded: false,
    },
    {
        kind: "reply",
        text: "Done. Events now list your open threads with the people in them.",
    },
]);
