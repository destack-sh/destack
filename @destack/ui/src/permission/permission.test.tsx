import type { RolePermission } from "@destack/access";
import { expect, test } from "@destack/test";
import { createMemo, flush } from "@destack/view";
import { render } from "@destack/view/test";
import { term } from "../test/term.ts";
import { article } from "../test/wiki.ts";
import { type PermissionGroup, PermissionLevel, PermissionList } from "./permission.tsx";

/** What an editor of the wiki has. */
const EDITOR: readonly RolePermission[] = ["read", "comment", "write"].map((name) => ({
    packageId: article.typeReference.packageId,
    type: null,
    name,
}));

test("wait for a slow package", async () => {
    // list a package that is read beside one that is there
    const answer = Promise.withResolvers<PermissionGroup["types"]>();
    const { container } = render(() => {
        const types = createMemo(() => answer.promise);
        const { packageId } = article.typeReference;
        const groups: readonly PermissionGroup[] = [
            {
                packageId,
                title: "Wiki",
                icon: "book-open",
                get types() {
                    return types();
                },
            },
            { packageId: null, title: "Space", icon: "settings", types: [term] },
        ];

        return (
            <>
                <PermissionList groups={groups} value={EDITOR} />
                <p>
                    <PermissionLevel groups={groups} value={EDITOR} />
                </p>
            </>
        );
    });
    const shown = () => ({
        text: container.textContent,
        waiting: container.querySelectorAll("[data-slot=skeleton]").length,
    });

    // expect its name alone, then its level
    const before = shown();
    answer.resolve([article, term]);
    await answer.promise;
    flush();
    expect({ before, after: shown() }).toEqual({
        before: { text: "WikiSpaceCan edit", waiting: 2 },
        after: { text: "WikiCan editSpaceCan editCan edit", waiting: 0 },
    });
});
