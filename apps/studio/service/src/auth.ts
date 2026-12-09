// Sessions: a random token in an httpOnly SameSite=Lax cookie (24 h), in memory. `--no-auth` answers one
// fixed local owner for everything (tests and local use).

import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { Address } from "viem";

import { HttpError } from "../../src/api-types.ts";

export type Who = { address: Address; label: string; owner: boolean; noAuth?: boolean };
export type Session = Who & { token: string; expires: number };

export const COOKIE = "builder_session";

/** Changing worlds and approving rooms is for owners (and `--no-auth`). */
export function requireOwner(who: Who): void {
    if (!who.owner && !who.noAuth) throw new HttpError(403, "owner only");
}
export const LOCAL_WHO: Who = { address: "0x0000000000000000000000000000000000000000", label: "local", owner: true, noAuth: true };

export class SessionStore {
    private readonly sessions = new Map<string, Session>();
    private readonly ttlMs: number;
    private readonly now: () => number;
    constructor(ttlMs: number, now: () => number = Date.now) {
        this.ttlMs = ttlMs;
        this.now = now;
    }

    create(who: Who): Session {
        const s: Session = { ...who, token: randomBytes(32).toString("base64url"), expires: this.now() + this.ttlMs };
        this.sessions.set(s.token, s);
        return s;
    }

    get(token: string | undefined): Session | undefined {
        if (!token) return undefined;
        const s = this.sessions.get(token);
        if (!s) return undefined;
        if (s.expires <= this.now()) {
            this.sessions.delete(token);
            return undefined;
        }
        return s;
    }

    delete(token: string | undefined): void {
        if (token) this.sessions.delete(token);
    }

    /** an admin removed from the list loses every session */
    revokeAddress(address: Address): void {
        for (const [t, s] of this.sessions) if (s.address === address) this.sessions.delete(t);
    }

    get size(): number {
        return this.sessions.size;
    }
}

export function parseCookies(header: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of (header ?? "").split(";")) {
        const i = part.indexOf("=");
        if (i < 0) continue;
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}

export function sessionToken(req: IncomingMessage): string | undefined {
    return parseCookies(req.headers.cookie)[COOKIE];
}

export function setSessionCookie(res: ServerResponse, token: string, maxAgeSec: number): void {
    res.setHeader("Set-Cookie", `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`);
}

export function clearSessionCookie(res: ServerResponse): void {
    res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}
