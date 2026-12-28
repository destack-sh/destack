import { expect, test } from "@destack/test";
import { UserAgent } from "./user-agent.ts";

test("title a browser by its brand and system", () => {
    // read the agents whose strings also carry the brand of another browser
    const titles = [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
        "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
        "",
    ].map((agent) => new UserAgent(agent).title);
    expect(titles).toEqual([
        "Edge on macOS",
        "Chrome on Windows",
        "Safari on iOS",
        "Firefox on Linux",
        "Browser",
    ]);
});
