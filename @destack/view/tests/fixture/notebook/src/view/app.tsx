import trashIcon from "@destack/icon/core/trash";
import { Icon } from "@destack/ui/icon";

/** The notebooks heading. */
export default function Notebooks() {
    return (
        <h1>
            <Icon icon={trashIcon} />
            Notebooks
        </h1>
    );
}
