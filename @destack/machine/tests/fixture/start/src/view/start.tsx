import { useClient, useQuery } from "@destack/view";
import { setting } from "@destack/setting/object";

/** The start page's heading, with the count of the person's settings at their home. */
export default function Start() {
    // follow the person's settings at their home, as a start page reads its person
    const homes = useClient({ setting }, { scope: "home" });
    const settings = useQuery(() => homes.setting.findMany());

    return <h1>Start: {settings().length}</h1>;
}
