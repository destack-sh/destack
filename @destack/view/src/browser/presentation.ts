import type { Storage } from "@destack/environment/browser";
import { LocaleTag, Shortcut } from "@destack/locale";
import type { PackageId } from "@destack/package";
import { principal } from "@destack/access";
import { present, schema, TimeZone } from "@destack/schema";
import { type DeviceSettingValue, SettingValue } from "@destack/setting/object";
import { type ObjectReplica, Subscription } from "@destack/object/client";
import { user } from "@destack/account/object";
import { ComponentDefaults, Theme } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import type { ViewContext } from "../declare/context.ts";
import { keybindings, sources } from "../palette/index.ts";
import { DISPLAY_SETTINGS, resolveDisplay, theme } from "../setting/display.ts";

/** What a page presents for its person: their language, the theme's style and their keybindings. */
export interface Presentation {
    /** The language and region the person reads. */
    readonly locale: LocaleTag;
    // TODO #Incomplete: a device away from the profile's time zone shows the profile's time
    /** The time zone the person reads times in, their profile's. */
    readonly timeZone: TimeZone;
    /** The theme's custom properties and color scheme for the person's display settings. */
    readonly style: Readonly<Record<string, string>>;
    /** The person's key combinations by action key, null for one turned off. */
    readonly keybindings: Readonly<Record<string, Shortcut | null>>;
    /** Whether the person offers the package's actions. */
    readonly isOffered: boolean;
    /** The defaults the theme gives components. */
    readonly components: readonly ComponentDefaults[];
}

/** The cache key of a page's last presentation in browser storage: a raise makes each stale. */
const PRESENTATION_CACHE_KEY = 3;

/** A presentation as the browser's storage keeps it. */
const CachedPresentation = schema.object({
    /** The language and region the person reads. */
    locale: LocaleTag,
    /** The time zone the person reads times in. */
    timeZone: TimeZone,
    /** The theme's custom properties and color scheme. */
    style: schema.record(schema.string(), schema.string()),
    /** The person's key combinations by action key, null for one turned off. */
    keybindings: schema.record(schema.string(), Shortcut.nullable()),
    /** Whether the person offers the package's actions. */
    isOffered: schema.boolean(),
    /** The defaults the theme gives components. */
    components: schema.array(ComponentDefaults),
});

/** The settings a presentation reads in the person's own scope. */
export const PRESENTED_SETTINGS = [...DISPLAY_SETTINGS, keybindings.reference, sources.reference];

/** A page as its person reads it: its context, package and theme. */
export interface Page {
    /** Where and for whom the view runs. */
    readonly context: Pick<ViewContext, "user" | "space" | "installation">;
    /** The package serving the view. */
    readonly packageId: PackageId;
    /** The theme the page shows visitors in. */
    readonly theme: Theme;
}

/** The resolution of a page's presentation from its person's settings and language. */
export const Presentation = {
    /** Resolve a page's presentation from its person's settings and language. */
    resolve(
        page: Page,
        person: {
            readonly locale: LocaleTag;
            readonly timeZone: TimeZone;
            readonly chain: readonly string[];
        },
        values: readonly SettingValue[],
        device: readonly DeviceSettingValue[],
    ): Presentation {
        // select the person, or an anonymous visitor's defaults, in the page's space and its package's installation
        const { context, packageId } = page;
        const isPerson = principal.user.is(context.user);
        const selection = {
            scope: isPerson ? context.user.id : null,
            package: packageId,
            space: schema.identifier("space").parse(context.space),
            installation: schema.identifier("installation").parse(context.installation),
        };

        // resolve the display, the person's key combinations, and whether they offer the package's actions
        const { chain } = person;
        const display = resolveDisplay(selection, values, chain, device);
        const offered = sources.resolve(selection, values, chain, device).value;

        // show a person their own theme, else Destack's, and a visitor the page's
        const chosen = theme.resolve(selection, values, chain, device).value;
        const own = chosen === null ? destackTheme : new Theme(chosen);
        const shown = isPerson ? own : page.theme;

        return {
            locale: person.locale,
            timeZone: person.timeZone,
            style: shown.variables(display),
            keybindings: keybindings.resolve(selection, values, chain, device).value,
            isOffered: offered[packageId] !== false,
            components: shown.components,
        };
    },

    /** Follow the person's own scope on their device, presenting the page after each change. */
    async *follow(
        page: Page,
        replica: ObjectReplica,
        device: string,
        signal: AbortSignal,
    ): AsyncGenerator<Presentation, void> {
        // follow the person's presented settings along their chain and on this device, and their profile's language
        const scope = schema.identifier("user").parse(page.context.user.id);
        const at = { scope, device: schema.identifier("device").parse(device) };
        const watched = SettingValue.values(replica, PRESENTED_SETTINGS, at).watch(signal);
        const settings = watched[Symbol.asyncIterator]();
        const profile = replica
            .$collection(user)
            .findFirst({ scopes: "every", where: { id: scope } })
            .subscribe();
        const locales = Subscription.values(profile, signal)[Symbol.asyncIterator]();

        // present the page from the latest of each, again after either changes
        try {
            let placed = await settings.next();
            let read = await locales.next();
            let nextPlaced = settings.next();
            let nextRead = locales.next();
            while (placed.done !== true && read.done !== true) {
                // present the latest settings in the person's language
                const { chain, values, device: placedOnDevice } = placed.value;
                const row = present(read.value, "the person's profile");
                const timeZone = present(row.timeZone, "the person's own time zone");
                const person = { locale: row.locale, timeZone, chain };
                yield this.resolve(page, person, values, placedOnDevice);

                // take whichever changes next, asking that one for its following change
                const settled = await Promise.race([
                    nextPlaced.then((step) => ({ kind: "settings" as const, step })),
                    nextRead.then((step) => ({ kind: "locale" as const, step })),
                ]);
                if (settled.kind === "settings") {
                    placed = settled.step;
                    nextPlaced = settings.next();
                } else {
                    read = settled.step;
                    nextRead = locales.next();
                }
            }
        } finally {
            await profile.close();
        }
    },

    /** Read the page's last presentation for its person in the browser, absent before the first. */
    cached(page: Page, storage: Storage): Presentation | undefined {
        // read the stored presentation, a missing or older one a miss the device answers
        const stored = storage.getItem(cacheKey(page));
        const parsed =
            stored === null ? undefined : CachedPresentation.safeParse(JSON.parse(stored));

        return parsed?.success === true ? parsed.data : undefined;
    },

    /** Keep the page's presentation for its person in the browser, for its next load. */
    cache(page: Page, presentation: Presentation, storage: Storage): void {
        storage.setItem(cacheKey(page), JSON.stringify(presentation));
    },
};

/** Name a page's presentation in the browser's storage, by its installation and person. */
function cacheKey(page: Page): string {
    return `destack:presentation:${String(PRESENTATION_CACHE_KEY)}:${page.context.installation}:${page.context.user.id}`;
}
