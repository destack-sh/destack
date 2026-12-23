import { defineHandler } from "@destack/object";
import { card } from "./card.ts";

/** Pin a card, in the board's sandbox. */
export default defineHandler(card, {
    pin: async (call) => call.target,
});
