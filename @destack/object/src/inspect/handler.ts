import type { HandlerDescription, ObjectHandler } from "../declare/index.ts";

/** Describe a handler by the phases it attaches to each method of its object type. */
export function describeHandler(handler: ObjectHandler): HandlerDescription {
    return handler.describe();
}
