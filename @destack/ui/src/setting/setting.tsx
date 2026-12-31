import { Search } from "@destack/db";
import { schema } from "@destack/schema";
import { Highlight } from "../highlight/index.ts";
import {
    Item,
    ItemActions,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemTitle,
} from "../item/index.ts";
import { Section, SectionDescription, SectionHeader, SectionTitle } from "../section/index.ts";
import { Stack } from "../stack/index.ts";
import { useSchemaInputs, ValueInput } from "../value-field/index.ts";
import {
    For,
    type JSX,
    type SettingState,
    Show,
    untrack,
    useLocale,
    useSetting,
    onCleanup,
} from "@destack/view";
import { useSettingPreview } from "@destack/view/setting";
import { SettingTargetMenu } from "../setting-target/index.ts";
import type { Setting, SettingPlacement } from "@destack/setting";

/** The search outside search results, which marks nothing. */
export const NO_SEARCH = new Search([]);

/** The place of a value that applies to every package. */
export const ALL_PACKAGES: Pick<SettingPlacement, "package"> = {};

/** A run of settings in a list: rows that share one card, or one setting with a large control. */
type Run =
    | { readonly kind: "rows"; readonly settings: Setting[] }
    | { readonly kind: "block"; readonly setting: Setting };

/** Render settings in order: rows in one card, and each setting with a large control on its own. */
export function SettingList(properties: {
    /** The settings, in order. */
    readonly settings: readonly Setting[];
    /** The search whose matches their texts mark, an empty one outside search. */
    readonly search: Search;
    /** The package the values apply to, or every package. */
    readonly placed: Pick<SettingPlacement, "package">;
}): JSX.Element {
    // split the settings into runs of rows, and the settings whose control spans the page
    const inputs = useSchemaInputs();
    const runs = () => {
        const all: Run[] = [];
        for (const setting of properties.settings) {
            const last = all.at(-1);

            // set a large control on its own, add a row to the last run of rows, or start one
            if (inputs.placement(setting.type) !== "inline") {
                all.push({ kind: "block", setting });
            } else if (last?.kind === "rows") {
                last.settings.push(setting);
            } else {
                all.push({ kind: "rows", settings: [setting] });
            }
        }

        return all;
    };

    return (
        <Stack space="6">
            <For each={runs()}>
                {(run) =>
                    run.kind === "block" ? (
                        <SettingBlock
                            setting={run.setting}
                            search={properties.search}
                            placed={properties.placed}
                        />
                    ) : (
                        <ItemGroup variant="inset">
                            <For each={run.settings}>
                                {(setting) => (
                                    <SettingItem
                                        setting={setting}
                                        search={properties.search}
                                        placed={properties.placed}
                                    />
                                )}
                            </For>
                        </ItemGroup>
                    )
                }
            </For>
        </Stack>
    );
}

/** Render a setting's row: its title and description, then its control beside them. */
export function SettingItem(properties: {
    /** The setting. */
    readonly setting: Setting;
    /** The search whose matches its texts mark, an empty one outside search. */
    readonly search: Search;
    /** The package the value applies to, or every package. */
    readonly placed: Pick<SettingPlacement, "package">;
}): JSX.Element {
    // follow the value once, for the control and the menu of where it applies
    const state = useSetting(
        untrack(() => properties.setting),
        untrack(() => properties.placed),
    );
    const [, , target] = state;

    return (
        <Item size="sm">
            {/* Title, description and where the value applies */}
            <ItemContent>
                <SettingTexts setting={properties.setting} search={properties.search} />
                <SettingTargetMenu target={target} />
            </ItemContent>

            {/* Control */}
            <ItemActions>
                <SettingControl
                    setting={properties.setting}
                    search={properties.search}
                    state={state}
                />
            </ItemActions>
        </Item>
    );
}

/** Render a setting with a large control: its title and description, then its control in a card. */
export function SettingBlock(properties: {
    /** The setting. */
    readonly setting: Setting;
    /** The search whose matches its texts mark, an empty one outside search. */
    readonly search: Search;
    /** The package the value applies to, or every package. */
    readonly placed: Pick<SettingPlacement, "package">;
}): JSX.Element {
    // read the setting, and whether its control draws the card's rows itself
    const locale = useLocale();
    const inputs = useSchemaInputs();
    const setting = untrack(() => properties.setting);
    const { definition } = setting;
    const isRows = inputs.placement(setting.type) === "rows";

    // follow the value once, for the control and the menu of where it applies
    const state = useSetting(
        setting,
        untrack(() => properties.placed),
    );
    const [, , target] = state;
    const control = () => (
        <SettingControl setting={properties.setting} search={properties.search} state={state} />
    );

    return (
        <Section>
            {/* Title and description */}
            <SectionHeader>
                <SectionTitle>
                    <Highlight
                        text={locale().render(definition.title)}
                        search={properties.search}
                    />
                </SectionTitle>
                <Show when={definition.description}>
                    {(description) => (
                        <SectionDescription>
                            <Highlight
                                text={locale().render(description())}
                                search={properties.search}
                            />
                        </SectionDescription>
                    )}
                </Show>
                <SettingTargetMenu target={target} />
            </SectionHeader>

            {/* Control, as the card's rows or in a row of its own */}
            <ItemGroup variant="inset">
                <Show
                    when={isRows}
                    fallback={
                        <Item size="sm">
                            <ItemContent>{control()}</ItemContent>
                        </Item>
                    }
                >
                    {control()}
                </Show>
            </ItemGroup>
        </Section>
    );
}

/** Render a setting's title and description. */
export function SettingTexts(properties: {
    /** The setting. */
    readonly setting: Setting;
    /** The search whose matches its texts mark, an empty one outside search. */
    readonly search: Search;
}): JSX.Element {
    const locale = useLocale();

    return (
        <>
            <ItemTitle>
                <Highlight
                    text={locale().render(properties.setting.definition.title)}
                    search={properties.search}
                />
            </ItemTitle>
            <SettingDescription setting={properties.setting} search={properties.search} />
        </>
    );
}

/** Render a setting's description, if it has one. */
export function SettingDescription(properties: {
    /** The setting. */
    readonly setting: Setting;
    /** The search whose matches its texts mark, an empty one outside search. */
    readonly search: Search;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.setting.definition.description}>
            {(description) => (
                <ItemDescription>
                    <Highlight text={locale().render(description())} search={properties.search} />
                </ItemDescription>
            )}
        </Show>
    );
}

/** Render the control a setting's value takes, storing its value where it applies. */
export function SettingControl(properties: {
    /** The setting. */
    readonly setting: Setting;
    /** The search whose matches its texts mark, an empty one outside search. */
    readonly search: Search;
    /** The setting's value where the page stands. */
    readonly state: SettingState<schema.Schema>;
}): JSX.Element {
    // read the value, and the input its action takes with the setting's choices
    const locale = useLocale();
    const setting = untrack(() => properties.setting);
    const [value, set] = properties.state;

    // preview a value the person points at, until they leave or the control goes
    const preview = useSettingPreview();
    onCleanup(() => preview.show(setting, undefined));

    return (
        <ValueInput
            mixed={false}
            type={setting.type}
            choices={setting.choices(locale())}
            value={schema.json().parse(value())}
            onValueChange={(next) => void set(next)}
            onHighlightChange={(next) => preview.show(setting, next)}
            aria-label={locale().render(setting.definition.title)}
            disabled={false}
            required
            search={properties.search}
        />
    );
}
