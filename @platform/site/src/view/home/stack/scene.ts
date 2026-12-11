import { type Item, Scene } from "../command/scene";

/** What you ask your agent for. */
const ask: Item = {
    kind: "ask",
    text: "everything's moved over. cancel the tools I don't need anymore, keep my AI plans",
};

/** The conversation in your space: your moving in checked, then the tools cancelled. */
export const scene = Scene.of([
    ask,
    {
        kind: "call",
        running: "Reading Tasks",
        title: "Read Tasks",
        request: 'client.task.list({ project: "Move in" })',
        response: "tasks and mail in · notes moving · archive skipped",
        isExpanded: false,
    },
    {
        kind: "approval",
        text: "wants to cancel 9 subscriptions",
        outcome: "Allowed once",
        grant: "once",
    },
    {
        kind: "app",
        title: "Subscriptions",
        badge: "Cancelled",
        rows: () => [
            ["Notion", "Business plan", "Cancelled"],
            ["Linear", "Business plan", "Cancelled"],
            ["Miro", "Business plan", "Cancelled"],
            ["Slack", "Pro plan", "Cancelled"],
            ["Superhuman", "Business plan", "Cancelled"],
            ["Calendly", "Teams plan", "Cancelled"],
            ["Airtable", "Team plan", "Cancelled"],
            ["Zapier", "Professional plan", "Cancelled"],
            ["Vercel", "Pro plan", "Cancelled"],
            ["AI plans", "Claude, ChatGPT, OpenCode", "Kept"],
        ],
    },
    {
        kind: "reply",
        text: "Done. All 9 are cancelled, and their confirmations are in your mail. Your AI plans stay.",
    },
]);
