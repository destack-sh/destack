import { Contact } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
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
