import type { IconName } from "@destack/icon";
import { argument, type Localization, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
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
import { Section, SectionHeader, SectionTitle } from "@destack/ui/section";
import { Switch } from "@destack/ui/switch";
import { Tile, TileMedia, tileSizes, TileTitle } from "@destack/ui/tile";
import { createSignal, For, Show, useLocale } from "@destack/view";
import { appOf } from "./app";
import { part } from "./part";
import { SettingSection } from "./settings";
import { windows } from "./window.stylex";

/** What a service brings, and the apps that use it. */
type Use = {
    /** What it brings. */
    readonly description: Message;
    /** The names of the apps. */
    readonly apps: readonly string[];
};

/** The uses that services share. */
const USES = {
    mail: {
        description: t`mail, calendars and contacts`,
        apps: ["Mail", "Calendar", "Contacts"],
    },
    calendar: { description: t.context("label")`calendar subscription`, apps: ["Calendar"] },
    chat: { description: t`chats with your contacts`, apps: ["Contacts"] },
    post: { description: t`posts and messages`, apps: ["Home", "Contacts"] },
    team: { description: t`messages that need an answer`, apps: ["Home"] },
    call: { description: t`calls in your calendar`, apps: ["Calendar"] },
    code: { description: t`issues, reviews and releases`, apps: ["Tasks", "Mail"] },
    file: { description: t`files in your pages`, apps: ["Pages"] },
    money: { description: t`payments and invoices`, apps: ["Finance"] },
    sport: { description: t`runs, rides and hikes`, apps: ["Workouts"] },
} as const satisfies Readonly<Record<string, Use>>;

/** A service your space connects to. */
type Service = {
    /** Its key. */
    readonly name: string;
    /** Its icon. */
    readonly icon: IconName;
    /** Its title: a brand, or a message in every language. */
    readonly title: string | Message;
    /** What it is used for. */
    readonly use: keyof typeof USES;
};

/** The services, those for the same use together. */
const SERVICES: readonly Service[] = [
    // mail and calendars
    { name: "google", icon: "logo/google", title: "Google", use: "mail" },
    { name: "outlook", icon: "logo/microsoftoutlook", title: "Outlook", use: "mail" },
    { name: "icloud", icon: "logo/icloud", title: "iCloud", use: "mail" },
    { name: "proton", icon: "logo/protonmail", title: "Proton Mail", use: "mail" },
    { name: "fastmail", icon: "logo/fastmail", title: "Fastmail", use: "mail" },

    // people
    { name: "whatsapp", icon: "logo/whatsapp", title: "WhatsApp", use: "chat" },
    { name: "signal", icon: "logo/signal", title: "Signal", use: "chat" },
    { name: "telegram", icon: "logo/telegram", title: "Telegram", use: "chat" },
    { name: "messenger", icon: "logo/messenger", title: "Messenger", use: "chat" },
    { name: "instagram", icon: "logo/instagram", title: "Instagram", use: "post" },
    { name: "linkedin", icon: "logo/linkedin", title: "LinkedIn", use: "post" },
    { name: "x", icon: "logo/x", title: "X", use: "post" },
    { name: "discord", icon: "logo/discord", title: "Discord", use: "post" },

    // work
    { name: "slack", icon: "logo/slack", title: "Slack", use: "team" },
    { name: "teams", icon: "logo/microsoftteams", title: "Teams", use: "team" },
    { name: "zoom", icon: "logo/zoom", title: "Zoom", use: "call" },
    { name: "github", icon: "logo/github", title: "GitHub", use: "code" },
    { name: "gitlab", icon: "logo/gitlab", title: "GitLab", use: "code" },
    { name: "drive", icon: "logo/googledrive", title: "Drive", use: "file" },
    { name: "dropbox", icon: "logo/dropbox", title: "Dropbox", use: "file" },

    // money
    { name: "stripe", icon: "logo/stripe", title: "Stripe", use: "money" },
    { name: "paypal", icon: "logo/paypal", title: "PayPal", use: "money" },
    { name: "revolut", icon: "logo/revolut", title: "Revolut", use: "money" },
    { name: "wise", icon: "logo/wise", title: "Wise", use: "money" },

    // life
    { name: "strava", icon: "logo/strava", title: "Strava", use: "sport" },
    { name: "garmin", icon: "logo/garmin", title: "Garmin", use: "sport" },
    {
        name: "feed",
        icon: "rss",
        title: t.context("title")`Swiss holidays`,
        use: "calendar",
    },
];

/** The names of the services connected at first. */
const CONNECTED: ReadonlySet<string> = new Set(["google", "github", "feed"]);

/** Draw the services connected to your space, then those you can add. */
export function Connections() {
    // split the services by whether they are connected
    const locale = useLocale();
    const [connected, setConnected] = createSignal(CONNECTED);
    const accounts = () => SERVICES.filter(({ name }) => connected().has(name));
    const others = () => SERVICES.filter(({ name }) => !connected().has(name));

    return (
        <>
            {/* Connected */}
            <SettingSection title={t.context("title")`Your accounts`}>
                <For each={accounts()}>{(service) => <ServiceRow service={service} />}</For>
            </SettingSection>

            {/* Others */}
            <Show when={others().length > 0}>
                <Section>
                    <SectionHeader>
                        <SectionTitle>
                            {locale().render(t.context("title")`Add an account`)}
                        </SectionTitle>
                    </SectionHeader>
                    <div {...style.attrs(tileSizes.medium, part.tiles)}>
                        <For each={others()}>
                            {(service) => (
                                <ServiceTile
                                    service={service}
                                    onClick={() =>
                                        setConnected((names) => new Set([...names, service.name]))
                                    }
                                />
                            )}
                        </For>
                    </div>
                </Section>
            </Show>
        </>
    );
}

/** Draw a connected service: what it brings, the apps that use it, and a switch. */
function ServiceRow(properties: { readonly service: Service }) {
    // read its use
    const locale = useLocale();
    const use = (): Use => USES[properties.service.use];
    const title = () => titleOf(properties.service, locale());

    return (
        <Item data-connection={properties.service.name}>
            <ItemMedia>
                <TileMedia icon={{ icon: properties.service.icon }} xstyle={tileSizes.small}>
                    <Icon icon={properties.service.icon} />
                </TileMedia>
            </ItemMedia>
            <ItemContent>
                <ItemTitle>{title()}</ItemTitle>
                <ItemDescription>{locale().render(use().description)}</ItemDescription>
            </ItemContent>
            <ItemActions>
                <span {...style.attrs(styles.apps)}>
                    <For each={use().apps}>
                        {(name) => (
                            <span title={locale().render(appOf(name).title)}>
                                <Icon icon={appOf(name).icon} />
                            </span>
                        )}
                    </For>
                </span>
                <Switch size="sm" defaultChecked aria-label={title()} />
            </ItemActions>
        </Item>
    );
}

/** Draw a service to add, which a click connects. */
function ServiceTile(properties: { readonly service: Service; readonly onClick: () => void }) {
    const locale = useLocale();
    const title = () => titleOf(properties.service, locale());

    return (
        <button
            type="button"
            data-connection={properties.service.name}
            aria-label={locale().render(t.context("action")`Connect ${argument("name")}`, {
                name: title(),
            })}
            onClick={() => properties.onClick()}
            {...style.attrs(state.focus, part.tile)}
        >
            <Tile xstyle={part.whole}>
                <TileMedia icon={{ icon: properties.service.icon }}>
                    <Icon icon={properties.service.icon} />
                </TileMedia>
                <TileTitle>{title()}</TileTitle>
            </Tile>
        </button>
    );
}

/** Write the title of a service, a brand the same in every language. */
function titleOf({ title }: Service, locale: Localization): string {
    return typeof title === "string" ? title : locale.render(title);
}

/** The styles of the connections. */
const styles = style.create({
    apps: { display: { default: "flex", [windows.narrow]: "none" }, gap: space[2], opacity: 0.6 },
});
