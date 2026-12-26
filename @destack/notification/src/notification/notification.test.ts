import { expect, refusal, test } from "@destack/test";
import { PackageVersion } from "@destack/package";
import { ObjectTypeReference } from "@destack/sync";
import { document, draft, draftDue, edit, folder, release, review, status } from "../test/notes.ts";
import { NotificationDescription, NotificationState, NotificationType } from "./notification.ts";
import { change, mention, spaceShare } from "../object/index.ts";

/** The refusal of a notification that names a type of another package. */
function invalid(name: string, reference: ObjectTypeReference): readonly string[] {
    const key = ObjectTypeReference.key(reference);

    return [
        "BAD_REQUEST",
        "NOTIFICATION_INVALID",
        `notification '${name}' is invalid: names '${key}' of another package`,
    ];
}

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

test("refuse a notification that names another package's types", async () => {
    // describe notifications of an app that call, follow, tell of and count the documents' types
    const owner = PackageVersion.parse({
        id: "package-019f5530-8000-7000-8000-0000000000f7",
        name: "@example/cards",
        version: "2026.10.0",
    });
    const { on: _, ...told } = edit.describe();
    const call = { ...draft.typeReference, method: "create", input: {}, inputs: [] };
    const type = document.typeReference;
    const audience = { kind: "creator" };
    const described = [
        { ...told, actions: [{ name: "draft.create", title: told.title, call }] },
        edit.describe(),
        draftDue.describe(),
        { ...told, while: { object: "any", rows: { object: type, by: "parent" }, audience } },
    ];

    // refuse each, naming the type
    const refused = await Promise.all(
        described.map((each) =>
            refusal(async () =>
                NotificationType.of(NotificationDescription.parse({ ...each, package: owner })),
            ),
        ),
    );
    expect(refused).toEqual([
        invalid(edit.name, draft.typeReference),
        invalid(edit.name, type),
        invalid(draftDue.name, draft.typeReference),
        invalid(edit.name, type),
    ]);

    // take the ones of their own package, and the engine's on the types of builtin packages
    const own = [edit, draftDue, spaceShare].map((each) => NotificationType.of(each.describe()));
    expect(own).toEqual([edit, draftDue, spaceShare]);
});
