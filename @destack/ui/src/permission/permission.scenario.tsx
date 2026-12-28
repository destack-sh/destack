import type { RolePermission } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { ItemGroup } from "../item/index.ts";
import { term } from "../test/term.ts";
import { article } from "../test/wiki.ts";
import { type PermissionApp, PermissionLevel, PermissionList } from "./permission.tsx";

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

/** The level of an editor. */
export const permissionLevel = defineScenario({
    of: PermissionLevel,
    name: "level",
    render: () => <PermissionLevel apps={APPS} value={EDITOR} />,
});
