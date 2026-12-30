import { principal, type RolePermission } from "@destack/access";
import { expect, test } from "@destack/test";
import { term } from "../test/term.ts";
import { article } from "../test/wiki.ts";
import { TypeAccess } from "./access.ts";

/** The wiki's package. */
const { packageId } = article.typeReference;

/** Read what permissions give on the wiki. */
const read = (value: readonly RolePermission[]) =>
    new TypeAccess([article, term], packageId, value);

test("give an app each of its levels", () => {
    // read back each level given, on the app and on its types
    const access = read([]);
    expect(access.level()).toBe("none");
    for (const level of access.levels()) {
        const given = read(access.withLevel(level));
        expect(given.level()).toBe(level);
        expect(given.level(article)).toBe(level);
    }

    // write out full access, as a role stores each permission by its name
    const names = [...new Set([...article.grantable, ...term.grantable])];
    expect(access.withLevel("manager")).toEqual(
        names.map((name) => ({ packageId, type: null, name })),
    );
});

test("set a type apart from its app and back", () => {
    // take one type's access, leaving the other's
    const editor = read(read([]).withLevel("editor"));
    const apart = read(editor.withLevel("none", term));
    expect([apart.level(), apart.level(article), apart.level(term)]).toEqual([
        "custom",
        "editor",
        "none",
    ]);

    // give it back, as the app's level again
    expect(apart.withLevel("editor", term)).toEqual(editor.value);
});

test("include viewing and creating in editing", () => {
    // fix what editing includes, but not sharing
    const editor = read(read([]).withLevel("editor"));
    expect(["read", "create", "share"].map((name) => editor.isIncluded(article, name))).toEqual([
        true,
        true,
        false,
    ]);

    // give one permission beyond the level
    const custom = read(editor.withPermission(article, "share", true));
    expect(custom.level(article)).toBe("custom");
    expect(read(custom.withPermission(article, "share", false)).value).toEqual(editor.value);
});

test("keep the permissions of other apps", () => {
    const other: RolePermission = { ...principal.user.typeReference, name: "read" };
    expect(read(read([other]).withLevel("viewer")).withLevel("none")).toEqual([other]);
});

test("keep approvals while changing another type", () => {
    // let a role edit articles on approval
    const waiting: RolePermission = { ...article.typeReference, name: "write", mode: "approval" };
    const access = read([waiting]);
    expect([access.level(article), access.isOnApproval(article, "write")]).toEqual([
        "custom",
        true,
    ]);

    // keep that as terms get a level, and as articles get another permission
    const terms = read(access.withLevel("viewer", term));
    expect(terms.value).toEqual([waiting, { ...term.typeReference, name: "read" }]);
    const shared = read(terms.withPermission(article, "share", true));
    expect(shared.isOnApproval(article, "write")).toBe(true);
});

test("raise one type and keep what the app has", () => {
    // keep the level on the whole app, which types it adds later get too
    const viewer = read([]).withLevel("viewer");
    const raised = read(viewer).withLevel("editor", article);
    expect(raised.slice(0, viewer.length)).toEqual(viewer);
    expect([read(raised).level(article), read(raised).level(term)]).toEqual(["editor", "viewer"]);
});

test("give types of a shared package nothing beside them", () => {
    // give a level on one type of a package, leaving the package's others
    const access = new TypeAccess([article], null, []);
    const given = access.withLevel("manager");
    expect(given).toEqual(article.grantable.map((name) => ({ ...article.typeReference, name })));
    expect(new TypeAccess([term], null, given).level()).toBe("none");

    // take it again, leaving a permission on another type
    const other: RolePermission = { ...term.typeReference, name: "read" };
    expect(new TypeAccess([article], null, [...given, other]).withLevel("none")).toEqual([other]);
});
