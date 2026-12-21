import { schema } from "@destack/schema";
import { defineSetting, defineSettingGroup } from "@destack/setting/declare";
import { t } from "@destack/locale";

/** The settings of billing. */
export const billingGroup = defineSettingGroup({
    name: "billing",
    title: t.context("title")`Billing`,
    icon: "credit-card",
    color: "green",
});

/** The payment provider of a finance installation: none, for default products alone, or Stripe. */
export const FinanceProvider = schema.enum(["none", "stripe"]);
/** The payment provider a finance installation charges buyers through. */
export type FinanceProvider = schema.Infer<typeof FinanceProvider>;

/** The finance installation's payment provider, which its stack places. */
export const provider = defineSetting({
    name: "provider",
    group: billingGroup,
    title: t.context("title")`Payment provider`,
    schema: FinanceProvider,
    default: "none",
    scope: "space",
    overrides: ["installation"],
    apply: "restart",
});
