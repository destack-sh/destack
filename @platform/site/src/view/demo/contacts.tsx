import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { For, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Contact } from "./object";
import { Face, ObjectRow, part, RowGroup, RowList } from "./part";

/** The views of your contacts. */
const VIEWS: readonly AppView[] = [
    { name: "all", icon: "contact", title: t.context("title")`All contacts` },
];

/** Report whether a contact is you or an assistant of yours. */
function isOwn({ id, mark }: Contact): boolean {
    return id === "florian" || mark !== null;
}

/** Draw Contacts: you and your assistants, then the people you work with. */
export function Contacts() {
    // keep you and your assistants apart
    const demo = useDemo();
    const locale = useLocale();
    const groups = () => {
        const all = demo().space.contacts.all();

        // yours, then the others, each once it has a contact
        const sections: readonly (readonly [Message, readonly Contact[]])[] = [
            [t.context("title")`You and your assistants`, all.filter(isOwn)],
            [t.context("title")`People`, all.filter((contact) => !isOwn(contact))],
        ];

        return sections.filter(([, contacts]) => contacts.length > 0);
    };

    // create a contact and open it
    const create = () => {
        // fill the contact
        const { space: store } = demo();
        const contact: Contact = {
            type: "contact",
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
                                        <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                                            {contact.role}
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
