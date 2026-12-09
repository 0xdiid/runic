import { createClientModule } from "@runic/game-client";
import type { OsrsClient } from "../OsrsClient";
import { ClientModules } from "./ClientModule";
import { createCustomInputModule } from "../../widgets/custom/CustomInputs";

/** The core custom-input module, then the game's client module (game.json `client.module`) if it has one. */
export function createClientModules(client: OsrsClient): ClientModules {
    return new ClientModules([
        createCustomInputModule(() => client.widgetManager),
        ...(createClientModule ? [createClientModule(client)] : []),
    ]);
}
