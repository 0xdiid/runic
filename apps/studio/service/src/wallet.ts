// Wallet sign-in: the browser sends base64 of `{message, signature}`, an EIP-4361 message signed with
// personal_sign. It is checked offline and yields the wallet address.

import { getAddress, verifyMessage, type Address, type Hex } from "viem";
import { parseSiweMessage } from "viem/siwe";

export class SignInError extends Error {}

const MAX_CLOCK_SKEW_MS = 5 * 60_000;
/** The client asks for 7 days (apps/client walletIdentity SIGN_IN_DAYS). */
const MAX_LIFETIME_MS = 8 * 24 * 3600_000;

/**
 * The address that signed `token`. `hosts` are the domains a message may be signed for: server
 * configuration only, never a request header.
 */
export async function verifySignIn(token: string, hosts: readonly string[], now = Date.now()): Promise<Address> {
    let message: unknown, signature: unknown;
    try {
        ({ message, signature } = JSON.parse(Buffer.from(token, "base64").toString("utf8")));
    } catch {
        throw new SignInError("sign-in token is not base64 JSON");
    }
    if (typeof message !== "string" || typeof signature !== "string") throw new SignInError("sign-in token needs a message and a signature");
    const m = parseSiweMessage(message);
    if (!m.address || !m.domain || !m.issuedAt || !m.expirationTime) throw new SignInError("sign-in message needs an address, a domain, issuedAt and expirationTime");
    if (!hosts.includes(m.domain)) throw new SignInError(`sign-in message is for ${m.domain}, not this site`);
    const issued = m.issuedAt.getTime();
    const expires = m.expirationTime.getTime();
    // Written so an unparsable date (NaN) fails each check.
    if (!(expires > now)) throw new SignInError("sign-in has expired");
    if (!(issued <= now + MAX_CLOCK_SKEW_MS)) throw new SignInError("sign-in is dated in the future");
    if (!(expires - issued <= MAX_LIFETIME_MS)) throw new SignInError("sign-in lasts too long");
    // Externally owned accounts only: a smart contract wallet (ERC-1271) needs a chain call and is refused.
    const ok = await verifyMessage({ address: m.address, message, signature: signature as Hex }).catch(() => false);
    if (!ok) throw new SignInError("signature does not match the address");
    return getAddress(m.address);
}
