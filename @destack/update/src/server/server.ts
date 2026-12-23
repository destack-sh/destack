import { defineServer, type PackageServer } from "@destack/object/server";
import updatePackage from "../package.ts";
import { type DistributionHost, distributionServer } from "./distribution.ts";

/** Serve a computer's distribution in its device's scope, staging and activating its releases. */
export function serveUpdate(host: DistributionHost | undefined): PackageServer {
    return defineServer(updatePackage, { objects: { distribution: distributionServer(host) } });
}
