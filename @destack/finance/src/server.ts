import { RemoteBuildStore } from "@destack/build/store";
import { Release } from "@destack/registry/object";
import { ReleaseSelection } from "@destack/object";
import type { PackageId } from "@destack/package";
import registryPackage from "@destack/registry/package";
import { ObjectCollection } from "@destack/object/client";
import { implementPackage } from "@destack/object/server";
import { provider } from "./declare/setting.ts";
import financePackage from "./package.ts";
import { StripeProvider } from "./provider/stripe/provider.ts";
import { stripe } from "./declare/connection.ts";
import { Metering } from "./server/metering.ts";
import { implementFinance } from "./server/server.ts";

// NOTE #Architecture: a builtin addresses an app's installation by its package name; registry could own it
/** The address of the home's forge, which serves the registry finance reads releases from. */
const FORGE_ADDRESS = "@destack/forge";

export * from "./server/index.ts";

/** The finance package's server in the platform's home: sellers, prices, subscriptions, usage. */
export default implementPackage(financePackage, (context) => {
    // charge buyers through the installation's provider, none for default products alone
    const home = context.scope;
    const charging =
        provider.read(context.settings) === "none"
            ? undefined
            : new StripeProvider({ api: context.resources.get(stripe), home });

    // read the packages' published builds from the forge in the home
    const forge = context.at(FORGE_ADDRESS);
    const registry = ObjectCollection.http(registryPackage, forge, context.environment);
    const builds = `${forge.url}${registryPackage.mounts.builds.path}`;
    const open = async (packageId: PackageId, named: string) => {
        const found = await Release.find(registry, home, packageId, ReleaseSelection.of(named));

        return await RemoteBuildStore.open(
            builds,
            forge.fetch,
            found.image,
            context.environment.crypto,
        );
    };
    const metering = new Metering(open, context.environment.telemetry);

    return implementFinance(home, metering, charging, context);
});
