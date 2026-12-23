import { test } from "node:test";
import assert from "node:assert/strict";
import {
  requestGoogleDeviceCode,
  requestMicrosoftDeviceCode,
  pollForRefreshToken,
  fetchGoogleAccountEmail,
} from "../src/deviceflow";
import { bytesBody, makeHttpResponse, type HttpFn } from "../src/http";

function mockHttp(responses: { ok: boolean; status?: number; json: unknown }[]) {
  const calls: { url: string; body: string }[] = [];
  let i = 0;
  const fn: HttpFn = async (req) => {
    calls.push({ url: req.url, body: String(req.body) });
    const r = responses[Math.min(i++, responses.length - 1)];
    return makeHttpResponse(
      r.status ?? (r.ok ? 200 : 400),
      {},
      bytesBody(new TextEncoder().encode(JSON.stringify(r.json))),
    );
  };
  return { fn, calls };
}
const noSleep = async () => {};

test("google device code request sends client_id and drive.file scope", async () => {
  const { fn, calls } = mockHttp([{ ok: true, json: {
    device_code: "dc", user_code: "ABCD-EFGH",
    verification_url: "https://www.google.com/device", expires_in: 1800, interval: 5 } }]);
  const code = await requestGoogleDeviceCode("cid", { httpFn: fn });
  assert.equal(code.userCode, "ABCD-EFGH");
  assert.match(calls[0].url, /oauth2\.googleapis\.com\/device\/code/);
  assert.match(calls[0].body, /client_id=cid/);
  assert.match(decodeURIComponent(calls[0].body), /auth\/drive\.file/);
});

test("poll: pending -> slow_down -> success returns refresh token", async () => {
  const { fn, calls } = mockHttp([
    { ok: false, json: { error: "authorization_pending" } },
    { ok: false, json: { error: "slow_down" } },
    { ok: true, json: { access_token: "at", refresh_token: "rt-123" } },
  ]);
  const sleeps: number[] = [];
  const rt = await pollForRefreshToken("google-drive",
    { clientId: "cid", clientSecret: "sec" },
    { deviceCode: "dc", userCode: "U", verificationUrl: "v", expiresInSec: 1800, intervalSec: 5 },
    { httpFn: fn, sleep: async (ms) => { sleeps.push(ms); } });
  assert.equal(rt, "rt-123");
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [5000, 5000, 10000]); // slow_down adds 5s
  assert.match(decodeURIComponent(calls[0].body), /grant_type=urn:ietf:params:oauth:grant-type:device_code/);
  assert.match(calls[0].body, /client_secret=sec/);
});

test("poll: expired and declined throw clear errors", async () => {
  const code = { deviceCode: "dc", userCode: "U", verificationUrl: "v", expiresInSec: 60, intervalSec: 5 };
  const exp = mockHttp([{ ok: false, json: { error: "expired_token" } }]);
  await assert.rejects(pollForRefreshToken("google-drive",
    { clientId: "c", clientSecret: "s" }, code, { httpFn: exp.fn, sleep: noSleep }), /expired/);
  const den = mockHttp([{ ok: false, json: { error: "access_denied" } }]);
  await assert.rejects(pollForRefreshToken("google-drive",
    { clientId: "c", clientSecret: "s" }, code, { httpFn: den.fn, sleep: noSleep }), /declined/);
});

test("microsoft device code + poll sends no client_secret", async () => {
  const req = mockHttp([{ ok: true, json: {
    device_code: "dc", user_code: "XYZ",
    verification_uri: "https://microsoft.com/devicelogin", expires_in: 900, interval: 5 } }]);
  const code = await requestMicrosoftDeviceCode("cid", "common", { httpFn: req.fn });
  assert.equal(code.verificationUrl, "https://microsoft.com/devicelogin");
  assert.match(req.calls[0].url, /login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/devicecode/);
  const poll = mockHttp([{ ok: true, json: { refresh_token: "ms-rt" } }]);
  const rt = await pollForRefreshToken("onedrive",
    { clientId: "cid", clientSecret: "sec", tenant: "common" }, code,
    { httpFn: poll.fn, sleep: noSleep });
  assert.equal(rt, "ms-rt");
  assert.doesNotMatch(poll.calls[0].body, /client_secret/);
});

test("fetchGoogleAccountEmail: returns email, and empty on failure", async () => {
  const ok = mockHttp([
    { ok: true, json: { access_token: "at" } },
    { ok: true, json: { user: { emailAddress: "a@example.com" } } },
  ]);
  assert.equal(
    await fetchGoogleAccountEmail({ clientId: "c", clientSecret: "s" }, "rt", { httpFn: ok.fn }),
    "a@example.com",
  );
  const bad = mockHttp([{ ok: false, json: { error: "invalid_grant" } }]);
  assert.equal(
    await fetchGoogleAccountEmail({ clientId: "c", clientSecret: "s" }, "rt", { httpFn: bad.fn }),
    "",
  );
});
