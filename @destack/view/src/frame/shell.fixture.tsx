import { MountRoot } from "../page/mount.ts";
import { framedMount } from "../test/frame.ts";
import { useHost } from "./shell.tsx";

/** Show the panel a shell opens the page on, as a framed page's server and browser read it. */
export function Hosted() {
    return (
        <MountRoot mount={framedMount("navigation")}>
            <HostPanel />
        </MountRoot>
    );
}

/** Show the host's panel. */
function HostPanel() {
    return <p>opened on {useHost()?.panel ?? "the screens"}</p>;
}
