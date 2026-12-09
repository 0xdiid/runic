// The studio: one app, one shell (ui/Shell.tsx), the areas side by side behind the session gate. `#/<area>` is a
// console area over the picked room, `#/rooms/<slug>[/play|/publish]` a room in the editor, a game area (game.ts)
// a page of its own or a console sheet; `GET /auth/me` → 401 shows the sign-in, 404 means an API without auth and
// everything is open.

import { Fragment, useCallback, useEffect, useState } from "react";

import { api, type Session } from "./api.ts";
import { Login } from "./ui/Login.tsx";
import { AccountPop, applyStoredTheme, toggleTheme, Workspace } from "./ui/Workspace.tsx";
import { ConsoleArea, useConsole } from "./ui/Console.tsx";
import { AREAS, GAME_AREAS, Header, routeFromHash, useTitle, WorldMenu, type Chrome, type Route } from "./ui/Shell.tsx";

const NO_AUTH: Session = { address: "0x0000000000000000000000000000000000000000", label: "local", owner: true, noAuth: true };

type Gate = { kind: "loading" } | { kind: "login" } | { kind: "error"; message: string } | { kind: "in"; session: Session };

applyStoredTheme();

export function App() {
    const [r, setRoute] = useState<Route>(routeFromHash);
    const [gate, setGate] = useState<Gate>({ kind: "loading" });

    useEffect(() => {
        const on = () => setRoute(routeFromHash());
        window.addEventListener("hashchange", on);
        return () => window.removeEventListener("hashchange", on);
    }, []);

    const whoami = useCallback(async () => {
        try {
            setGate({ kind: "in", session: await api.me() });
        } catch (e) {
            const status = (e as { status?: number }).status;
            if (status === 401) setGate({ kind: "login" });
            else if (status === 404) setGate({ kind: "in", session: NO_AUTH });
            else setGate({ kind: "error", message: (e as Error).message });
        }
    }, []);
    useEffect(() => {
        void whoami();
    }, [whoami]);

    const signOut = useCallback(async () => {
        try {
            await api.logout();
        } catch {
            /* the cookie may already be gone */
        }
        setGate({ kind: "login" });
    }, []);

    if (gate.kind === "loading") return <Waiting text="Checking the session…" />;
    if (gate.kind === "login") return <Login onSession={(session) => setGate({ kind: "in", session })} />;
    if (gate.kind === "error") {
        return (
            <div className="gate">
                <div className="gate-card">
                    <h1>Can't reach the builder service</h1>
                    <div className="err">{gate.message}</div>
                    <button className="btn solid" onClick={() => void whoami()}>
                        Try again
                    </button>
                </div>
            </div>
        );
    }
    return <Studio route={r} session={gate.session} signOut={signOut} onAuthError={(e) => (e as { status?: number }).status === 401 && setGate({ kind: "login" })} />;
}

/** the signed-in studio: the console's shared state, the shell's menus, and the area the route names */
function Studio({ route, session, signOut, onAuthError }: { route: Route; session: Session; signOut: () => void; onAuthError: (e: unknown) => void }) {
    const con = useConsole(session);
    const [menu, setMenu] = useState<DOMRect | null>(null);
    const [account, setAccount] = useState<DOMRect | null>(null);
    const label = AREAS.find(([id]) => id === route.area)?.[1] ?? null;
    useTitle(route.area === "rooms" && route.slug ? null : label);

    const chrome: Chrome = (parts) => (
        <>
            <Header area={route.area} session={session} canChange={con.canChange} worlds={con.worlds} world={con.world} menu={menu} onMenu={setMenu} account={account} onAccount={setAccount} onTheme={toggleTheme} sub={parts?.sub} actions={parts?.actions} />
            {menu && con.worlds && <WorldMenu worlds={con.worlds} current={con.worldId} anchor={menu} onClose={() => setMenu(null)} onOpen={(w) => (setMenu(null), con.setWorldId(w))} />}
            {account && <AccountPop session={session} anchor={account} onClose={() => setAccount(null)} signOut={signOut} />}
        </>
    );

    if (route.area === "rooms" && route.slug) {
        try {
            localStorage.setItem("we-room", route.slug);
        } catch {
            /* private mode */
        }
        return <Workspace key={route.slug} slug={route.slug} session={session} initialMode={route.mode ?? "build"} onAuthError={onAuthError} chrome={chrome} />;
    }
    const page = GAME_AREAS.find((a) => a.id === route.area && a.page);
    if (page) return <Fragment key={page.id}>{page.render({ chrome, onAuthError })}</Fragment>;
    return <ConsoleArea section={route.area} con={con} chrome={chrome} onAuthError={onAuthError} />;
}

function Waiting({ text }: { text: string }) {
    return (
        <div className="gate">
            <div className="loading">
                <span className="spin" /> {text}
            </div>
        </div>
    );
}
