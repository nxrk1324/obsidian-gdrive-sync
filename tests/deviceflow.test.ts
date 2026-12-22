import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requestGoogleDeviceCode,
  requestMicrosoftDeviceCode,
  pollForRefreshToken,
} from "../src/deviceflow";

function mockFetch(responses: { ok: boolean; status?: number; json: unknown }[]) {
  const calls: { url: string; body: string }[] = [];
  let i = 0;
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: String(init.body) });
    const r = responses[Math.min(i++, responses.length - 1)];
    return { ok: r.ok, status: r.status ?? (r.ok ? 200 : 400), json: async () => r.json };
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const noSleep = async () => {};

test("google device code request sends client_id and drive.file scope", async () => {
  const { fn, calls } = mockFetch([{ ok: true, json: {
    device_code: "dc", user_code: "ABCD-EFGH",
    verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 } }]);
  const code = await requestGoogleDeviceCode("cid", { fetchFn: fn });
  assert.equal(code.userCode, "ABCD-EFGH");
  assert.match(calls[0].url, /oauth2\.googleapis\.com\/device\/code/);
  assert.match(calls[0].body, /client_id=cid/);
  assert.match(decodeURIComponent(calls[0].body), /auth\/drive\.file/);
});

test("poll: pending -> slow_down -> success returns refresh token", async () => {
  const { fn, calls } = mockFetch([
    { ok: false, json: { error: "authorization_pending" } },
    { ok: false, json: { error: "slow_down" } },
    { ok: true, json: { access_token: "at", refresh_token: "rt-123" } },
  ]);
  const sleeps: number[] = [];
  const rt = await pollForRefreshToken("google-drive",
    { clientId: "cid", clientSecret: "sec" },
    { deviceCode: "dc", userCode: "U", verificationUrl: "v", expiresInSec: 1800, intervalSec: 5 },
    { fetchFn: fn, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(rt, "rt-123");
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [5000, 5000, 10000]); // slow_down adds 5s
  assert.match(decodeURIComponent(calls[0].body), /grant_type=urn:ietf:params:oauth:grant-type:device_code/);
  assert.match(calls[0].body, /client_secret=sec/);
});

test("poll: expired and declined throw clear errors", async () => {
  const code = { deviceCode: "dc", userCode: "U", verificationUrl: "v", expiresInSec: 60, intervalSec: 5 };
  const exp = mockFetch([{ ok: false, json: { error: "expired_token" } }]);
  await assert.rejects(pollForRefreshToken("google-drive",
    { clientId: "c", clientSecret: "s" }, code, { fetchFn: exp.fn, sleep: noSleep }), /expired/);
  const den = mockFetch([{ ok: false, json: { error: "access_denied" } }]);
  await assert.rejects(pollForRefreshToken("google-drive",
    { clientId: "c", clientSecret: "s" }, code, { fetchFn: den.fn, sleep: noSleep }), /declined/);
});

test("microsoft device code + poll sends no client_secret", async () => {
  const req = mockFetch([{ ok: true, json: {
    device_code: "dc", user_code: "XYZ",
    verification_uri: "https://microsoft.com/devicelogin", expires_in: 900, interval: 5 } }]);
  const code = await requestMicrosoftDeviceCode("cid", "common", { fetchFn: req.fn });
  assert.equal(code.verificationUrl, "https://microsoft.com/devicelogin");
  assert.match(req.calls[0].url, /login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/devicecode/);
  const poll = mockFetch([{ ok: true, json: { refresh_token: "ms-rt" } }]);
  const rt = await pollForRefreshToken("onedrive",
    { clientId: "cid", clientSecret: "sec", tenant: "common" }, code,
    { fetchFn: poll.fn, sleep: noSleep });
  assert.equal(rt, "ms-rt");
  assert.doesNotMatch(poll.calls[0].body, /client_secret/);
});
