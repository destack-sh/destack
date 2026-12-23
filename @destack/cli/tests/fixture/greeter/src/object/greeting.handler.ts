import { defineHandler } from "@destack/object";
import { WORDS } from "../words.ts";
import { greeting } from "./greeting.ts";

/** Say a greeting, in the viewer's sandbox. */
export default defineHandler(greeting, {
    say: async () => WORDS,
});
