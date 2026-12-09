// CSP violation reports: both browser formats become one log line each, without query strings, under a rate cap.
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";

import { cspReports } from "../src/csp-report.ts";

function post(body: string, method = "POST"): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    method,
  }) as unknown as IncomingMessage;
}

function response() {
  const r = {
    status: 0,
    writeHead(s: number) {
      r.status = s;
      return r;
    },
    end() {},
  };
  return r;
}

const url = (p: string) => new URL(p, "http://x");

test("both report formats are logged without query strings", async () => {
  const lines: Record<string, unknown>[] = [];
  const handle = cspReports((l) => lines.push(l));
  const legacy = JSON.stringify({
    "csp-report": {
      "document-uri": "https://play.example.test/?token=secret",
      "effective-directive": "img-src",
      "blocked-uri": "https://logos.example/a.png?projectId=abc",
      "source-file": "https://play.example.test/assets/index.js",
      "line-number": 12,
    },
  });
  const api = JSON.stringify([
    {
      type: "csp-violation",
      body: {
        documentURL: "https://admin.example.test/#/x",
        effectiveDirective: "connect-src",
        blockedURL: "wss://relay.example/?key=k",
      },
    },
    { type: "deprecation", body: {} },
  ]);
  for (const body of [legacy, api]) {
    const res = response();
    assert.equal(
      await handle(
        post(body),
        res as unknown as ServerResponse,
        url("/csp-report"),
      ),
      true,
    );
    assert.equal(res.status, 204);
  }
  assert.deepEqual(lines, [
    {
      msg: "csp violation",
      page: "https://play.example.test/",
      directive: "img-src",
      blocked: "https://logos.example/a.png",
      source: "https://play.example.test/assets/index.js",
      line: 12,
    },
    {
      msg: "csp violation",
      page: "https://admin.example.test/",
      directive: "connect-src",
      blocked: "wss://relay.example/",
      source: undefined,
      line: undefined,
    },
  ]);
});

test("other paths pass through; bad bodies and methods are refused", async () => {
  const handle = cspReports(() => {});
  assert.equal(
    await handle(
      post("{}"),
      response() as unknown as ServerResponse,
      url("/api/rooms"),
    ),
    false,
  );
  const bad = response();
  await handle(
    post("not json"),
    bad as unknown as ServerResponse,
    url("/csp-report"),
  );
  assert.equal(bad.status, 400);
  const get = response();
  await handle(
    post("", "GET"),
    get as unknown as ServerResponse,
    url("/csp-report"),
  );
  assert.equal(get.status, 405);
});

test("a flood is capped per minute", async () => {
  const lines: unknown[] = [];
  let now = 0;
  const handle = cspReports(
    (l) => lines.push(l),
    () => now,
  );
  const many = JSON.stringify(
    Array.from({ length: 100 }, () => ({
      type: "csp-violation",
      body: {
        documentURL: "https://a.b/",
        effectiveDirective: "img-src",
        blockedURL: "https://c.d/",
      },
    })),
  );
  await handle(
    post(many),
    response() as unknown as ServerResponse,
    url("/csp-report"),
  );
  assert.equal(lines.length, 60);
  now = 60_000;
  await handle(
    post(many),
    response() as unknown as ServerResponse,
    url("/csp-report"),
  );
  assert.equal(lines.length, 120);
});
