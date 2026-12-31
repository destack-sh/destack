import { BackupSchedule } from "@destack/installation/setting";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";
import { Item, ItemActions, ItemContent, ItemTitle } from "../item/index.ts";
import { NumberInput } from "../value-field/dimension.tsx";
import { defineSchemaInput } from "../value-field/schema.tsx";
import type { ValueInputProperties } from "../value-field/value-field.tsx";

/** The backups of a schedule by how often they are, each with the unit of how long it stays. */
const ROWS = [
    { field: "hours", title: t.context("label")`Hourly backups`, unit: "hour" },
    { field: "days", title: t.context("label")`Daily backups`, unit: "day" },
    { field: "weeks", title: t.context("label")`Weekly backups`, unit: "week" },
] as const;

/** The styles of a schedule's input. */
const styles = style.create({
    // fit the longest time in each language
    time: { width: `calc(36 * ${space[1]})` },
});

/** The input of how long hourly, daily and weekly backups stay. */
export const backupScheduleInput = defineSchemaInput({
    schema: BackupSchedule,
    placement: "rows",
    render: BackupScheduleInput,
});

/** Render a row for the hourly, the daily and the weekly backups, each with how long they stay. */
function BackupScheduleInput(properties: ValueInputProperties): JSX.Element {
    const locale = useLocale();
    const schedule = () => BackupSchedule.parse(properties.value);

    return (
        <For each={ROWS}>
            {({ field, title, unit }) => (
                <Item size="sm">
                    {/* How often */}
                    <ItemContent>
                        <ItemTitle>{locale().render(title)}</ItemTitle>
                    </ItemContent>

                    {/* How long */}
                    <ItemActions xstyle={styles.time}>
                        <NumberInput
                            aria-label={locale().render(title)}
                            mixed={false}
                            required
                            disabled={properties.disabled}
                            min={0}
                            max={BackupSchedule.shape[field].maxValue ?? undefined}
                            format={{ style: "unit", unit, unitDisplay: "long" }}
                            value={schedule()[field]}
                            onValueChange={(next) =>
                                properties.onValueChange({ ...schedule(), [field]: next })
                            }
                        />
                    </ItemActions>
                </Item>
            )}
        </For>
    );
}
