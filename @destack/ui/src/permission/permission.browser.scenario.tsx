import { principal, type RolePermission, WILDCARD } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ItemGroup } from "../item/index.ts";
import { term } from "../test/term.ts";
import { article, wiki } from "../test/wiki.ts";
import { type PermissionGroup, PermissionLevel, PermissionList } from "./permission.tsx";

/** The wiki with its two types. */
const WIKI: PermissionGroup = {
    packageId: article.typeReference.packageId,
    title: "Wiki",
    icon: "book-open",
    types: [article, term],
};

/** The wiki beside a package that cannot be read. */
const MISSING: readonly PermissionGroup[] = [
    WIKI,
    {
        packageId: principal.user.typeReference.packageId,
        title: "Letters",
        icon: "mail",
        types: null,
    },
];

/** What an editor of the wiki has. */
const EDITOR: readonly RolePermission[] = ["read", "comment", "write"].map((name) => ({
    packageId: article.typeReference.packageId,
    type: null,
    name,
}));

/** Every permission on every type. */
const EVERYTHING: RolePermission = { packageId: null, type: null, name: WILDCARD };

/** Give a role a level on an app, then set one of its types apart. */
export const permissionListGive = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "permissions",
    parameters: {},
    render: () => <Permissions />,
    when: [
        { click: { role: "button", name: "Wiki: No access" } },
        {
            click: { role: "menuitemradio", name: "Can edit" },
            then: [{ count: { role: "button", name: "Wiki: Can edit" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Wiki" },
            then: [{ count: { role: "button", name: "Articles: Can edit" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Articles" },
            then: [{ state: "checked", of: { role: "switch", name: "View" }, is: true }],
        },
        {
            click: { role: "switch", name: "Share" },
            then: [
                { count: { role: "button", name: "Articles: Custom" }, is: 1 },
                { count: { role: "button", name: "Wiki: Custom" }, is: 1 },
                { count: { role: "button", name: "Terms: Can edit" }, is: 1 },
            ],
        },
    ],
});

/** List a package that cannot be read, with no level for a role but one with everything. */
export const permissionListMissing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "permissionsMissing",
    parameters: {},
    render: () => (
        <ItemGroup variant="inset">
            <PermissionList groups={MISSING} value={EDITOR} onValueChange={() => {}} />
            <PermissionLevel groups={MISSING} value={EDITOR} />
            <PermissionLevel groups={MISSING} value={[EVERYTHING]} />
            <PermissionLevel groups={MISSING} value={[{ ...EVERYTHING, mode: "approval" }]} />
        </ItemGroup>
    ),
    then: [
        { count: { text: "Letters" }, is: 1 },
        { count: { role: "button", name: "Letters" }, is: 0 },
        { count: { role: "button", name: "Wiki: Can edit" }, is: 1 },
        { count: { text: "Not available" }, is: 3 },
        { count: { text: "Full access" }, is: 1 },
    ],
});

/** Render the permissions of a role on an app of two types. */
function Permissions(): JSX.Element {
    const [value, setValue] = createSignal<readonly RolePermission[]>([], { ownedWrite: true });

    return (
        <PermissionList
            groups={[WIKI]}
            value={value()}
            onValueChange={(next) => setValue(() => next)}
        />
    );
}
