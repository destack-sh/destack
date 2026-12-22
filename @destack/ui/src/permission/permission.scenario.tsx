import type { RolePermission } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { ItemGroup } from "../item/index.ts";
import { term } from "../test/term.ts";
import { article } from "../test/wiki.ts";
import { type PermissionApp, PermissionButton, PermissionList } from "./permission.tsx";

/** The wiki with its two types. */
const APPS: readonly PermissionApp[] = [
    {
        packageId: article.typeReference.packageId,
        title: "Wiki",
        icon: "book-open",
        types: [article, term],
    },
];

/** What an editor of the wiki has. */
const EDITOR: readonly RolePermission[] = ["read", "comment", "write"].map((name) => ({
    packageId: article.typeReference.packageId,
    type: null,
    name,
}));

/** The access of an editor, by app. */
export const permissionEditor = defineScenario({
    of: PermissionList,
    name: "editor",
    render: () => (
        <ItemGroup variant="inset">
            <PermissionList apps={APPS} value={EDITOR} onValueChange={() => {}} />
        </ItemGroup>
    ),
});

/** The access of an editor in one line. */
export const permissionLine = defineScenario({
    of: PermissionButton,
    name: "line",
    render: () => <PermissionButton apps={APPS} value={EDITOR} />,
});
