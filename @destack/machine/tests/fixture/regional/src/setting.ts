import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { t } from "@destack/locale";

/** The region settings of the fixture. */
export const serving = defineSettingGroup({
    name: "serving",
    title: t`Serving`,
    icon: "globe",
    color: "gray",
});

/** The region the fixture serves, which every start reads. */
export const region = defineSetting({
    name: "region",
    group: serving,
    title: t`Region`,
    description: t`The region the fixture serves.`,
    schema: schema.string().min(1),
    scope: "space",
    overrides: ["installation"],
    apply: "restart",
    required: true,
});
