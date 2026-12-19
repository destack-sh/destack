import { note } from "./wiki.ts";
import { term } from "@destack/object";
import { type JSX, useClient } from "@destack/view";
import { PageMain } from "../../src/page/index.ts";
import {
    ObjectPhase,
    ObjectPhaseSection,
    ObjectPhaseTitle,
} from "../../src/object-phase/object-phase.tsx";

/** Render the wiki's notes and terms in the phase the address picks. */
export default function Phases(): JSX.Element {
    const client = useClient({ note, term });

    return (
        <ObjectPhase>
            {/* Phase */}
            <h1>
                <ObjectPhaseTitle />
            </h1>

            {/* Each type's objects in it */}
            <PageMain>
                <ObjectPhaseSection collection={client.note} />
                <ObjectPhaseSection collection={client.term} />
            </PageMain>
        </ObjectPhase>
    );
}
