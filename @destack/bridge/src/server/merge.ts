import type { FieldRevision } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import { pick, type RecordMapping } from "./mapping.ts";

/** A three-way merge of an object and its record. */
export class RecordMerge {
    /** The changes for the object. */
    readonly objectValues: JsonObject;
    /** The changes for the record. */
    readonly recordValues: JsonObject;
    /** The values of the object that won over the record. */
    readonly overrides: Readonly<Record<string, FieldRevision>>;

    /** Merge two sets of values by their last common values. */
    constructor(
        mapping: RecordMapping,
        values: {
            /** The last common values. */
            readonly base: JsonObject;
            /** The values of the object. */
            readonly ours: JsonObject;
            /** The values of the record. */
            readonly theirs: JsonObject;
        },
        options: {
            /** The fields to merge. */
            readonly fields: readonly string[];
            /** The fields that people can change. */
            readonly writable: readonly string[];
            /** Whether the object wins a conflict. */
            readonly isOurs: boolean;
        },
    ) {
        // find the changes of each side
        const { base, ours, theirs } = values;
        const { fields, writable, isOurs } = options;
        const there = fields.filter((name) => !mapping.isEqual(name, theirs[name], base[name]));
        const here = fields.filter(
            (name) => writable.includes(name) && !mapping.isEqual(name, ours[name], base[name]),
        );

        // split the changes, conflicts to the winner
        const objectFields = there.filter((name) => !isOurs || !here.includes(name));
        const recordFields = here.filter(
            (name) =>
                (isOurs || !there.includes(name)) &&
                !mapping.isEqual(name, ours[name], theirs[name]),
        );
        this.objectValues = pick(theirs, objectFields);
        this.recordValues = pick(ours, recordFields);
        this.overrides = Object.fromEntries(
            recordFields
                .filter((name) => there.includes(name))
                .map((name) => [name, { before: theirs[name] ?? null, after: ours[name] ?? null }]),
        );
    }
}
