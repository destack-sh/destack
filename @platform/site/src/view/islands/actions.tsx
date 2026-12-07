import type { Network } from "@destack/environment";
import { present } from "@destack/schema";
import { ActionDialog, ActionMenu, ShortcutDialog, ShortcutHint } from "@destack/ui/action";
import { Toaster, useToast } from "@destack/ui/toast";
import { onCleanup, onSettled, useActions, useEnvironment } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { agentPrompt, installCommand } from "../content/site";
import { createDownloads } from "../install/download";
import { destinations } from "../layout/navigation";
import {
    copyInstall,
    copyPage,
    copyPrompt,
    download,
    go,
    type PageFormat,
    viewPage,
} from "../layout/action";

/** The page that explains setting Destack up, which a machine without a download opens. */
const SETUP = "/docs/setup/";

/** Run the actions every page offers, asking for their inputs and telling what came of them. */
export default function Actions() {
    return (
        <Toaster>
            <Handlers />
            <ActionDialog />
            <ActionMenu />
            <ShortcutDialog />
            <ShortcutHint />
        </Toaster>
    );
}

/** Handle going places, the copies and the download. */
function Handlers() {
    // go to a section in place, a page of the site, or a place off it in a new tab, offering the menu
    const environment = useEnvironment();
    const actions = useActions();
    const toast = useToast();
    const { selected } = createDownloads();
    const stops = [
        actions.handle(go, {
            run: ({ values: { href } }) => {
                if (href.startsWith("#")) {
                    const section = present(document.getElementById(href.slice(1)), href);
                    section.scrollIntoView({ behavior: "smooth" });
                } else if (href.startsWith("/")) {
                    environment.navigation.assign(href);
                } else {
                    window.open(href, "_blank", "noopener,noreferrer");
                }
            },
            choices: () => destinations.map(({ href, label }) => ({ value: href, title: label })),
        }),

        // copy the install command and the agent prompt, saying so once copied
        actions.handle(copyInstall, {
            run: async () => {
                await writeClipboard(installCommand);
                toast.success("Copied the install command");
            },
        }),
        actions.handle(copyPrompt, {
            run: async () => {
                await writeClipboard(agentPrompt);
                toast.success("Copied the agent prompt");
            },
        }),

        // download for this machine, named by its system, else explain the setup
        actions.handle(download, {
            run: () => environment.navigation.assign(selected()?.url ?? SETUP),
            target: () => selected()?.label,
        }),
    ];

    // copy and view the source of a page whose article has one, once the page is in place
    onSettled(() => {
        // find the article, on pages that have one
        const article = document.querySelector<HTMLElement>("article[data-page-source]");
        if (article === null) {
            return;
        }

        // read each format's route from the article
        const routeOf = (format: PageFormat) =>
            present(article.dataset[`${format}Route`], `the article's ${format} route`);
        const copying = actions.handle(copyPage, {
            run: async ({ values: { format } }) => {
                await copySource(routeOf(format), environment.network);
                toast.success("Copied the page");
            },
        });
        const viewing = actions.handle(viewPage, {
            run: ({ values: { format } }) => environment.navigation.assign(routeOf(format)),
        });

        return () => {
            copying();
            viewing();
        };
    });
    onCleanup(() => {
        for (const stop of stops) {
            stop();
        }
    });

    return null;
}

/** Copy a page's source, handing the clipboard its text before it loads, as Safari requires. */
async function copySource(route: string, network: Network): Promise<void> {
    // load the source, failing on a missing one
    const text = network.fetch(new Request(route)).then(async (response) => {
        if (!response.ok) {
            throw new Error(`could not load '${route}': status ${response.status}`);
        }

        return new Blob([await response.text()], { type: "text/plain" });
    });

    // write it within the press that ran the action
    await writeClipboard([new ClipboardItem({ "text/plain": text })]);
}
