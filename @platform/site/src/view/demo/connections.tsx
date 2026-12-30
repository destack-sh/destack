import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemMedia,
    ItemTitle,
} from "@destack/ui/item";
import { Switch } from "@destack/ui/switch";
import { For, useLocale } from "@destack/view";
import { appOf } from "./app";
import { SettingSection } from "./settings";

/** An account connected to your space. */
type Connected = {
    /** Its key. */
    readonly name: string;
    /** Its icon. */
    readonly icon: IconName;
    /** Its title. */
    readonly title: Message;
    /** What it brings or does. */
    readonly description: Message;
    /** The names of the apps that use it. */
    readonly apps: readonly string[];
};

/** The accounts apps read from and write to. */
const ACCOUNTS: readonly Connected[] = [
    {
        name: "google",
        icon: "logo/google",
        title: t.context("title")`Google`,
        description: t`mail, calendars and contacts, both ways`,
        apps: ["Mail", "Calendar", "Contacts"],
    },
    {
        name: "feed",
        icon: "rss",
        title: t.context("title")`Swiss holidays`,
        description: t.context("label")`calendar subscription`,
        apps: ["Calendar"],
    },
];

/** Draw what is connected to your space. */
export function Connections() {
    return (
        <SettingSection title={t.context("title")`Your accounts`}>
            <For each={ACCOUNTS}>{(each) => <ConnectionRow connected={each} />}</For>
        </SettingSection>
    );
}

/** Draw a connection: what it is, the apps that use it, and a switch. */
function ConnectionRow(properties: { readonly connected: Connected }) {
    const locale = useLocale();

    return (
        <Item data-connection={properties.connected.name}>
            <ItemMedia variant="icon">
                <Icon icon={properties.connected.icon} />
            </ItemMedia>
            <ItemContent>
                <ItemTitle>{locale().render(properties.connected.title)}</ItemTitle>
                <ItemDescription>
                    {locale().render(properties.connected.description)}
                </ItemDescription>
            </ItemContent>
            <ItemActions>
                <span
                    data-note={properties.connected.name === "google" ? "connected" : undefined}
                    {...style.attrs(styles.apps)}
                >
                    <For each={properties.connected.apps}>
                        {(name) => (
                            <span title={locale().render(appOf(name).title)}>
                                <Icon icon={appOf(name).icon} />
                            </span>
                        )}
                    </For>
                </span>
                <Switch
                    size="sm"
                    defaultChecked
                    aria-label={locale().render(properties.connected.title)}
                />
            </ItemActions>
        </Item>
    );
}

/** The styles of the connections. */
const styles = style.create({
    apps: { display: "flex", gap: space[2], opacity: 0.6 },
});
