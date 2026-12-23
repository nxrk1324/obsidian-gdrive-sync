// OAuth 2.0 Device Authorization Grant (RFC 8628) for Google + Microsoft.
// User pastes their own client ID/secret once, presses Sign in, enters the
// short code in a browser; the plugin polls and stores the refresh token
// itself. No scripts, no manual token handling.
import { formBody, isOkStatus, type HttpFn } from "./http";

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresInSec: number;
  intervalSec: number;
}

export interface DeviceFlowDeps {
  httpFn: HttpFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function strField(
  json: Record<string, unknown>,
  key: string,
  fallback = "",
): string {
  const v = json[key];
  return typeof v === "string" ? v : fallback;
}

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const MS_SCOPE = "Files.ReadWrite.AppFolder offline_access";

async function postForm(
  httpFn: HttpFn,
  url: string,
  params: Record<string, string>,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const res = await httpFn({
    url,
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody(params),
  });
  let json: Record<string, unknown> = {};
  try {
    json = res.json<Record<string, unknown>>();
  } catch { /* non-JSON error body */ }
  return { ok: isOkStatus(res.status), status: res.status, json };
}

export async function requestGoogleDeviceCode(
  clientId: string,
  deps: DeviceFlowDeps,
): Promise<DeviceCode> {
  const httpFn = deps.httpFn;
  const { ok, status, json } = await postForm(
    httpFn,
    "https://oauth2.googleapis.com/device/code",
    { client_id: clientId, scope: GOOGLE_SCOPE },
  );
  if (!ok) throw new Error(`Google device code request failed: ${status} ${strField(json, "error")}`);
  return {
    deviceCode: strField(json, "device_code"),
    userCode: strField(json, "user_code"),
    verificationUrl: strField(json, "verification_url", "https://www.google.com/device"),
    expiresInSec: Number(json.expires_in ?? 1800),
    intervalSec: Number(json.interval ?? 5),
  };
}

export async function requestMicrosoftDeviceCode(
  clientId: string,
  tenant: string,
  deps: DeviceFlowDeps,
): Promise<DeviceCode> {
  const httpFn = deps.httpFn;
  const { ok, status, json } = await postForm(
    httpFn,
    `https://login.microsoftonline.com/${tenant || "common"}/oauth2/v2.0/devicecode`,
    { client_id: clientId, scope: MS_SCOPE },
  );
  if (!ok) throw new Error(`Microsoft device code request failed: ${status} ${strField(json, "error")}`);
  return {
    deviceCode: strField(json, "device_code"),
    userCode: strField(json, "user_code"),
    verificationUrl: strField(json, "verification_uri", "https://microsoft.com/devicelogin"),
    expiresInSec: Number(json.expires_in ?? 900),
    intervalSec: Number(json.interval ?? 5),
  };
}

/** Poll the token endpoint until the user approves in the browser.
 *  Handles authorization_pending / slow_down; throws on expiry or denial.
 *  Returns the refresh token. */
export async function pollForRefreshToken(
  provider: "google-drive" | "onedrive",
  creds: { clientId: string; clientSecret: string; tenant?: string },
  code: DeviceCode,
  deps: DeviceFlowDeps,
): Promise<string> {
  const httpFn = deps.httpFn;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => window.setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const url =
    provider === "google-drive"
      ? "https://oauth2.googleapis.com/token"
      : `https://login.microsoftonline.com/${creds.tenant || "common"}/oauth2/v2.0/token`;
  const params: Record<string, string> =
    provider === "google-drive"
      ? {
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          device_code: code.deviceCode,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }
      : {
          // Microsoft device flow is a public-client flow: no secret.
          client_id: creds.clientId,
          device_code: code.deviceCode,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        };
  const deadline = now() + code.expiresInSec * 1000;
  let interval = Math.max(1, code.intervalSec);
  for (;;) {
    await sleep(interval * 1000);
    if (now() > deadline) throw new Error("Sign-in code expired. Press Sign in again.");
    const { ok, json } = await postForm(httpFn, url, params);
    if (ok && typeof json.refresh_token === "string") return json.refresh_token;
    const err = strField(json, "error");
    if (err === "authorization_pending") continue;
    if (err === "slow_down") { interval += 5; continue; }
    if (err === "expired_token") throw new Error("Sign-in code expired. Press Sign in again.");
    if (err === "access_denied" || err === "authorization_declined")
      throw new Error("Sign-in was declined in the browser.");
    throw new Error(`Sign-in failed: ${err || "unknown error"}`);
  }
}

/** Best-effort account email for display in settings (Google only).
 *  Exchanges the refresh token and asks Drive about the user.
 *  Returns "" when the scope/endpoint does not allow it — sign-in
 *  itself never depends on this. */
export async function fetchGoogleAccountEmail(
  creds: { clientId: string; clientSecret: string },
  refreshToken: string,
  deps: DeviceFlowDeps,
): Promise<string> {
  try {
    const { ok, json } = await postForm(deps.httpFn, "https://oauth2.googleapis.com/token", {
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const access = strField(json, "access_token");
    if (!ok || !access) return "";
    const res = await deps.httpFn({
      url: "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
      method: "GET",
      headers: { Authorization: `Bearer ${access}` },
    });
    if (!isOkStatus(res.status)) return "";
    const about = res.json<{ user?: { emailAddress?: string } }>();
    return about.user?.emailAddress ?? "";
  } catch {
    return "";
  }
}
