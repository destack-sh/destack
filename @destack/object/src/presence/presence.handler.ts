import { ObjectError } from "../error/error.ts";
import { defineHandler } from "../declare/handler.ts";
import { PLACE_BYTES, presence } from "./presence.ts";

/** Record where a person is. */
export default defineHandler(presence, {
    create: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
    update: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
    set: { handle: (call, next) => next(requirePlace(call, call.input.place)) },
});

/** Refuse a place past its bytes, returning the call unchanged. */
function requirePlace<Call>(call: Call, place: unknown): Call {
    const bytes = new TextEncoder().encode(JSON.stringify(place ?? null)).length;
    if (bytes > PLACE_BYTES) {
        throw ObjectError.of(
            "PRESENCE_INVALID",
            `presence place is invalid: must take at most ${PLACE_BYTES} bytes`,
        );
    }

    return call;
}
