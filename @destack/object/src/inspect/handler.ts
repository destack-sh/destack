import type { ObjectHandlerDescription, ObjectHandler } from "../declare/index.ts";

/** Describe a handler by the phases it attaches to each method of its object type. */
export function describeHandler(handler: ObjectHandler): ObjectHandlerDescription {
    return handler.describe();
}
