# OD Sync

English | [繁體中文](README.zh-TW.md)

Sync your Obsidian vault to your own **Google Drive** or **OneDrive**, across
all your devices. Free, no third-party server — your notes only ever live in
your own cloud account. By **C&R Studio** — <https://odsync.cnrstudio.cc>

## Features

- **One-click Google sign-in**: install, press Sign in, enter a short code,
  approve. No Google Cloud project, no credentials to paste.
- **First-sync confirmation**: on a device that has never synced, OD Sync
  shows the cloud/device file counts and the merge plan first. Nothing is
  touched until you confirm; cancelling changes nothing.
- **Status bar**: always shows synced time / syncing / conflict count.
  Click it for details and conflict resolution.
- **Side-by-side conflict resolution**: when both sides changed a file,
  compare both versions and choose which one to keep.
- **English / 繁體中文 UI** (auto-follows Obsidian's language, switchable in
  settings).
- Pull on open, push on close (best effort), commands Pull now / Push now /
  Sync now, ribbon button.
- Near-real-time polling (1–30 min slider) and auto-push after editing
  (debounced, 10–300 s, default 10 s).
- Full scan + SHA-256 three-way diff (base manifest / local / remote):
  external edits are detected, non-empty vaults can be adopted as-is.
- Transactional sync: journal of actions executed one by one, hash-verified
  uploads/downloads, manifest committed last; a crash or dropped connection
  resumes on next open without duplicates or loss.
- Three-way Markdown merge: edits in different paragraphs merge
  automatically; both-append merges in push order; same-line edits become a
  conflict copy. Binary files go straight to conflict copies.
- Conflict copies don't proliferate: fixed name
  `name (衝突副本 device).md`, one per file per device, updated in place;
  copies never spawn copies; resolved deletions propagate as tombstones.
- Push lock: a short-lived lock file in the cloud (10 min expiry) stops
  simultaneous pushes from overwriting each other; uploads are verified by
  re-download.
- Case-only path collisions (`Note.md` vs `note.md`) stop the sync with a
  warning instead of silently eating a file.
- Deletes propagate via tombstones and are never resurrected by old copies.
- `.obsidian` folder excluded by default (toggle in settings).
- Google Drive and OneDrive providers; one target or both at once
  (double backup).
- Documents and binary attachments alike, SHA-256 compared, chunked
  uploads for large files.

## Installation

### Community plugins

Settings → Community plugins → Browse → search "OD Sync" → Install & enable.
(Available once directory review passes; until then use BRAT or manual.)

### BRAT (beta)

1. Install and enable BRAT from the community directory.
2. BRAT settings → Add Beta plugin → `nxrk1324/obsidian-gdrive-sync`.
3. Enable "OD Sync" in the community plugins list.

### Manual

1. Download `main.js` and `manifest.json` from GitHub Releases.
2. Put them in `<vault>/.obsidian/plugins/cnr-od-sync/`.
3. Reload Obsidian and enable "OD Sync".

> Upgrading from older builds: the plugin id is `cnr-od-sync`; rename the
> folder to `.obsidian/plugins/cnr-od-sync/` and move your existing
> `data.json` (it holds your credentials) with it — settings are kept.

## Setup (one-click sign-in, no project needed)

### Google Drive (default)

1. Install and enable the plugin.
2. Open the plugin settings; the Google Drive target is enabled by default.
3. Press **Sign in with Google**: the plugin shows a short code and opens
   google.com/device. Paste the code, sign in with your own Google account,
   approve.
4. Done. Press **Sync now** (or let pull-on-open run). On first sync you
   will see the confirmation screen with both file counts before anything
   changes. The Drive folder is created automatically.

No Google Cloud project, nothing to paste. Authorization uses the shared
OAuth app ("OD Sync") registered by the developer, C&R Studio; you grant it
the `drive.file` scope (only files the plugin itself creates — see
Disclosures). Your sign-in token is stored only in your vault's local
`data.json` and never passes through a developer server (there is none).

### OneDrive

OneDrive currently uses your own Azure app (step-by-step wizard in the
plugin's Advanced section):

1. Register an app in Azure App registrations (personal + work accounts).
2. Add Microsoft Graph permissions `Files.ReadWrite.AppFolder` and
   `offline_access`; under Authentication enable **Allow public client
   flows**. Files live in the app folder and cannot touch the rest of your
   OneDrive.
3. Paste the Application (client) ID into the plugin settings (no secret).
4. Press **Sign in with Microsoft** and enter the code shown.
   Tenant: `common` (personal + work) or `consumers` (personal only).

### Advanced: bring your own Google OAuth client (BYOK)

Prefer not to use the shared app? Expand **Advanced: use my own Google
OAuth client (BYOK)**, turn on "Use my own OAuth client", and follow the
5-step wizard:

1. Create a Google Cloud project.
2. Enable the **Google Drive API**.
3. OAuth consent screen: External, add the `drive.file` scope, and
   **Publish app (In production)** or sign-in expires in 7 days.
   Do not upload a logo — that triggers brand review.
4. Create an OAuth client of type **"TVs and Limited Input devices"** and
   paste its Client ID and secret into the plugin settings.
5. Press **Sign in with Google**, enter the code, approve.

Upgrading from a BYOK build: your existing sign-in is kept and continues to
use your own credentials. To switch to one-click, turn off "Use my own
OAuth client" and press Sign in again.

> Advanced fallback: a manual Refresh token field remains in settings.
> Normal users never need it; Sign in fills it automatically.

### Multiple vaults

A plugin instance lives inside one vault. For multiple vaults, install the
plugin in each, give each its own sync target, and keep cloud folders
separate. Accounts may be shared or different per vault.

## Sync behaviour and conflict rules

- Before pushing, the cloud manifest is checked: your version only
  overwrites if the cloud still matches your base. If another device pushed
  first, you go through the conflict flow instead of overwriting.
- Both sides changed the same file: three-way merge is attempted first
  (different paragraphs, appends); only unmergeable edits produce a
  conflict copy. Both versions survive until you resolve them side by side
  from the status bar.
- Crash mid-sync: the journal is stored locally and resumed on next open;
  completed actions are not repeated; the manifest updates last.
- Deletions propagate to other devices and are not resurrected.

## Limitations

- **Not real-time collaboration**: file sync moves whole files; two people
  editing the same line still need a manual merge. With 1-minute polling
  plus auto-push, relay-editing latency is seconds to a minute.
- No sync while Obsidian is closed; iOS does not sync in the background —
  it pulls when you open the app.
- Google Drive defaults to one-click sign-in (shared app); OneDrive still
  needs your own Azure app (see Setup).

## Privacy

- Notes and attachments travel only between your devices and your own
  Google Drive / OneDrive. No third-party server, no data collection, no
  analytics.
- Google Drive uses the `drive.file` scope: the plugin can only access
  files it created itself, never the rest of your Drive.
- OneDrive uses the app folder: files live in a dedicated folder.
- One-click sign-in uses C&R Studio's shared OAuth app to obtain your
  consent; the refresh token stays in your local `data.json`, is never sent
  to the developer, and the developer has no server that could see your
  token or notes.
- Full policy: <https://odsync.cnrstudio.cc/privacy.html>

## Disclosures

- **Network access**: the plugin connects only to Google
  (`oauth2.googleapis.com`, `www.googleapis.com`, Drive API) and Microsoft
  (`login.microsoftonline.com`, `graph.microsoft.com`, OneDrive/Graph API),
  depending on which targets you enable. It never connects to the developer
  or any other third party.
- **Shared OAuth app (one-click sign-in)**: Google Drive defaults to the
  shared OAuth app ("OD Sync") registered by the developer, C&R Studio, so
  you do not need your own Google Cloud project. Scope is `drive.file`
  only. Your refresh token is stored only in your vault's local plugin
  settings file `data.json`, is never sent to the developer, and the plugin
  contacts no developer server. You can revoke access anytime in your
  Google account's third-party access page.
- **Bring your own credentials (BYOK, advanced)**: you may instead use your
  own Google Cloud / Azure app and provide its OAuth Client ID (Google also
  needs the Client Secret). Sign-in still completes inside the plugin via
  device code; credentials are stored only in local `data.json`. OneDrive
  currently works this way only.
- **Data flow**: notes and attachments move only between your devices and
  your own Google Drive / OneDrive. The developer receives, stores and
  analyses no user data. No tracking, no ads.
- **Clipboard access**: write-only, and only when you press the
  "Copy code & open page" button during sign-in. It copies the
  short device sign-in code shown on screen so you can paste it on the
  Google/Microsoft sign-in page. The plugin never reads your clipboard.
- **Paid features**: none. The plugin is completely free; there is no paid
  tier or subscription.
- **Scopes**: Google `drive.file` (only files the plugin created);
  OneDrive `Files.ReadWrite.AppFolder` (app folder only).

## Development

```bash
npm install
npm test        # mock tests (engine + features + providers + 0.5.0 UI logic)
npm run build   # tsc typecheck + esbuild bundle to main.js
```

Architecture:

```
src/engine.ts    Sync engine: scan, diff, conflicts, journal, preview (API-decoupled, mock-tested)
src/provider.ts  StorageProvider interface: list/upload/download/delete/metadata/manifest
src/drive.ts     Google Drive implementation (drive.file scope)
src/onedrive.ts  OneDrive implementation (Microsoft Graph, Files.ReadWrite.AppFolder)
src/merge.ts     Three-way merge (paragraph merge / append / same-line conflict)
src/debounce.ts  Auto-push debounce
src/main.ts      Obsidian shell: settings, commands, status bar, modals, polling, auto-push
src/deviceflow.ts Device-code sign-in (Google/Microsoft); wizard UI in main.ts
src/http.ts       HTTP abstraction; production uses Obsidian requestUrl
src/shared-client.ts Shared one-click OAuth client (embedded) + BYOK selection
src/i18n.ts      English / 繁體中文 UI strings
src/status.ts    Status-bar state and formatting
src/conflicts.ts Conflict-copy pairing and resolution planning
tests/           Mock tests
```

Remote files are stored flat in one folder with URL-encoded names; real
paths live in the manifest. The encoding is injective: `a/b.md`, `a__b.md`
and `a%2Fb.md` never collide.

## License

MIT, see [LICENSE](LICENSE).
