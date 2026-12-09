// `@runic/game-client` and `@runic/game-client/data` for a game with no client module, and for
// typechecking the core on its own (see ClientModule.ts).
import type { ClientGameData, CreateClientModule } from "./ClientModule";

export const createClientModule: CreateClientModule | undefined = undefined;
export const clientData: ClientGameData = {};
