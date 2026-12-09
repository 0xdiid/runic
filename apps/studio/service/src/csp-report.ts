// Content-Security-Policy violation reports from every site (deploy/Caddyfile routes /csp-report here). Browsers send
// either `report-uri` bodies ({"csp-report": {...}}) or Reporting API batches ([{type: "csp-violation", body}]).
// Each violation becomes one log line; query strings are dropped so no token reaches the log.

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger } from "./log.ts";

export const CSP_REPORT_PATH = "/csp-report";
const MAX_BODY = 64 * 1024;
// ponytail: one global cap; per-address limits if a client ever floods it
const MAX_PER_MINUTE = 60;

export type Violation = {
  page: string;
  directive: string;
  blocked: string;
  source?: string;
  line?: number;
};

/** A URL without its query and fragment; a keyword such as `inline` or `eval` as it is. */
const bare = (u: unknown): string => {
  const s = typeof u === "string" ? u : "";
  try {
    const url = new URL(s);
    return `${url.origin}${url.pathname}`;
  } catch {
    return s.slice(0, 80);
  }
};

/** The violations in a report body, in either format. */
export function violations(body: unknown): Violation[] {
  const one = (r: Record<string, unknown>, legacy: boolean): Violation => ({
    page: bare(legacy ? r["document-uri"] : r.documentURL),
    directive: String(
      (legacy
        ? (r["effective-directive"] ?? r["violated-directive"])
        : r.effectiveDirective) ?? "",
    ),
    blocked: bare(legacy ? r["blocked-uri"] : r.blockedURL),
    source: (legacy ? r["source-file"] : r.sourceFile)
      ? bare(legacy ? r["source-file"] : r.sourceFile)
      : undefined,
    line: Number(legacy ? r["line-number"] : r.lineNumber) || undefined,
  });
  if (Array.isArray(body)) {
    return body
      .filter(
        (r) =>
          r &&
          typeof r === "object" &&
          (r as { type?: unknown }).type === "csp-violation",
      )
      .map((r) =>
        one((r as { body?: Record<string, unknown> }).body ?? {}, false),
      );
  }
  const legacy = (body as { "csp-report"?: Record<string, unknown> } | null)?.[
    "csp-report"
  ];
  return legacy ? [one(legacy, true)] : [];
}

/** Handles POST /csp-report: logs each violation and answers 204. Returns false for any other request. */
export function cspReports(log: Logger, now: () => number = Date.now) {
  let window = 0;
  let count = 0;
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (url.pathname !== CSP_REPORT_PATH) return false;
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" });
      res.end();
      return true;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_BODY) {
        res.writeHead(413);
        res.end();
        return true;
      }
      chunks.push(c as Buffer);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.writeHead(400);
      res.end();
      return true;
    }
    const minute = Math.floor(now() / 60_000);
    if (minute !== window) [window, count] = [minute, 0];
    for (const v of violations(parsed)) {
      if (count++ >= MAX_PER_MINUTE) break;
      log({ msg: "csp violation", ...v });
    }
    res.writeHead(204);
    res.end();
    return true;
  };
}
