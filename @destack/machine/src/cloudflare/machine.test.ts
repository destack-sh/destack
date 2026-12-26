import { expect, refusal, test } from "@destack/test";
import { CloudflareMachine } from "./machine.ts";

test("report an object that Cloudflare restarts as unavailable", async () => {
    // answer from an object, then fail as after a deploy, then end the request
    const failures = [
        undefined,
        new Error("durable object reset because its code was updated"),
        new DOMException("the caller left", "AbortError"),
    ];
    const names: unknown[] = [];
    const objects = {
        idFromName: (name: string) => name,
        get: (name: unknown) => {
            names.push(name);
            const failure = failures.shift();

            return {
                fetch: async () => {
                    if (failure !== undefined) {
                        throw failure;
                    }

                    return new Response("served");
                },
            };
        },
        jurisdiction: () => objects,
    };
    const object = CloudflareMachine.object(
        { PARTITION: objects, DESTACK_JURISDICTION: "eu" },
        "space-a",
    );
    const request = new Request("https://object.example/");

    const served = await (await object.fetch(request)).text();
    const restarted = await refusal(object.fetch(request));
    await expect(object.fetch(request)).rejects.toThrow("the caller left");
    expect({ served, restarted, names }).toEqual({
        served: "served",
        restarted: [
            "SERVICE_UNAVAILABLE",
            "MACHINE_UNAVAILABLE",
            "object 'space-a' is unavailable: Cloudflare restarts it",
        ],
        names: ["space-a", "space-a", "space-a"],
    });
});
