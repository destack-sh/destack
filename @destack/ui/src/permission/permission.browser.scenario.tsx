import type { RolePermission } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { term } from "../test/term.ts";
import { article, wiki } from "../test/wiki.ts";
import { PermissionList } from "./permission.tsx";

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

/** Render the permissions of a role on an app of two types. */
function Permissions(): JSX.Element {
    const [value, setValue] = createSignal<readonly RolePermission[]>([], { ownedWrite: true });

    return (
        <PermissionList
            groups={[
                {
                    packageId: article.typeReference.packageId,
                    title: "Wiki",
                    icon: "book-open",
                    types: [article, term],
                },
            ]}
            value={value()}
            onValueChange={(next) => setValue(() => next)}
        />
    );
}
