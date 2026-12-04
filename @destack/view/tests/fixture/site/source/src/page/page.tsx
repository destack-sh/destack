import { createSignal } from "@destack/view";
import logo from "../logo.png";

/** Render a page's heading with a counter that hydrates. */
export function Page(properties: { readonly title: string }) {
    const [count, setCount] = createSignal(0);

    return (
        <main>
            <h1>{properties.title}</h1>
            <img alt="" src={logo.src} />
            <button onClick={() => setCount(count() + 1)}>Count: {count()}</button>
        </main>
    );
}
