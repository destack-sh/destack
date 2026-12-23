import { expect, test } from "@destack/test";
import { draft, edit, folder, release, review, status } from "../test/notes.ts";
import { NotificationState } from "./notification.ts";
import { change, mention } from "../object/index.ts";

test("hold rules by revision kind and field", () => {
    // a field rule holds once the field changes to a value, and a creation sets every field
    const renamed = { title: { before: "Plan", after: "Launch" } };
    const published = { state: { before: "publishing", after: "published" } };
    const failed = { state: { before: "publishing", after: "failed" } };
    expect([
        edit.holds({ kind: "update" }, renamed),
        edit.holds({ kind: "update" }, published),
        edit.holds({ kind: "create" }, { title: { before: null, after: "Plan" } }),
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
        change.holds({ kind: "create" }, {}),
        change.holds({ kind: "update" }, renamed),
        mention.holds({ kind: "create" }, {}),
        mention.holds({ kind: "update" }, {}),
    ]).toEqual([false, true, true, true]);
});

test("refuse a parent for the notices of an object that is no scope", () => {
    const state = {
        object: folder,
        parent: { object: draft, where: {} },
        audience: { kind: "creator" },
    } as const;
    expect(() => NotificationState.describe("folderOpen", state, [folder.package.id])).toThrow(
        new TypeError("state of 'folderOpen' has a parent for objects that are no scope"),
    );
});
