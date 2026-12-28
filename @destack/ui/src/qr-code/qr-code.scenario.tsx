import { defineScenario } from "@destack/scenario";
import { QrCode } from "./qr-code.tsx";

/** A link as a code to scan. */
export const qrCodeLink = defineScenario({
    of: QrCode,
    name: "link",
    render: () => <QrCode value="https://destack.example/pair" label="Link to scan" />,
});
