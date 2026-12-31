import { BuildBundle } from "@destack/build/bundle";
import { OriginPath } from "@destack/package";
import { expect, test } from "@destack/test";

test("address the service worker", () => {
    const module = BuildBundle.hostModule("@destack/view/service");

    expect(OriginPath.service).toBe(`${OriginPath.chunk}/${module}`);
});
