import type { IconName } from "@destack/icon";
import { type Message, plural, t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "@destack/ui/item";
import { PageHeader, PageIcon, PageMain, PageTitle } from "@destack/ui/page";
import { PanelMenu, PanelMenuButton, PanelMenuItem } from "@destack/ui/panel";
import { RadioGroup, RadioGroupItem } from "@destack/ui/radio-group";
import { Section, SectionActions, SectionHeader, SectionTitle } from "@destack/ui/section";
import { For, type JSX, Match, Switch, useLocale } from "@destack/view";
import { Portrait } from "../home/figure/portrait";
import { LANGUAGES } from "../layout/language";
import { LookPicker } from "../layout/look";
import { settings } from "./app";
import { Connections } from "./connections";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import { Notices } from "./notices";

/** Your name, as every app shows it. */
const NAME = "Florian";

/** A place that hosts your space. */
type Host = {
    /** Its key. */
    readonly name: string;
    /** Its icon. */
    readonly icon: IconName;
    /** Its title. */
    readonly title: Message;
    /** What it offers. */
    readonly description: Message;
};

/** The places that host your space. */
const HOSTS: readonly Host[] = [
    {
        name: "laptop",
        icon: "laptop",
        title: t.context("option")`My laptop`,
        description: t`Works offline, even on a train.`,
    },
    {
        name: "server",
        icon: "server",
        title: t.context("option")`My server`,
        description: t`Always on, on your own hardware.`,
    },
    {
        name: "cloud",
        icon: "cloud",
        title: t.context("option")`Destack Cloud`,
        description: t`Always on, hosted by us.`,
    },
];

/** The panes of the settings. */
const VIEWS: readonly AppView[] = [
    { name: "profile", icon: "circle-user", plate: "blue", title: t.context("title")`Profile` },
    { name: "look", icon: "palette", plate: "purple", title: t.context("title")`Display` },
    { name: "notices", icon: "bell", plate: "red", title: t.context("title")`Notifications` },
    { name: "connections", icon: "globe", plate: "cyan", title: t.context("title")`Connections` },
    { name: "hosting", icon: "server", plate: "gray", title: t.context("title")`Hosting` },
    { name: "backups", icon: "history", plate: "green", title: t.context("title")`Backups` },
];

/** Draw your settings as Home does: whose they are, their panes, and the pane shown. */
export function Settings() {
    // title the page by its pane
    const demo = useDemo();
    const locale = useLocale();
    const shown = () =>
        VIEWS.find(({ name }) => name === demo().view()) ?? present(VIEWS[0], "a pane");

    return (
        <AppFrame
            views={VIEWS}
            trail={[locale().render(settings.title), <>{locale().render(shown().title)}</>]}
            subject={
                <PanelMenu>
                    <PanelMenuItem>
                        <PanelMenuButton onClick={() => demo().setView("profile")}>
                            <Portrait size="xs" />
                            {NAME}
                            <Icon icon="chevrons-up-down" xstyle={styles.end} />
                        </PanelMenuButton>
                    </PanelMenuItem>
                </PanelMenu>
            }
        >
            <PageMain>
                <Switch fallback={<Profile />}>
                    <Match when={demo().view() === "look"}>
                        <div data-note="theme">
                            <SettingSection title={t.context("title")`Theme`}>
                                <div {...style.attrs(styles.themes)}>
                                    <LookPicker />
                                </div>
                            </SettingSection>
                        </div>
                    </Match>
                    <Match when={demo().view() === "notices"}>
                        <Notices />
                    </Match>
                    <Match when={demo().view() === "connections"}>
                        <Connections />
                    </Match>
                    <Match when={demo().view() === "hosting"}>
                        <Hosting />
                    </Match>
                    <Match when={demo().view() === "backups"}>
                        <Backups />
                    </Match>
                </Switch>
            </PageMain>
        </AppFrame>
    );
}

/** Draw a section of a pane: its title, its action, and its rows in one box. */
export function SettingSection(properties: {
    readonly title: Message;
    readonly action?: JSX.Element;
    readonly children: JSX.Element;
}) {
    const locale = useLocale();

    return (
        <Section>
            <SectionHeader>
                <SectionTitle>{locale().render(properties.title)}</SectionTitle>
                <SectionActions>{properties.action}</SectionActions>
            </SectionHeader>
            <ItemGroup variant="inset">{properties.children}</ItemGroup>
        </Section>
    );
}

/** Draw who you are in every app: your picture, your name, your language and your time zone. */
function Profile() {
    // write the language in itself
    const demo = useDemo();
    const locale = useLocale();
    const language = () => LANGUAGES.find(({ tag }) => tag === locale().tag)?.name;

    return (
        <>
            {/* You */}
            <PageHeader>
                <PageIcon>
                    <Portrait size="lg" />
                </PageIcon>
                <PageTitle>{NAME}</PageTitle>
            </PageHeader>

            {/* Preferences */}
            <ItemGroup variant="inset">
                <Item>
                    <ItemContent>
                        <ItemTitle>{locale().render(t.context("label")`Language`)}</ItemTitle>
                        <ItemDescription>
                            {locale().render(t`Every app and email uses this language.`)}
                        </ItemDescription>
                    </ItemContent>
                    <ItemActions>{language()}</ItemActions>
                </Item>
                <Item>
                    <ItemContent>
                        <ItemTitle>{locale().render(t.context("label")`Time zone`)}</ItemTitle>
                        <ItemDescription>
                            {locale().render(t`Every app shows times in this zone.`)}
                        </ItemDescription>
                    </ItemContent>
                    <ItemActions>{demo().story.zone}</ItemActions>
                </Item>
            </ItemGroup>
        </>
    );
}

/** Draw the places that host your space, one chosen. */
function Hosting() {
    const locale = useLocale();

    return (
        <RadioGroup
            defaultValue="laptop"
            aria-label={locale().render(t.context("title")`Hosting`)}
            data-note="hosting"
        >
            <SettingSection title={t.context("title")`Destack runs on`}>
                <For each={HOSTS}>
                    {(host) => (
                        <Item data-host={host.name}>
                            <ItemMedia variant="icon">
                                <Icon icon={host.icon} />
                            </ItemMedia>
                            <ItemContent>
                                <ItemTitle>{locale().render(host.title)}</ItemTitle>
                                <ItemDescription>
                                    {locale().render(host.description)}
                                </ItemDescription>
                            </ItemContent>
                            <ItemActions>
                                <RadioGroupItem
                                    value={host.name}
                                    aria-label={locale().render(host.title)}
                                />
                            </ItemActions>
                        </Item>
                    )}
                </For>
            </SettingSection>
        </RadioGroup>
    );
}

/** Draw the backups of your space, each with what differs since and a button to restore it. */
function Backups() {
    // write when a backup was made
    const demo = useDemo();
    const locale = useLocale();
    const time = (at: number) =>
        locale().date(at, {
            weekday: "short",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            timeZone: demo().story.zone,
        });

    return (
        <SettingSection
            title={t.context("title")`Backups`}
            action={
                <Button
                    size="sm"
                    variant="outline"
                    data-note="action"
                    onClick={() => demo().backUp()}
                >
                    <Icon icon="plus" />
                    {locale().render(t.context("action")`Back up now`)}
                </Button>
            }
        >
            <For each={demo().backups()}>
                {(backup) => (
                    <Item>
                        <ItemMedia variant="icon">
                            <Icon icon="history" />
                        </ItemMedia>
                        <ItemContent>
                            <ItemTitle>{time(backup.at)}</ItemTitle>
                            <ItemDescription>
                                {locale().render(
                                    demo().space.difference(backup.contents) === 0
                                        ? t`nothing changed since`
                                        : t`${plural(demo().space.difference(backup.contents), { one: "# object changed since", other: "# objects changed since" })}`,
                                )}
                            </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                            <Button
                                size="sm"
                                variant="outline"
                                data-note="restore"
                                onClick={() => demo().space.restore(backup.contents)}
                            >
                                {locale().render(t.context("action")`Restore`)}
                            </Button>
                        </ItemActions>
                    </Item>
                )}
            </For>
        </SettingSection>
    );
}

/** The styles of the settings. */
const styles = style.create({
    end: { color: color.mutedForeground, marginInlineStart: "auto" },
    themes: { padding: space[3] },
});
