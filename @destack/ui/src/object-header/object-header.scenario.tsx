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
        title: t`${plural(argument("count"), { one: "project", other: "projects" })}`,
        scope: Scope.universe.id,
        fields: {
            /** What the project is called. */
            name: field.string(schema.string()).labeled(t.context("label")`name`),
            /** What the project delivers. */
            summary: field
                .string(schema.string())
                .optional()
                .labeled(t.context("label")`summary`),
        },
        access: { permissions: { write: none() } },
        traits: [presentable({ subtitle: "summary", icon: true, color: true })],
    },
    (method) => ({ edit: method.update() }),
);

/** A letter that nobody changes. */
const letter = defineObject({
    name: "letter",
    plural: "letters",
    title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
    scope: Scope.universe.id,
    fields: {
        /** What the letter is about. */
        subject: field.string(schema.string()).labeled(t.context("label")`subject`),
        /** What the letter says in short. */
        summary: field
            .string(schema.string())
            .optional()
            .labeled(t.context("label")`summary`),
    },
    access: { permissions: { read: none() } },
    traits: [presentable({ title: "subject", subtitle: "summary", icon: true, color: true })],
});

/** A project's head, its icon, name and summary each set in place. */
export const objectHeaderProject = defineScenario({
    of: ObjectHeader,
    name: "project",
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

/** A letter's head, whose icon, subject and summary people only read. */
export const objectHeaderFixed = defineScenario({
    of: ObjectHeader,
    interaction: viewInteraction,
    name: "fixed",
    layout: "fullscreen",
    render: () => (
        <Page>
            <PageMain>
                <ObjectHeader
                    object={letter}
                    row={{
                        id: "letter-01996ab0-0000-7000-8000-000000000001",
                        scope: Scope.universe.id,
                        subject: "Invoice for berth 14",
                        summary: "Three nights in June.",
                        icon: { icon: "receipt" },
                        color: "orange",
                    }}
                />
            </PageMain>
        </Page>
    ),
    then: [
        { count: { css: "[data-slot=page-icon] svg" }, is: 1 },
        { count: { text: "Three nights in June." }, is: 1 },
        { count: { css: "[data-slot=page-icon] button" }, is: 0 },
        { count: { css: "[contenteditable=true], input, textarea" }, is: 0 },
    ],
});

/** A project named after code. */
export const objectHeaderCode = defineScenario({
    of: ObjectHeader,
    name: "code",
    layout: "fullscreen",
    render: () => (
        <Page>
            <PageMain>
                <ObjectHeader
                    object={project}
                    row={{
                        id: "project-01996ab0-0000-7000-8000-000000000001",
                        scope: Scope.universe.id,
                        name: "Write `sorts()` into the release notes",
                        summary: null,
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
    from: objectHeaderProject,
    parameters: {},
    when: [
        {
            click: trigger,
        },
    ],
});
