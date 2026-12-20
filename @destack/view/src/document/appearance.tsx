import type { Appearance, ColorScheme } from "@destack/theme";
import type { JSX } from "@solidjs/web";
import { createPrefersDark } from "../primitives/media.ts";
import { createMutationObserver } from "../primitives/mutation-observer.ts";
import { onMount } from "../primitives/utils.ts";
import { type Accessor, createMemo, createSignal, onCleanup } from "../solid/reactive.ts";
import { useEnvironment } from "../page/context.ts";
import { useActions } from "../page/action.ts";
import { appearance } from "../setting/display.ts";
import { TelemetryScope } from "@destack/telemetry";

/** The browser storage key a page keeps a visitor's appearance under. */
const STORAGE_KEY = "destack-appearance";

/** Where a visitor's appearance is stored, and the appearance before they choose one. */
export interface AppearanceOptions {
    /** The browser storage key the appearance sits under, `destack-appearance` by default. */
    readonly storageKey?: string;
    /** The appearance before the visitor chooses one, the system's by default. */
    readonly defaultAppearance?: Appearance;
}

/** Restore a visitor's stored appearance before the page paints. */
export function AppearanceScript(properties: AppearanceOptions): JSX.Element {
    // set the stored or default scheme on the root, keeping the system's when storage has none or refuses
    const key = JSON.stringify(properties.storageKey ?? STORAGE_KEY);
    const fallback = JSON.stringify(properties.defaultAppearance ?? "system");
    const code = `try{const a=localStorage.getItem(${key})??${fallback};if(a==="light"||a==="dark")document.documentElement.style.colorScheme=a}catch{}`;

    return <script innerHTML={code} />;
}

/** A visitor's appearance, kept in browser storage. */
export interface LocalAppearance {
    /** The visitor's appearance: the system's, light or dark. */
    readonly appearance: Accessor<Appearance>;
    /** The scheme the page renders in. */
    readonly resolvedAppearance: Accessor<ColorScheme>;
    /** The scheme the system prefers. */
    readonly systemAppearance: Accessor<ColorScheme>;
}

/** Follow a visitor's appearance in browser storage, changed by the appearance setting's action. */
export function createAppearance(options: AppearanceOptions = {}): LocalAppearance {
    // hold the stored appearance and follow the device's scheme
    const { storageKey = STORAGE_KEY, defaultAppearance = "system" } = options;
    const [chosen, setStored] = createSignal<Appearance>(defaultAppearance, {
        ownedWrite: true,
    });
    const isDeviceDark = createPrefersDark();
    const systemAppearance = (): ColorScheme => (isDeviceDark() ? "dark" : "light");

    // restore the stored choice from the page's storage once the page runs
    const environment = useEnvironment();
    const telemetry = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const report = (error: unknown) => {
        // report storage the browser blocks or fills up, rethrowing every other failure
        if (!(error instanceof DOMException)) {
            throw error;
        }
        telemetry.captureException(error, { level: "warn" });
    };
    onMount(() => {
        // read the choice, none where storage refuses it
        let stored: string | null = null;
        try {
            stored = environment.storage.local.getItem(storageKey);
        } catch (error) {
            report(error);
        }
        setStored(
            stored === "light" || stored === "dark" || stored === "system"
                ? stored
                : defaultAppearance,
        );
    });

    // store the choice, then set the root's scheme, the system's leaving it to the device
    const place = (next: Appearance) => {
        try {
            environment.storage.local.setItem(storageKey, next);
        } catch (error) {
            report(error);
        }
        document.documentElement.style.colorScheme = next === "system" ? "light dark" : next;
        setStored(next);
    };

    // change it by the appearance setting's action, marking the one chosen
    const stop = useActions().handle(appearance.action, {
        run: ({ values }) => place(values.value),
        current: () => [chosen()],
    });
    onCleanup(stop);

    return {
        appearance: chosen,
        resolvedAppearance: () => {
            const current = chosen();

            return current === "system" ? systemAppearance() : current;
        },
        systemAppearance,
    };
}

/** Follow the scheme an element renders in. */
export function createColorScheme(element: Accessor<Element | undefined>): Accessor<ColorScheme> {
    // follow the device's scheme and every theme root's style above and at the element
    const isDeviceDark = createPrefersDark();
    const [mutations, setMutations] = createSignal(0, {
        ownedWrite: true,
        name: "color scheme mutations",
    });
    createMutationObserver(
        () => findRoots(element()),
        { attributes: true, attributeFilter: ["style", "class"] },
        () => setMutations((count) => count + 1),
    );

    // read the computed scheme, deferring to the device where the element allows both
    return createMemo(() => {
        // read the element once a theme root or the device changed
        mutations();
        const target = element();
        if (target === undefined) {
            return isDeviceDark() ? "dark" : "light";
        }
        const allowed = getComputedStyle(target).colorScheme;
        const isDark = allowed.includes("dark") && (!allowed.includes("light") || isDeviceDark());

        return isDark ? "dark" : "light";
    });
}

/** List an element and the elements enclosing it, the theme roots that may set its scheme. */
function findRoots(element: Element | undefined): Element[] {
    const roots: Element[] = [];
    for (let root = element ?? null; root !== null; root = root.parentElement) {
        roots.push(root);
    }

    return roots;
}
