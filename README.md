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
`data.json` and never passes through a developer server (there is none). The settings
page shows the signed-in account email and a Sign out button, so you can
always see which account this vault syncs to.

### Multiple vaults

A plugin instance lives inside one vault. For multiple vaults, install the
plugin in each, give each its own sync target, and keep cloud folders
separate. Accounts may be shared or different per vault.

## 使用教學

圖文版：[docs/使用說明.md](docs/使用說明.md)。外掛設定頁最上方也有「使用教學」入口，命令面板搜尋「使用教學」可開啟步驟視窗。

### 1. 登入

設定 → OD Sync → Sign in。小視窗顯示代碼（已自動複製），按「開啟授權頁」貼上代碼，選自己的 Google 帳號按允許。每台裝置做一次，之後不用再登入。

### 2. 個人同步

登入後自動同步：開啟拉取、編輯後約 10 秒推送、定時輪詢。手動指令（Ctrl+P）：立即拉取／立即推送／立即同步。第一次同步會先顯示兩邊檔案數量，確認後才開始，不會清掉原有筆記。

### 3. 建立共用群組

不同帳號共用同一份筆記。每個群組 = vault 裡一個同名資料夾，群組 A（工作）和群組 B（家人）互不干擾。

邀請的人：設定 → OD Sync → 共用群組 → 建立並邀請 → 輸入群組名稱 → 輸入對方 Gmail。

![邀請成員](docs/guide/invite.png)

建立後顯示邀請碼，已自動複製，傳給對方。

![邀請碼](docs/guide/invite-code.png)

### 4. 對方加入

對方：設定 → OD Sync → 共用群組 → 貼邀請碼加入。授權頁確認顯示自己的 email，勾選同步檔按允許。對方回傳他的邀請碼，你也貼上加入並勾選一次。之後不用再勾。

邀請碼被外人拿到也進不來：同步檔只分享給被邀請的 email，兩道都要對。

### 5. 日常使用

整個 vault 群組所有筆記圖片自動同步；指定資料夾群組只同步該資料夾。編輯後約 10 秒自動同步。同步檔收納在 Drive 的「OD Sync」資料夾，不散在首頁。附件單檔上限 10MB，超限通知跳過。

### 6. 衝突與刪除

兩邊同時改同一篇：不互相覆蓋，產生衝突副本保留兩份。

對方刪了檔案：你的檔案先保留，左邊出現垃圾桶 icon，開啟筆記頂部有橫幅。按「套用」才刪除，「略過」保留。設定頁也能一次處理全部待確認項目。

![待確認刪除](docs/guide/pending-delete.png)

![設定頁待確認](docs/guide/settings-pending.png)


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
  sign-in setup is being simplified; Google Drive one-click sign-in is the supported path.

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
src/shared-client.ts Shared one-click OAuth client (embedded)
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
