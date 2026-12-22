// Shared ("one-click") Google OAuth client for OD Sync.
//
// The developer registers ONE OAuth client (type "TVs and Limited Input
// devices") under the OD Sync Google Cloud project and embeds its
// client ID/secret here, so a new user just presses "Sign in with Google"
// — no Google Cloud project of their own, nothing to paste.
//
// Notes for maintainers:
// - A device-flow client secret embedded in a distributed app is not a
//   real secret (Google treats installed-app clients this way); it only
//   identifies the app. User data protection comes from the drive.file
//   scope and from each user's own consent + refresh token, which is
//   stored only in that user's local data.json and never sent to the
//   developer (there is no developer server).
// - Fill in the two constants below from the shared client registration,
//   then rebuild. Empty strings = shared sign-in not configured in this
//   build; the settings UI then points users at the advanced BYOK path.
// - Users who already signed in with their own client (BYOK, pre-0.4.0)
//   keep using it: a refresh token is bound to the client that issued it,
//   so silently switching clients would break their sign-in. They can
//   switch explicitly via the advanced toggle and sign in again.
export const SHARED_GOOGLE_CLIENT_ID = "1080283918784-5dpg38090rm6d4lfp8g86kkodpfnd7mi.apps.googleusercontent.com";
export const SHARED_GOOGLE_CLIENT_SECRET = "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";

export interface GoogleCredentialChoice {
  clientId: string;
  clientSecret: string;
  source: "shared" | "own" | "none";
}

export interface GoogleTargetCredentials {
  clientId: string;
  clientSecret: string;
  /** Explicit user choice. undefined = legacy target from before the
   *  shared client existed: keep BYOK if credentials were filled in,
   *  otherwise use the shared client. */
  useOwnClient?: boolean;
}

export function hasSharedGoogleClient(
  shared: { clientId: string; clientSecret: string } = {
    clientId: SHARED_GOOGLE_CLIENT_ID,
    clientSecret: SHARED_GOOGLE_CLIENT_SECRET,
  },
): boolean {
  return Boolean(shared.clientId && shared.clientSecret);
}

/** Decide which Google OAuth client a target signs in / syncs with.
 *  Default (new users): the shared one-click client.
 *  Advanced/BYOK: the user's own client, only when explicitly chosen or
 *  when a legacy target already has its own credentials filled in. */
export function resolveGoogleCredentials(
  target: GoogleTargetCredentials,
  shared: { clientId: string; clientSecret: string } = {
    clientId: SHARED_GOOGLE_CLIENT_ID,
    clientSecret: SHARED_GOOGLE_CLIENT_SECRET,
  },
): GoogleCredentialChoice {
  const own = { clientId: target.clientId.trim(), clientSecret: target.clientSecret.trim() };
  const hasOwn = Boolean(own.clientId && own.clientSecret);
  const wantOwn = target.useOwnClient ?? hasOwn;
  if (wantOwn) {
    return hasOwn ? { ...own, source: "own" } : { clientId: "", clientSecret: "", source: "none" };
  }
  if (hasSharedGoogleClient(shared)) {
    return { clientId: shared.clientId, clientSecret: shared.clientSecret, source: "shared" };
  }
  // Shared client not embedded in this build: fall back to BYOK if present.
  return hasOwn ? { ...own, source: "own" } : { clientId: "", clientSecret: "", source: "none" };
}
