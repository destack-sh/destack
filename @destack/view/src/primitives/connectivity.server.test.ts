import { expect, test } from "@destack/test";
import {
    createConnectivitySignal,
    createNetworkInformation,
    useConnectivity,
    useNetworkInformation,
} from "./connectivity.ts";

test("read online on the server", () => {
    const network = createNetworkInformation();

    expect([
        createConnectivitySignal()(),
        useConnectivity()(),
        network.online(),
        network.effectiveType(),
        useNetworkInformation().rtt(),
    ]).toEqual([true, true, true, undefined, undefined]);
});
