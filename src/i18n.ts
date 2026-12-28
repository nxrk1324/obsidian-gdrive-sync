// Minimal i18n: English + Traditional Chinese (zh-TW).
// Language setting: "auto" follows Obsidian's UI language, or force en/zh-TW.

export type Language = "en" | "zh-TW";
export type LanguageSetting = "auto" | Language;

const en = {
  pullNow: "Pull now",
  pushNow: "Push now",
  syncNow: "Sync now",
  signInFirst: "OD Sync: sign in first (plugin settings).",
  syncDone: "{provider} ({mode}): {count} action(s){resumed}.",
  resumedJournal: ", resumed journal",
  syncFailed: "OD Sync failed: {error}",
  signedInNotice: "OD Sync: signed in.",
  signInFailed: "OD Sync sign-in failed: {error}",

  statusIdle: "OD Sync",
  statusSyncing: "OD Sync: syncing…",
  statusSynced: "OD Sync: synced {time}",
  statusConflicts: "OD Sync: ⚠ {count} conflict(s)",
  statusError: "OD Sync: error",
  statusNotSignedIn: "OD Sync: not signed in",
  statusTitle: "OD Sync status — click for details",
  statusDetailTitle: "OD Sync status",
  lastSync: "Last sync: {time}",
  neverSynced: "Never synced yet.",
  lastResult: "Last result: {result}",
  lastError: "Last error: {error}",
  conflictsFound: "{count} conflict copy file(s) waiting to be resolved.",
  noConflicts: "No conflicts.",
  resolve: "Resolve",
  close: "Close",

  firstSyncTitle: "First sync — please confirm",
  firstSyncBody:
    "This device has never synced with {provider} before. Nothing has been changed yet.",
  firstSyncCounts: "Cloud: {remote} file(s) · This device: {local} file(s).",
  firstSyncPlan:
    "After you confirm, OD Sync will merge both sides: {upload} upload(s), {download} download(s), {conflict} conflict(s) kept as copies, {del} deletion(s). Files that differ on both sides are never overwritten silently.",
  firstSyncConfirm: "Merge and start syncing",
  firstSyncCancel: "Cancel",
  firstSyncCancelled: "OD Sync: first sync cancelled, nothing was changed.",

  conflictTitle: "Resolve conflict",
  conflictBody:
    "Both sides changed this file. Compare them and choose which version to keep. The other version is removed only after you choose.",
  conflictMine: "This device (current file)",
  conflictCopy: "Conflict copy (other version)",
  keepMine: "Keep this device's version",
  keepCopy: "Keep the conflict copy",
  keepBoth: "Keep both (decide later)",
  conflictResolved: "OD Sync: conflict resolved for {path}.",
  binaryNote: "(binary file, {size} bytes — preview not available)",

  settingsLanguage: "Language / 語言",
  settingsLanguageDesc: "Interface language. Auto follows Obsidian's language.",
  languageAuto: "Auto",
  pollInterval: "Poll interval (minutes)",
  pollIntervalDesc: "How often to pull while Obsidian is open.",
  deviceName: "Device name",
  deviceNameDesc: "Used in conflict copy file names.",
  pullOnOpen: "Pull on open",
  pushOnClose: "Push on close (best effort)",
  autoPush: "Auto-push after editing",
  autoPushDesc: "Push a few seconds after you stop typing.",
  autoPushDelay: "Auto-push delay (seconds)",
  syncObsidianDir: "Sync config folder",
  syncObsidianDirDesc: "Off by default to avoid plugin/settings fights between devices.",
  syncTarget: "Sync target {n}",
  syncTargets: "Sync targets",
  enabled: "Enabled",
  provider: "Provider",
  signedIn: "Signed in. Press Sign in again to re-authorize.",
  notSignedInSharedMissing:
    "Not signed in yet. Shared sign-in is not configured in this build — use Advanced below to bring your own OAuth client.",
  notSignedIn: "Not signed in yet.",
  signInGoogle: "Sign in with Google",
  signInMicrosoft: "Sign in with Microsoft",
  signInGoogleSharedDesc:
    "One click: shows a short code, enter it in your browser and approve. No Google Cloud project needed. Your sign-in token is stored only in this vault's data.json and never sent to the developer.",
  signInDesc: "Shows a short code; enter it in your browser. The plugin stores the sign-in automatically.",
  signInButton: "Sign in",
  enterCodeAt: "Enter this code at {url} : ",
  copyCodeOpen: "Copy code",
  codeCopied: "Code copied.",
  signInCodeTitle: "Sign-in code",
  signInCodeHint: "Copied. Open the approval page, paste the code, and approve. This window closes by itself.",
  openApprovalPage: "Open approval page",
  waitingApproval: "Waiting for approval…",
  signedInAs: "Signed in as {email}.",
  signOut: "Sign out",
  signedOut: "OD Sync: signed out.",
  signedInCanSync: "Signed in. You can run Sync now.",
  signInFailedStatus: "Sign-in failed: {error}",
  noClientGoogle:
    "No OAuth client available. Open Advanced below and paste your own Client ID and secret, then sign in.",
  noClientMicrosoft: "Paste your Application (client) ID in Advanced below first.",
  advancedGoogle: "Advanced: use my own Google OAuth client (BYOK)",
  advancedMicrosoft: "Advanced: Microsoft app registration (BYOK)",
  useOwnClient: "Use my own OAuth client",
  useOwnClientDesc:
    "Off (default): sign in with the developer's shared OD Sync app — nothing to set up. On: use your own Google Cloud OAuth client below. Switching requires pressing Sign in again.",
  useOwnClientDescNoShared:
    "This build has no shared client embedded, so your own OAuth client below is required. Switching requires pressing Sign in again.",
  open: "Open",
} as const;

export type MessageKey = keyof typeof en;

const zhTW: Record<MessageKey, string> = {
  pullNow: "立即拉取",
  pushNow: "立即推送",
  syncNow: "立即同步",
  signInFirst: "OD Sync：請先登入（外掛設定）。",
  syncDone: "{provider}（{mode}）：{count} 個動作{resumed}。",
  resumedJournal: "，已續做中斷的同步",
  syncFailed: "OD Sync 同步失敗：{error}",
  signedInNotice: "OD Sync：登入完成。",
  signInFailed: "OD Sync 登入失敗：{error}",

  statusIdle: "OD Sync",
  statusSyncing: "OD Sync：同步中…",
  statusSynced: "OD Sync：已同步 {time}",
  statusConflicts: "OD Sync：⚠ {count} 個衝突",
  statusError: "OD Sync：錯誤",
  statusNotSignedIn: "OD Sync：尚未登入",
  statusTitle: "OD Sync 狀態 — 點開看詳情",
  statusDetailTitle: "OD Sync 狀態",
  lastSync: "上次同步：{time}",
  neverSynced: "尚未同步過。",
  lastResult: "上次結果：{result}",
  lastError: "上次錯誤：{error}",
  conflictsFound: "有 {count} 個衝突副本等待處理。",
  noConflicts: "沒有衝突。",
  resolve: "處理",
  close: "關閉",

  firstSyncTitle: "首次同步 — 請確認",
  firstSyncBody: "這台設備從未與 {provider} 同步過，目前還沒有動任何檔案。",
  firstSyncCounts: "雲端：{remote} 個檔案 · 本機：{local} 個檔案。",
  firstSyncPlan:
    "確認後 OD Sync 會合併兩邊：上傳 {upload}、下載 {download}、衝突保留副本 {conflict}、刪除 {del}。兩邊不同的檔案不會被默默覆蓋。",
  firstSyncConfirm: "合併並開始同步",
  firstSyncCancel: "取消",
  firstSyncCancelled: "OD Sync：首次同步已取消，沒有動任何檔案。",

  conflictTitle: "處理衝突",
  conflictBody: "兩邊都改了這個檔案。並排比對後選要保留哪一版，另一版在你選擇後才會移除。",
  conflictMine: "本機版本（目前檔案）",
  conflictCopy: "衝突副本（另一版）",
  keepMine: "保留本機版本",
  keepCopy: "保留衝突副本",
  keepBoth: "兩份都留（之後再決定）",
  conflictResolved: "OD Sync：已處理 {path} 的衝突。",
  binaryNote: "（二進位檔案，{size} bytes，無法預覽）",

  settingsLanguage: "Language / 語言",
  settingsLanguageDesc: "介面語言。自動會跟隨 Obsidian 的語言。",
  languageAuto: "自動",
  pollInterval: "輪詢間隔（分鐘）",
  pollIntervalDesc: "Obsidian 開啟期間多久拉取一次。",
  deviceName: "設備名稱",
  deviceNameDesc: "用在衝突副本檔名。",
  pullOnOpen: "開啟時拉取",
  pushOnClose: "關閉時推送（盡力而為）",
  autoPush: "編輯後自動推送",
  autoPushDesc: "停止打字幾秒後自動推送。",
  autoPushDelay: "自動推送延遲（秒）",
  syncObsidianDir: "同步設定資料夾",
  syncObsidianDirDesc: "預設關閉，避免設備間外掛/設定打架。",
  syncTarget: "同步目標 {n}",
  syncTargets: "同步目標",
  enabled: "啟用",
  provider: "供應商",
  signedIn: "已登入。再按一次 Sign in 可重新授權。",
  notSignedInSharedMissing:
    "尚未登入。此版本未內嵌共用登入，請展開下方 Advanced 自備 OAuth client。",
  notSignedIn: "尚未登入。",
  signInGoogle: "Sign in with Google",
  signInMicrosoft: "Sign in with Microsoft",
  signInGoogleSharedDesc:
    "一鍵登入：顯示短碼，在瀏覽器輸入並同意即可，不用建 Google Cloud 專案。登入 token 只存在本機 vault 的 data.json，不傳給開發者。",
  signInDesc: "顯示短碼，在瀏覽器輸入；外掛會自動儲存登入。",
  signInButton: "Sign in",
  enterCodeAt: "在 {url} 輸入這個代碼：",
  copyCodeOpen: "複製代碼",
  codeCopied: "代碼已複製。",
  signInCodeTitle: "登入代碼",
  signInCodeHint: "已複製。開啟授權頁貼上代碼並同意，此視窗會自動關閉。",
  openApprovalPage: "開啟授權頁",
  waitingApproval: "等待授權中…",
  signedInAs: "已登入：{email}。",
  signOut: "登出",
  signedOut: "OD Sync：已登出。",
  signedInCanSync: "登入完成，可以執行 Sync now。",
  signInFailedStatus: "登入失敗：{error}",
  noClientGoogle: "沒有可用的 OAuth client。請展開下方 Advanced 貼上自己的 Client ID 與 secret 再登入。",
  noClientMicrosoft: "請先在下方 Advanced 貼上 Application (client) ID。",
  advancedGoogle: "進階：使用我自己的 Google OAuth client（BYOK）",
  advancedMicrosoft: "進階：Microsoft 應用程式註冊（BYOK）",
  useOwnClient: "使用我自己的 OAuth client",
  useOwnClientDesc:
    "關閉（預設）：用開發者的共用 OD Sync app 登入，不用設定。開啟：用下方你自己的 Google Cloud OAuth client。切換後需再按一次 Sign in。",
  useOwnClientDescNoShared:
    "此版本未內嵌共用 client，必須用下方你自己的 OAuth client。切換後需再按一次 Sign in。",
  open: "開啟",
};

const dicts: Record<Language, Record<MessageKey, string>> = {
  en,
  "zh-TW": zhTW,
};

/** Resolve the effective language from the setting + Obsidian locale. */
export function resolveLanguage(
  setting: LanguageSetting | undefined,
  obsidianLocale: string | undefined,
): Language {
  if (setting === "en" || setting === "zh-TW") return setting;
  const loc = (obsidianLocale ?? "").toLowerCase();
  if (loc.startsWith("zh-tw") || loc.startsWith("zh-hk") || loc === "zh") return "zh-TW";
  return "en";
}

export function translate(
  lang: Language,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  const template = dicts[lang][key] ?? en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in params ? String(params[name]) : `{${name}}`,
  );
}

export type Translator = (key: MessageKey, params?: Record<string, string | number>) => string;

export function makeTranslator(lang: Language): Translator {
  return (key, params) => translate(lang, key, params);
}
