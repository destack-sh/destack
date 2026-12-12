import type { IconName } from "@destack/icon/name";
import type { Localization, Message } from "@destack/locale";
import { type Choice, PACKAGE_KIND } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { createMemo, type JSX, useDescription, useLocale } from "@destack/view";
import { ChoiceItems } from "./input.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** A package the machine serves, as its description lists it. */
type Served = ObjectStoreDescription["packages"][number];

/** An app the served packages declare: a package with views, its installation, title and icon. */
export interface App {
    /** The package. */
    readonly packageId: Served["packageId"];
    /** The installation serving it, null for a builtin. */
    readonly installation: Served["installation"];
    /** Its title in any language. */
    readonly title: Message;
    /** The icon its tile draws. */
    readonly icon: IconName;
}

/** The verbs of apps. */
export const App = {
    /** Read the apps the served packages declare, the packages offering views. */
    async of(served: ObjectStoreDescription): Promise<App[]> {
        // read each build's package, keeping the ones with views
        const declared = await Promise.all(
            served.packages.map(async (each) => ({
                each,
                packages: await served.declarations(each, PACKAGE_KIND),
            })),
        );

        return declared.flatMap(({ each, packages }) =>
            packages
                .filter(({ description: app }) => app.views.length > 0)
                .map(({ description: app }) => ({
                    packageId: each.packageId,
                    installation: each.installation,
                    title: app.title,
                    icon: app.icon,
                })),
        );
    },

    /** Offer apps by their packages, titled in a language and in title order. */
    choices(apps: readonly App[], locale: Localization): Choice[] {
        return apps
            .map((app) => ({ value: app.packageId, title: locale.render(app.title) }))
            .toSorted((left, right) => left.title.localeCompare(right.title));
    },
};

/** Render a list of apps as a row with a switch for each app the served packages declare. */
export function PackageListInput(properties: ValueInputProperties): JSX.Element {
    // read the apps once the description loads, then title them in the person's language
    const locale = useLocale();
    const description = useDescription();
    const apps = createMemo(async () => await App.of(description()));

    return <ChoiceItems {...properties} choices={App.choices(apps(), locale)} />;
}
