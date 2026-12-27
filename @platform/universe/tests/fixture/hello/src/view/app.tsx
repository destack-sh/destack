import { type JSX, lazy, Loading } from "@destack/view";

/** The note, a module of its own. */
const Note = lazy(() => import("./islands/note.tsx"));

/** Render the start view's heading and the note. */
export default function App(): JSX.Element {
    return (
        <>
            <h1>Hello</h1>
            <Loading fallback={null}>
                <Note />
            </Loading>
        </>
    );
}
