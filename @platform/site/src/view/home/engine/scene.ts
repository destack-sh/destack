import { type Item, type Lead, Scene } from "../command/scene";
import { pieces } from "../stack/story";

/** Read the piano app's preview rows: each piece you are learning, its bars, and its state. */
function leadsOf(): readonly Lead[] {
    return pieces
        .filter(([, , , , state]) => state !== "ready")
        .map(([title, , bars, total, state]) => [title, `bar ${bars} of ${total}`, state]);
}

/** What you ask your agent to build. */
const ask: Item = {
    kind: "ask",
    text: "make me a piano practice app. the pieces I'm learning and how far I am, how long I practise each day, and book practice into the gaps in my calendar. my teacher anna should be able to leave notes",
};

/** Your agent building the app in your space, every service it needs included. */
const build: Item = {
    kind: "call",
    running: "Building in your space",
    title: "Built piano",
    request: 'client.app.create({ name: "piano", reads: ["calendar"], shares: ["anna"] })',
    response: "pieces · practice log · chart · sign-in for anna · jobs · hosting",
    isExpanded: false,
};

/** The conversation in your space: the app built and live in one go. */
export const scene = Scene.of([
    ask,
    build,
    {
        kind: "app",
        title: "Piano",
        badge: "Live",
        rows: leadsOf,
        note: "mydomain.com/piano · anna signs in too",
    },
    {
        kind: "reply",
        text: "Done. It's live at mydomain.com/piano, books practice into your free slots, and Anna can sign in to leave notes.",
    },
]);
