import { t } from "@destack/locale";
import { Submission } from "@destack/object/client";
import { schema } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import {
    createSignal,
    type JSX,
    type SettingState,
    type SettingTarget,
    type SettingTargetKind,
} from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Item, ItemActions, ItemContent } from "../item/index.ts";
import { SettingTargetMenu } from "../setting-target/index.ts";
import { NO_SEARCH, SettingControl, SettingTexts } from "./setting.tsx";

/** The settings of a page's motion. */
const motionGroup = defineSettingGroup({
    name: "motion",
    title: t.context("title")`Motion`,
    icon: "activity",
});

/** Whether a page moves its parts as they change. */
const animate = defineSetting({
    name: "animate",
    group: motionGroup,
    title: t.context("title")`Animate changes`,
    description: t`Move parts of the page as they change.`,
    schema: schema.boolean(),
    default: true,
    scope: "user",
});

/** A person's motion setting, on everywhere. */
export const settingControlDefault = defineScenario({
    of: SettingControl,
    name: "default",
    description: t`A person's motion setting, on everywhere.`,
    layout: "padded",
    render: () => <AnimateRow />,
});

/** Turn a person's motion setting off. */
export const settingControlOff = defineScenario({
    of: SettingControl,
    interaction: viewInteraction,
    name: "off",
    description: t`Turn a person's motion setting off.`,
    from: settingControlDefault,
    parameters: {},
    when: [
        {
            click: { role: "switch", name: "Animate changes" },
            then: [{ count: { role: "switch", name: "Animate changes", checked: false }, is: 1 }],
        },
    ],
});

/** Render a person's motion setting, keeping its value and target in memory. */
function AnimateRow(): JSX.Element {
    // keep the value and its target in memory, as a page's setting keeps them in its scope
    const [value, setValue] = createSignal(true);
    const [current, setCurrent] = createSignal<SettingTargetKind>("everywhere");
    const target: SettingTarget = {
        current,
        options: ["everywhere", "device"],
        move: (next) => {
            setCurrent(next);

            return Promise.resolve();
        },
    };
    const set = (next: unknown) => {
        const done = Promise.resolve(setValue(schema.boolean().parse(next)));

        return new Submission(done, done);
    };
    const state: SettingState<schema.Schema> = [value, set, target];

    return (
        <Item size="sm">
            {/* Title, description and where the value applies */}
            <ItemContent>
                <SettingTexts setting={animate} search={NO_SEARCH} />
                <SettingTargetMenu target={target} />
            </ItemContent>

            {/* Control */}
            <ItemActions>
                <SettingControl setting={animate} search={NO_SEARCH} state={state} />
            </ItemActions>
        </Item>
    );
}
