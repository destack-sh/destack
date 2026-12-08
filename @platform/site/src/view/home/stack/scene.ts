import { type Item, Scene } from "../command/scene";

/** What you ask your agent for. */
const ask: Item = {
    kind: "ask",
    text: "when a receipt comes in, file it in my books and match it to the bank. show me where it went right on the mail",
};

/** What you ask once it works. */
const before: Item = {
    kind: "ask",
    text: "nice. and put whatever's still missing on friday's books block",
};

/** The conversation in your space: your mail and calendar changed, each in one call. */
export const scene = Scene.of([
    ask,
    {
        kind: "call",
        running: "Changing Mail",
        title: "Changed Mail",
        request: 'client.app.change("mail", { on: "receipt", file: "books", panel: "filed" })',
        response: "receipts filed · matched · shown on the mail",
        isExpanded: false,
    },
    {
        kind: "app",
        title: "Mail · Your receipt from Figma",
        badge: "Live",
        rows: (story) => [
            ["Amount", "$15.00 · monthly", "Mail"],
            ["Filed", `${story.month} · software`, "Books"],
            ["Matched", "card ending 4242 · today", "Bank"],
        ],
    },
    {
        kind: "reply",
        text: "Done. Receipts now file themselves, and the mail shows where each went.",
    },
    before,
    {
        kind: "approval",
        text: "wants to change Calendar to list missing receipts in events",
        outcome: "Allowed once",
        grant: "once",
    },
    {
        kind: "call",
        running: "Changing Calendar",
        title: "Changed Calendar",
        request: 'client.app.change("calendar", { event: "books", lists: "missing receipts" })',
        response: "missing receipts on the books block, kept current",
        isExpanded: false,
    },
    {
        kind: "reply",
        text: "Done. Friday's books block now lists the receipts still missing.",
    },
]);
