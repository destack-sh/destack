import { type JSX, Show, useClient, useLink, useQuery } from "@destack/view";
import { letter } from "./letter.ts";
import { letterRoutes, wiki } from "./wiki.ts";

/** Render one letter: the way back, its title and how it begins. */
export default function LetterPage(properties: {
    /** The letter the address names. */
    readonly parameters: { readonly letter: { readonly id: string } };
}): JSX.Element {
    // follow the letter the address names
    const client = useClient({ letter });
    const link = useLink(wiki);
    const identifier = () => letter.identifier(properties.parameters.letter.id);
    const rows = useQuery(() => client.letter.findMany({ where: { id: identifier() } }));

    return (
        <Show when={rows()[0]}>
            {(row) => (
                <article>
                    <a {...link({ route: letterRoutes.list, parameters: {} })}>Letters</a>
                    <h1>{row().title}</h1>
                    <p>{row().excerpt}</p>
                </article>
            )}
        </Show>
    );
}
