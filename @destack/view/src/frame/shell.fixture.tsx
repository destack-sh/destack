import { MountRoot } from "../page/mount.ts";
import { framedMount } from "../test/frame.ts";
import { useHost } from "./shell.tsx";

/** Show the category a shell opens the page in, as a framed page's server and browser read it. */
export function Hosted() {
    return (
        <MountRoot mount={framedMount("navigation")}>
            <HostCategory />
        </MountRoot>
    );
}

/** Show the host's category. */
function HostCategory() {
    return <p>opened as {useHost()?.category ?? "whole"}</p>;
}
