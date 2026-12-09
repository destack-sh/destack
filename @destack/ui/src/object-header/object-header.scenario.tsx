import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { Page, PageMain } from "../page/index.ts";
import { ObjectHeader } from "./object-header.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A project, with an icon and a color people choose. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`${plural(argument("count"), { one: "Project", other: "Projects" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the project is called. */
            name: field.string(schema.string()).labeled(t.context("label")`Name`),
            /** What the project delivers. */
            summary: field
                .string(schema.string())
                .optional()
                .labeled(t.context("label")`Summary`),
        },
        access: { permissions: { update: none() } },
        traits: [presentable({ subtitle: "summary", icon: true, color: true })],
    },
    (method) => ({ edit: method.update("update") }),
);

/** A project's head, its icon, name and summary each set in place. */
export const objectHeaderProject = defineScenario({
    of: ObjectHeader,
    name: "project",
    description: t`A project's head, its icon, name and summary each set in place.`,
    layout: "fullscreen",
    render: () => (
        <Page>
            <PageMain>
                <ObjectHeader
                    object={project}
                    row={{
                        id: "project-01996ab0-0000-7000-8000-000000000001",
                        scope: Scope.universe.id,
                        name: "Launch the new site",
                        summary: "Move the docs, the blog and the pricing page to the new design.",
                        icon: { icon: "rocket" },
                        color: "orange",
                    }}
                />
            </PageMain>
        </Page>
    ),
});

/** The tile that opens the icon's picker. */
const trigger = { role: "button", name: "Change icon" };

/** Show a project's head, then open its icon's picker on the icons. */
export const objectHeaderOpen = defineScenario({
    of: ObjectHeader,
    interaction: viewInteraction,
    name: "open",
    description: t`Show a project's head, then open its icon's picker on the icons.`,
    from: objectHeaderProject,
    parameters: {},
    when: [
        {
            click: trigger,
        },
    ],
});
