import type { JSX } from "@destack/view";
import Note from "./islands/note.tsx";

/** Render the page's heading and the note. */
export default function About(): JSX.Element {
    return (
        <>
            <h1>About</h1>
            <Note />
        </>
    );
}
