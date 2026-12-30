import { type Message, t } from "@destack/locale";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@destack/ui/item";
import { Switch } from "@destack/ui/switch";
import { For, useLocale } from "@destack/view";
import { SettingSection } from "./settings";

/** What you are told about, whichever app it happens in. */
const NOTICES: readonly { readonly title: Message; readonly description: Message }[] = [
    { title: t.context("label")`Mentions`, description: t`Someone mentions you in any app.` },
    { title: t.context("label")`Reactions`, description: t`Someone reacts to what you wrote.` },
    { title: t.context("label")`Reviews`, description: t`Someone waits for your answer.` },
];

/** Draw what you are told about, each with a switch. */
export function Notices() {
    const locale = useLocale();

    return (
        <SettingSection title={t.context("title")`Notify me about`}>
            <For each={NOTICES}>
                {(notice) => (
                    <Item>
                        <ItemContent>
                            <ItemTitle>{locale().render(notice.title)}</ItemTitle>
                            <ItemDescription>{locale().render(notice.description)}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                            <Switch
                                size="sm"
                                defaultChecked
                                aria-label={locale().render(notice.title)}
                            />
                        </ItemActions>
                    </Item>
                )}
            </For>
        </SettingSection>
    );
}
