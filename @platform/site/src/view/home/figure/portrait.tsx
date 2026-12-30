import { Avatar, AvatarFallback, AvatarImage, type AvatarProperties } from "@destack/ui/avatar";

/** Draw your portrait, as an avatar of any size and shape. */
export function Portrait(properties: Pick<AvatarProperties, "size" | "shape">) {
    return (
        <Avatar size={properties.size} shape={properties.shape} color="cyan">
            <AvatarImage src="/florian.jpg" alt="" />
            <AvatarFallback>F</AvatarFallback>
        </Avatar>
    );
}
