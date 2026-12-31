import { type Message, plural, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { For, useLocale } from "@destack/view";
import { bufferOf } from "./content";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Contact, ContactKind } from "./object";
import { Face, ObjectRow, part, RowGroup, RowList } from "./part";

/** The views of your contacts. */
const VIEWS: readonly AppView[] = [
    { name: "all", icon: "contact", title: t.context("title")`All contacts` },
    { name: "person", icon: "circle-user", title: t.context("title")`People` },
    { name: "agent", icon: "bot", title: t.context("title")`Agents` },
    { name: "company", icon: "building-2", title: t.context("title")`Companies` },
];

/** The title of each group, in the order the list shows them. */
const GROUPS: readonly (readonly [kind: ContactKind, title: Message])[] = [
    ["person", t.context("title")`People`],
    ["agent", t.context("title")`Agents`],
    ["company", t.context("title")`Companies`],
];

/** Draw Contacts: the people, agents and companies you work with. */
export function Contacts() {
    // group the contacts of the view
    const demo = useDemo();
    const locale = useLocale();
    const groups = () => {
        const view = demo().view() ?? "all";

        return GROUPS.filter(([kind]) => view === "all" || view === kind)
            .map(
                ([kind, title]) =>
                    [
                        title,
                        demo()
                            .space.contacts.all()
                            .filter((contact) => contact.kind === kind),
                    ] as const,
            )
            .filter(([, contacts]) => contacts.length > 0);
    };

    // count the open tasks of a contact, nothing for none
    const tasksOf = (id: string) => {
        const open = demo()
            .space.tasks.all()
            .filter(({ assignee, state }) => assignee === id && state !== "done").length;

        return open === 0
            ? ""
            : locale().render(t`${plural(open, { one: "# open task", other: "# open tasks" })}`);
    };

    // create a contact and open it
    const create = () => {
        // fill the contact
        const { space: store } = demo();
        const contact: Contact = {
            type: "contact",
            body: bufferOf(""),
            kind: "person",
            id: store.newId(),
            title: locale().render(t.context("title")`New contact`),
            role: locale().render(t.context("label")`Friend`),
            address: "",
            hue: "orange",
            mark: null,
        };
        store.contacts.add(contact);
        demo().open(contact);
    };

    return (
        <AppFrame
            views={VIEWS}
            create={{ label: t.context("action")`New contact`, run: create }}
            types={["contact"]}
        >
            <RowList>
                <For each={groups()}>
                    {([title, contacts]) => (
                        <>
                            <RowGroup count={contacts.length}>{locale().render(title)}</RowGroup>
                            <For each={contacts}>
                                {(contact) => (
                                    <ObjectRow object={contact}>
                                        <Face contact={contact} />
                                        <span {...style.attrs(part.line, part.grow)}>
                                            {contact.title}
                                        </span>
                                        <span {...style.attrs(part.quiet, part.fixed, part.wide)}>
                                            {contact.role}
                                        </span>
                                        <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                                            {tasksOf(contact.id)}
                                        </span>
                                    </ObjectRow>
                                )}
                            </For>
                        </>
                    )}
                </For>
            </RowList>
        </AppFrame>
    );
}
