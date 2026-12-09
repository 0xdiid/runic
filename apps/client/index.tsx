import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import OsrsClientApp from "./game/OsrsClientApp";
import "./index.css";
import { disposeServerConnection } from "./network/ServerConnection";
import { Bzip2 } from "./rs/compression/Bzip2";
import { Gzip } from "./rs/compression/Gzip";
import { registerServiceWorker } from "./serviceWorkerRegistration";

declare const module: any; // HMR typing

Bzip2.initWasm();
Gzip.initWasm();

// Opt-in URL flag to enable verbose resize debugging
try {
    const sp = new URLSearchParams(window.location.search);
    if (sp.has("debugResize")) {
        window.__RESIZE_DEBUG__ = true;
        // eslint-disable-next-line no-console
        console.log("[resize] debug enabled via ?debugResize");
    }
} catch {}

// The UI scale diagnostic kit (__uiDiag in the console, dumps on login) in development builds.
if (import.meta.env.DEV) void import("./ui/UiScaleDiagnostic").then((m) => m.installUiDiagnostic());

// NOTE: Server connection is initialized in OsrsClientApp after widget manager is ready

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
root.render(
    // <React.StrictMode>
    <BrowserRouter>
        <OsrsClientApp />
    </BrowserRouter>,
    // </React.StrictMode>,
);

registerServiceWorker();

// Dispose the socket when this module is replaced.
if (import.meta.hot) import.meta.hot.dispose(() => disposeServerConnection("hmr dispose"));
