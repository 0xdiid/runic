// The admin allow-list: rooms/admins.json `{admins:[{address, label, owner?}]}`, re-read when it changes.

import { existsSync, readFileSync, statSync } from "node:fs";
import { getAddress, isAddress, type Address } from "viem";

export type Admin = { address: Address; label: string; owner: boolean };

export class AdminList {
    private admins: Admin[] = [];
    private mtime = -1;
    private readonly file: string;

    constructor(file: string) {
        this.file = file;
        this.reload();
    }

    /** Re-read when the file's mtime changed (a removed admin loses access on the next request). */
    reload(): void {
        if (!existsSync(this.file)) {
            this.admins = [];
            this.mtime = -1;
            return;
        }
        const m = statSync(this.file).mtimeMs;
        if (m === this.mtime) return;
        this.admins = parseAdmins(readFileSync(this.file, "utf8"));
        this.mtime = m;
    }

    all(): Admin[] {
        this.reload();
        return [...this.admins];
    }

    find(address: string): Admin | undefined {
        this.reload();
        if (!isAddress(address)) return undefined;
        const a = getAddress(address);
        return this.admins.find((x) => x.address === a);
    }
}

export function parseAdmins(text: string): Admin[] {
    const j = JSON.parse(text) as { admins?: Array<{ address?: string; label?: string; owner?: boolean }> };
    if (!Array.isArray(j.admins)) throw new Error("admins.json: no admins[]");
    return j.admins.map((a, i) => {
        if (!a.address || !isAddress(a.address)) throw new Error(`admins.json: admins[${i}].address is not an address`);
        return { address: getAddress(a.address), label: String(a.label ?? a.address.slice(0, 8)), owner: a.owner === true };
    });
}
