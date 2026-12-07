import type { BrowserEnvironment } from "@destack/environment/browser";
import type { IconDrawing } from "@destack/icon";
import fileText from "@destack/icon/phosphor/file-text";
import hash from "@destack/icon/phosphor/hash";
import magnifyingGlass from "@destack/icon/phosphor/magnifying-glass";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { ActionPalette } from "@destack/ui/action";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import type { PaletteGroup, PaletteItem } from "@destack/ui/palette";
import {
    type ActionRegistry,
    createSignal,
    onSettled,
    palette,
    useActions,
    useEnvironment,
    useTelemetry,
} from "@destack/view";
import { PaletteUse } from "@destack/view/setting";
import { loadSearchEntries } from "../content/search";
import { siteSearchEntries } from "../content/site";
import { go } from "./action";

/** The browser storage key of the visitor's palette uses, a per-visitor convenience. */
const USES_KEY = "destack-palette-uses";

/** Search the site's pages and the page's sections, and run what the visitor can do here. */
export function SitePalette() {
    // keep the visitor's uses in browser storage, where it allows
    const environment = useEnvironment();
    const actions = useActions();
    const { captureException } = useTelemetry();
    const [uses, setUses] = createSignal<readonly PaletteUse[]>([], { ownedWrite: true });
    const store = (next: readonly PaletteUse[]) => {
        setUses(next);
        write(environment.storage, next, captureException);
    };

    // read the uses and load the site's search entries once the page settles
    const [entries, setEntries] = createSignal(siteSearchEntries, { ownedWrite: true });
    const [isPending, setPending] = createSignal(true, { ownedWrite: true });
    onSettled(() => {
        setUses(read(environment.storage, captureException));
        void loadSearchEntries(environment.network)
            .then((loaded) => setEntries([...siteSearchEntries, ...loaded]))
            .catch((error: unknown) => captureException(error, { tags: { feature: "search" } }))
            .finally(() => setPending(false));
    });

    // go to each entry of this page, and each page and section of the site
    const sections: PaletteGroup = {
        id: "sections",
        title: "On this page",
        items: () =>
            readSections().map(({ id, heading, partOfSpeech }) =>
                place(`#${id}`, heading, partOfSpeech, hash, actions),
            ),
    };
    const pages: PaletteGroup = {
        id: "pages",
        title: "Pages",
        items: () =>
            entries().map((entry) => ({
                ...place(
                    entry.route,
                    entry.title,
                    entry.kind === "section" ? entry.context : entry.route,
                    entry.kind === "section" ? hash : fileText,
                    actions,
                ),
                keywords: [entry.text],
            })),
        isPending,
    };

    return (
        <>
            <Button
                isIconOnly
                variant="ghost"
                aria-label="Search"
                onClick={(event) => actions.start(palette, event.currentTarget)}
            >
                <Icon icon={magnifyingGlass} xstyle={styles.icon} />
            </Button>
            <ActionPalette
                title="Destack"
                uses={uses()}
                onUsesChange={store}
                groups={[sections, pages]}
            />
        </>
    );
}

/** List a place the go action opens, by its address. */
function place(
    href: string,
    title: string,
    subtitle: string,
    icon: IconDrawing,
    actions: ActionRegistry,
): PaletteItem {
    return {
        id: href,
        title,
        subtitle,
        icon,
        actions: [{ id: "go", title, run: () => actions.start(go, null, { href }) }],
    };
}

/** Read the current page's entries: each anchor, its part of speech, and its heading. */
function readSections() {
    return [...document.querySelectorAll<HTMLElement>("header[id]:has(> h1, > h2)")].map(
        (header) => ({
            id: header.id,
            partOfSpeech: present(header.dataset["partOfSpeech"], "entry part of speech"),
            heading: present(header.querySelector("h1, h2")?.textContent, "entry heading"),
        }),
    );
}

/** Read the visitor's palette uses, none where storage refuses them. */
function read(
    storage: BrowserEnvironment["storage"],
    report: (error: unknown) => void,
): readonly PaletteUse[] {
    // report storage the browser blocks, rethrowing every other failure
    try {
        return schema.array(PaletteUse).parse(JSON.parse(storage.getItem(USES_KEY) ?? "[]"));
    } catch (error) {
        if (!(error instanceof DOMException)) {
            throw error;
        }
        report(error);

        return [];
    }
}

/** Store the visitor's palette uses, where storage allows. */
function write(
    storage: BrowserEnvironment["storage"],
    uses: readonly PaletteUse[],
    report: (error: unknown) => void,
): void {
    // report storage the browser blocks or fills up, rethrowing every other failure
    try {
        storage.setItem(USES_KEY, JSON.stringify(uses));
    } catch (error) {
        if (!(error instanceof DOMException)) {
            throw error;
        }
        report(error);
    }
}

/** The palette styles. */
const styles = style.create({
    icon: {
        width: "20px",
        height: "20px",
    },
});
