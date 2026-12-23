import { defineHandler } from "@destack/object";
import { space } from "./space.ts";

/** Rename a space. */
export default defineHandler(space, { rename: (call) => call.update({ name: call.input.name }) });
