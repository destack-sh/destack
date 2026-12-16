import { expect, test } from "@destack/test";
import { change, release, review, status } from "../test/notes.ts";
import { changed, mentioned } from "../object/index.ts";

test("hold rules by revision kind and field", () => {
    // a field rule holds once the field changes to a value, and a creation sets every field
    const renamed = { title: { before: "Plan", after: "Launch" } };
    const published = { state: { before: "publishing", after: "published" } };
    const failed = { state: { before: "publishing", after: "failed" } };
    expect([
        change.holds({ kind: "update" }, renamed),
        change.holds({ kind: "update" }, published),
        change.holds({ kind: "create" }, { title: { before: null, after: "Plan" } }),
        review.holds({ kind: "create" }, {}),
        review.holds({ kind: "update" }, { reviewer: { before: "bob", after: null } }),
    ]).toEqual([true, false, true, false, false]);

    // a value rule holds only for its value, absent fields counting as null on creation
    expect([
        release.holds({ kind: "update" }, published),
        release.holds({ kind: "update" }, failed),
        release.holds({ kind: "create" }, {}),
        status.holds({ kind: "update" }, failed),
    ]).toEqual([true, false, false, true]);

    // the engine's rules hold for every update, and for any change
    expect([
        changed.holds({ kind: "create" }, {}),
        changed.holds({ kind: "update" }, renamed),
        mentioned.holds({ kind: "create" }, {}),
        mentioned.holds({ kind: "update" }, {}),
    ]).toEqual([false, true, true, true]);
});
