import { expect, test } from "@destack/test";
import { Subject } from "../call/subject.ts";
import { ObjectReference, ObjectTypeReference } from "./reference.ts";

/** The package every reference here belongs to. */
const packageId = ObjectReference.shape.packageId.parse(
    "package-01996ab0-0000-7000-8000-000000000009",
);

test("store a reference", () => {
    const composite = ObjectReference.composite("target");
    const article = { packageId, type: "article", scope: "space-1", id: "article-1" };
    const row = composite.write("target", article);

    expect([row, composite.read(row), composite.read(composite.write("target", null))]).toEqual([
        {
            targetPackageId: packageId,
            targetType: "article",
            targetScope: "space-1",
            targetId: "article-1",
        },
        article,
        null,
    ]);
});

test("compare object types", () => {
    const article = { packageId, type: "article" };
    const other = ObjectReference.shape.packageId.parse(
        "package-01996ab0-0000-7000-8000-000000000008",
    );
    const others = [{ ...article }, { ...article, type: "note" }, { ...article, packageId: other }];
    expect(others.map((each) => ObjectTypeReference.isSame(article, each))).toEqual([
        true,
        false,
        false,
    ]);
});

test("store a subject", () => {
    const composite = Subject.composite("subject");
    const team = { packageId, type: "team", scope: "space-1", id: "team-1" };
    const members = { ...team, relation: "member" };

    expect([
        composite.read(composite.write("subject", members)),
        composite.read(composite.write("subject", team)),
        composite.write("subject", team),
    ]).toEqual([
        members,
        team,
        {
            subjectPackageId: packageId,
            subjectType: "team",
            subjectScope: "space-1",
            subjectId: "team-1",
            subjectRelation: null,
        },
    ]);
});
