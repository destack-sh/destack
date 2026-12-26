import { defineHandler } from "@destack/object";
import { greeting } from "./greeting.ts";

/** Say a greeting. */
export default defineHandler(greeting, {
    say: async () => "hello from the server",
});
