import * as style from "@destack/style";
import { createSignal, type JSX, onSettled } from "@destack/view";

/** The style of the note, which no other module has. */
const styles = style.create({
    note: { width: "123px" },
});

/** Render a note, whose text the browser changes. */
export default function Note(): JSX.Element {
    // change the text in the browser
    const [text, setText] = createSignal("Rendered by the build");
    onSettled(() => {
        setText("Shown by the browser");
    });

    return <p {...style.attrs(styles.note)}>{text()}</p>;
}
