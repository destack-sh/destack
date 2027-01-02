import { Contact } from "@destack/access";
import { Markdown, Mention } from "@destack/object/markdown";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
import { Text } from "../text/index.ts";
import {
    ObjectChip,
    ObjectChipAvatar,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "./object-chip.tsx";

/** The chips of the long page: enough to show the cost of each chip's preview. */
const MANY_CHIPS = 200;

/** A note identifier that no note has. */
const MISSING_NOTE = "note-01996ab0-0000-7000-8000-0000000000ff";

/** A text in two languages, with a mention at the start of a line in each. */
const LANGUAGES = `## Bring the plan today.

Could you send me the photos from Saturday? I want to put them on the page for the team today.

هل يمكنك أن ترسل لي الصور من يوم السبت؟ أريد أن أضعها على صفحة الفريق اليوم.

NOTE has the plan.

NOTE فيها الخطة.

- Bring the plan.

  The plan is on the table.

- أحضر الخطة.

  الخطة على الطاولة.

- [x] Ask the printer.
- [ ] اسأل المطبعة.

> Do not change the size.

> لا تغير المقاس.

| Paper | ورق |
|:------|----:|
| Plain. | عادي. |

\`\`\`
margin(5);
\`\`\`
`;

/** Two notes mentioned in a sentence, one tinted by its color, one plain. */
export const objectChipNotes = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "notes",
    parameters: {},
    render: () => <Mentions />,
    when: WIKI_CALLS,
    then: [
        { count: { text: "Incidents" }, is: 1 },
        { count: { text: "Deploys" }, is: 1 },
    ],
});

/** A mention at the start of a line, in a text of two languages. */
export const objectChipLanguages = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "languages",
    parameters: {},
    render: () => <Languages />,
    when: WIKI_CALLS,
    then: [{ count: { text: "Incidents" }, is: 2 }],
});

/** Show a note's preview while a person points at its chip. */
export const objectChipPreview = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "preview",
    from: objectChipNotes,
    parameters: {},
    when: [{ pointerMove: { text: "Incidents" } }, { wait: 900 }],
    then: [
        {
            count: { text: "Anything that breaks the product for people, until it is fixed." },
            is: 1,
        },
    ],
});

/** A mention of a note the reader cannot read, shown with a lock. */
export const objectChipMissing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "missing",
    parameters: {},
    render: () => <Missing />,
    when: WIKI_CALLS,
    then: [
        { count: { text: "No access" }, is: 1 },
        { count: { css: "[data-slot=object-chip-icon] [data-slot=icon]" }, is: 1 },
    ],
});

/** Contacts by name and address, in a narrow row and with room. */
export const objectChipContacts = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "contacts",
    parameters: {},
    render: () => <Contacts />,
    then: [
        { count: { css: "[data-slot=object-chip-title]" }, is: 5 },
        { count: { css: "[data-slot=object-chip-address]" }, is: 4 },
    ],
});

/** A long page of chips, each with its preview, anchoring none of them while all stay closed. */
export const objectChipMany = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "many",
    parameters: {},
    render: () => <ManyMentions />,
    when: WIKI_CALLS,
    then: [
        { count: { css: "[data-slot=object-chip-title]" }, is: MANY_CHIPS },
        { count: { css: "[data-anchor-name]" }, is: 0 },
    ],
});

/** Render the space's two notes in turns as many chips. */
function ManyMentions(): JSX.Element {
    // read the notes by title
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));
    const chips = () => Array.from({ length: MANY_CHIPS / 2 }, () => notes()).flat();

    return (
        <p>
            <For each={chips()}>
                {(each) => (
                    <ObjectChip reference={note.reference(each.scope, each.id)}>
                        <ObjectChipTrigger>
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                )}
            </For>
        </p>
    );
}

/** Render contacts with short and long names and addresses, first narrow, then with room. */
function Contacts(): JSX.Element {
    return (
        <div>
            <div style={{ width: "224px" }}>
                <p>
                    <ContactChip name="Mara Lind" address="mara@example.org" />
                </p>
                <p>
                    <ContactChip name="Mara Lind" address="mara.lind.studio@post.example.org" />
                </p>
                <p>
                    <ContactChip
                        name="Maximiliane von Hohenberg"
                        address="maximiliane.hohenberg@example.org"
                    />
                </p>
                <p>
                    <ContactChip address="maximiliane.hohenberg@example.org" />
                </p>
            </div>
            <p>
                Ask <ContactChip name="Al" address="maximiliane.hohenberg@example.org" /> first.
            </p>
        </div>
    );
}

/** Render a contact's chip. */
function ContactChip(properties: {
    /** The contact's name. */
    readonly name?: string;
    /** The contact's address. */
    readonly address: string;
}): JSX.Element {
    const reference = () => Contact.subject(Contact.email(properties.address));

    return (
        <ObjectChip reference={reference()} name={properties.name}>
            <ObjectChipTrigger variant="plain">
                <ObjectChipAvatar />
                <ObjectChipTitle />
            </ObjectChipTrigger>
        </ObjectChip>
    );
}

/** Render a chip of a note that does not exist. */
function Missing(): JSX.Element {
    // read a note for its space
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ limit: 1 }));

    return (
        <p>
            Read{" "}
            <For each={notes()}>
                {(each) => (
                    <ObjectChip reference={note.reference(each.scope, MISSING_NOTE)}>
                        <ObjectChipTrigger variant="plain">
                            <ObjectChipIcon />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                    </ObjectChip>
                )}
            </For>{" "}
            first.
        </p>
    );
}

/** Render the text in two languages, with a note at the start of two lines. */
function Languages(): JSX.Element {
    // mention the first note
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" }, limit: 1 }));

    return (
        <For each={notes()}>
            {(each) => {
                const mention = Mention.markdown(note.reference(each.scope, each.id), each.title);

                return <Text blocks={Markdown.parse(LANGUAGES.replaceAll("NOTE", mention))} />;
            }}
        </For>
    );
}

/** Render the space's notes in a sentence, tinted first, then plain. */
function Mentions(): JSX.Element {
    // read the notes by title
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));

    return (
        <p>
            Read{" "}
            <For each={notes()}>
                {(each, index) => (
                    <ObjectChip reference={note.reference(each.scope, each.id)}>
                        <ObjectChipTrigger variant={index() === 0 ? "tint" : "plain"}>
                            <ObjectChipIcon />
                            <ObjectChipTitle />
                        </ObjectChipTrigger>
                        <ObjectChipPreview />
                    </ObjectChip>
                )}
            </For>{" "}
            before Friday.
        </p>
    );
}
