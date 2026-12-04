import { implementPackage } from "@destack/object/server";
import { provider } from "./declare/setting.ts";
import financePackage from "./package.ts";
import { StripeProvider } from "./provider/stripe/provider.ts";
import { stripe } from "./declare/connection.ts";
import { Metering } from "./server/metering.ts";
import { implementFinance } from "./server/server.ts";

export * from "./server/index.ts";

/** The finance package's server in the platform's home: sellers, prices, subscriptions, usage. */
export default implementPackage(financePackage, (context) => {
    // charge buyers through the installation's provider, none for default products alone
    const home = context.scope;
    const charging =
        provider.read(context.settings) === "none"
            ? undefined
            : new StripeProvider({ api: context.resources.get(stripe), home });

    // read the packages' published builds from their publishers' forges
    const metering = new Metering(context);

    return implementFinance(home, metering, charging, context);
});
