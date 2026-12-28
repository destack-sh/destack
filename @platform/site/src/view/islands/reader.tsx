import { onSettled, useEnvironment } from "@destack/view";
import { createEventListener } from "@destack/view/primitives/event-listener";
import { playVideo } from "../reader/media";
import { scrollAfterLayout } from "../reader/reader";

/** Play the article's videos and scroll to the heading the address has. */
export default function ReaderBehavior() {
    // read the page's environment
    const environment = useEnvironment();

    // play videos once the article is in place
    onSettled(() => {
        // find the article
        const article = document.querySelector<HTMLElement>("article[data-page-source]");
        if (article === null) {
            throw new TypeError("the reader rendered without its article");
        }

        // play its videos until the island goes
        article.addEventListener("click", playVideo);

        return () => article.removeEventListener("click", playVideo);
    });

    // align direct links once the webfonts load and on each hash change
    onSettled(() => {
        document.fonts.ready.then(() => scrollAfterLayout(environment)).catch(reportError);
    });
    createEventListener(
        () => window,
        "hashchange",
        () => scrollAfterLayout(environment),
    );

    return null;
}
