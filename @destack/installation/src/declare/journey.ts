import { ModuleMetadata, PackageVersion } from "@destack/package";
import { Journey } from "../journey/journey.ts";

/** Declare a journey. */
export function defineJourney(journey: Omit<Journey, "package">, module?: ModuleMetadata): Journey {
    // stamp the declaring package
    const owner = PackageVersion.parse(ModuleMetadata.require(module, "defineJourney").package);

    return Journey.parse({ ...journey, package: owner });
}
