import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, weight } from "@destack/theme/tokens.stylex";
import { Header, HeaderTitle } from "../header/index.ts";
import { Glyph } from "../glyph/index.ts";
import {
    Page,
    PageAside,
    PageDescription,
    PageHeader,
    PageIcon,
    PageMain,
    PageTitle,
} from "./page.tsx";

/** The styles of the example: a framed screen, its title and its muted labels. */
const styles = style.create({
    screen: {
        display: "flex",
        flexDirection: "column",
        height: "28rem",
    },
    title: {
        margin: 0,
        fontWeight: weight.semibold,
    },
    label: {
        margin: 0,
        color: color.mutedForeground,
        fontWeight: weight.medium,
    },
});

/** An issue's page: what it says, with its properties beside it. */
export const pageIssue = defineScenario({
    of: Page,
    name: "issue",
    description: t`An issue's page with its description, and its properties beside it.`,
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Header>
                <HeaderTitle>Fix the login redirect</HeaderTitle>
            </Header>
            <Page {...properties}>
                <PageMain>
                    <h1 {...style.attrs(text["2xl"], styles.title)}>Fix the login redirect</h1>
                    <p>People who sign in from a shared link land on the start page instead.</p>
                </PageMain>
                <PageAside>
                    <section>
                        <h3 {...style.attrs(styles.label)}>Status</h3>
                        <p>In progress</p>
                    </section>
                    <section>
                        <h3 {...style.attrs(styles.label)}>Assignee</h3>
                        <p>Ada</p>
                    </section>
                </PageAside>
            </Page>
        </div>
    ),
});

/** A project's page head: its icon, its name and what it delivers. */
export const pageHeader = defineScenario({
    of: PageHeader,
    name: "header",
    description: t`A project's page head with its icon, its name and what it delivers.`,
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Page>
                <PageMain>
                    <PageHeader {...properties}>
                        <PageIcon>
                            <Glyph glyph={{ icon: "rocket" }} size="xl" />
                        </PageIcon>
                        <PageTitle>Launch the new site</PageTitle>
                        <PageDescription>
                            Move the docs, the blog and the pricing page to the new design by
                            spring.
                        </PageDescription>
                    </PageHeader>
                </PageMain>
            </Page>
        </div>
    ),
});

/** A notebook's settings in a column a form's width. */
export const pageMainNotebookSettings = defineScenario({
    of: PageMain,
    name: "notebookSettings",
    description: t`A notebook's settings in a column a form's width.`,
    layout: "fullscreen",
    render: (properties) => (
        <div {...style.attrs(text.sm, styles.screen)}>
            <Page>
                <PageMain {...properties}>
                    <h1 {...style.attrs(text["2xl"], styles.title)}>Notebook</h1>
                    <p>Sort notes by when they last changed, and archive them after 30 days.</p>
                </PageMain>
            </Page>
        </div>
    ),
});
