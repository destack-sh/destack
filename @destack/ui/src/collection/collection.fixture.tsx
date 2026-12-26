import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";

/** An element after a list whose items add themselves to a collection. */
export function Followed() {
    return (
        <div>
            <ToggleGroup aria-label="people" value="1">
                <ToggleGroupItem value="1">1</ToggleGroupItem>
                <ToggleGroupItem value="2">2</ToggleGroupItem>
            </ToggleGroup>
            <Follower />
        </div>
    );
}

/** The element whose hydration key follows the collection's. */
function Follower() {
    return <output>2</output>;
}
