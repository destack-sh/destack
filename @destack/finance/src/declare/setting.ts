import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { t } from "@destack/locale";

/** The payment provider of a finance installation: none, for default products alone, or Stripe. */
export const FinanceProvider = schema.enum(["none", "stripe"]);
/** The payment provider a finance installation charges buyers through. */
export type FinanceProvider = schema.Infer<typeof FinanceProvider>;

/** The finance installation's payment provider, which its stack places. */
export const provider = defineSetting({
    name: "provider",
    title: t.context("title")`Payment provider`,
    description: t`The payment provider finance charges buyers through.`,
    schema: FinanceProvider,
    default: "none",
    scope: "space",
    overrides: ["installation"],
    apply: "restart",
});
