import { defineCollection } from "@destack/bridge/declare";
import { EventRecord } from "@destack/bridge/record";

/** The events of a public feed. */
export const feed = defineCollection({ name: "feed", records: [EventRecord] }, (method) => ({
    list: method.list(),
}));
