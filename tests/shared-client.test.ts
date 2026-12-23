import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveGoogleCredentials,
  hasSharedGoogleClient,
  SHARED_GOOGLE_CLIENT_ID,
  SHARED_GOOGLE_CLIENT_SECRET,
} from "../src/shared-client";
import { requestGoogleDeviceCode, pollForRefreshToken } from "../src/deviceflow";
import { bytesBody, makeHttpResponse, type HttpFn } from "../src/http";

const SHARED = { clientId: "shared-cid", clientSecret: "shared-sec" };
const NO_SHARED = { clientId: "", clientSecret: "" };

test("one-click default: new user with no credentials resolves to shared client", () => {
  const r = resolveGoogleCredentials({ clientId: "", clientSecret: "" }, SHARED);
  assert.deepEqual(r, { clientId: "shared-cid", clientSecret: "shared-sec", source: "shared" });
});

test("legacy BYOK target keeps its own client (refresh token is client-bound)", () => {
  const r = resolveGoogleCredentials({ clientId: "own-cid", clientSecret: "own-sec" }, SHARED);
  assert.equal(r.source, "own");
  assert.equal(r.clientId, "own-cid");
});

test("explicit toggle: useOwnClient=false forces shared, true forces own", () => {
  const base = { clientId: "own-cid", clientSecret: "own-sec" };
  assert.equal(resolveGoogleCredentials({ ...base, useOwnClient: false }, SHARED).source, "shared");
  assert.equal(resolveGoogleCredentials({ ...base, useOwnClient: true }, SHARED).source, "own");
  // Chose own but filled nothing in: no client, UI must ask for BYOK fields.
  assert.equal(
    resolveGoogleCredentials({ clientId: "", clientSecret: "", useOwnClient: true }, SHARED).source,
    "none",
  );
});

test("placeholder build (no shared client embedded): BYOK fallback or none", () => {
  assert.equal(hasSharedGoogleClient(NO_SHARED), false);
  assert.equal(
    resolveGoogleCredentials({ clientId: "own-cid", clientSecret: "own-sec", useOwnClient: false }, NO_SHARED).source,
    "own",
  );
  assert.equal(resolveGoogleCredentials({ clientId: "", clientSecret: "" }, NO_SHARED).source, "none");
  // Embedded constants are either both filled (release build) or both empty
  // (placeholder) — never half-configured.
  assert.equal(Boolean(SHARED_GOOGLE_CLIENT_ID), Boolean(SHARED_GOOGLE_CLIENT_SECRET));
});

test("one-click sign-in flow sends the shared client_id/secret end to end", async () => {
  const creds = resolveGoogleCredentials({ clientId: "", clientSecret: "" }, SHARED);
  const calls: { url: string; body: string }[] = [];
  const responses = [
    { ok: true, json: { device_code: "dc", user_code: "WXYZ", verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 } },
    { ok: false, json: { error: "authorization_pending" } },
    { ok: true, json: { access_token: "at", refresh_token: "rt-shared" } },
  ];
  let i = 0;
  const httpFn: HttpFn = async (req) => {
    calls.push({ url: req.url, body: String(req.body) });
    const r = responses[Math.min(i++, responses.length - 1)];
    return makeHttpResponse(
      r.ok ? 200 : 400,
      {},
      bytesBody(new TextEncoder().encode(JSON.stringify(r.json))),
    );
  };
  const code = await requestGoogleDeviceCode(creds.clientId, { httpFn });
  const rt = await pollForRefreshToken("google-drive", creds, code, { httpFn, sleep: async () => {} });
  assert.equal(rt, "rt-shared");
  assert.match(calls[0].body, /client_id=shared-cid/);
  assert.match(decodeURIComponent(calls[0].body), /auth\/drive\.file/);
  assert.match(calls[2].body, /client_id=shared-cid/);
  assert.match(calls[2].body, /client_secret=shared-sec/);
});
