# OD Sync

[English](README.md) | 繁體中文

把 Obsidian vault 同步到你自己的 **Google Drive** 或 **OneDrive**，多設備共用同一個庫。
免費、無第三方伺服器、資料只存在你自己的雲端帳號。
由 **C&R Studio** 開發，官網：<https://odsync.cnrstudio.cc>

> English summary: Sync your Obsidian vault to your own Google Drive or OneDrive
> across devices. Full-scan SHA-256 three-way diff (external edits are detected,
> non-empty vaults can be adopted), transactional journal with crash resume,
> three-way Markdown merge, conflict copies that don't proliferate, tombstone
> deletes. One-click Google sign-in (shared developer OAuth app) or bring your
> own credentials; no third-party server ever sees your notes.
> Not real-time collaboration — see Limitations.

## 功能

- 開啟 Obsidian 時拉取一次；關閉時推送（best effort）；指令
  Pull now / Push now / Sync now 即時執行，左側欄按鈕
- 準即時輪詢：設定頁拉桿 1~30 分鐘拉取一次
- 編輯後自動推送（debounce，停打秒數可自訂 10~300 秒，預設 10 秒）
- 全量掃描 + SHA-256 三方比對（基準清單／本機／遠端）：
  外部改檔（其他程式直接寫入）抓得到，非空 vault 可直接接管
- 交易式同步：journal 待辦清單逐項執行打勾、上傳/下載後驗證 hash、
  manifest 最後才提交；crash 或斷網後下次開啟自動續做，不重複不遺失
- 三方合併（Markdown）：改不同段落自動合併；兩邊都只在尾端追加時
  自動拼（abc+def，照推送時間序）；改同一行才出衝突副本。
  圖片等二進位不合併、直接衝突副本
- 衝突副本防增肥：副本名固定 `檔名 (衝突副本 設備名).md`，
  同一檔案同一設備只留一份、再次衝突更新那份；
  衝突副本本身不再產生副本；解決後刪除以墓碑同步不復活；
  上限為設備數，不會無限增肥
- 推送鎖：同步前在雲端放短效鎖檔（10 分鐘過期自動失效），
  另一台看到鎖就跳過；上傳後重新下載驗證 hash，防同時推送後蓋前
- 大小寫衝突（`Note.md` vs `note.md`）偵測到就停止同步並提示，
  不默默吃檔
- 刪除用墓碑記錄傳播，不會被舊副本復活
- `.obsidian` 資料夾預設不同步（設定可開）
- 首次同步確認：新設備第一次同步前先顯示雲端/本機檔案數與合併計畫，
  確認後才動檔案；取消不改變任何東西
- 狀態列常駐顯示已同步時間／同步中／衝突數，點開看詳情
- 衝突並排比對：狀態列點開衝突，兩版並排顯示，選保留哪一版
- 介面語言英文／繁體中文（設定可切換，自動跟隨 Obsidian）
- Google Drive 與 OneDrive 雙供應商，可單一目標或雙目標同時同步（雙備份）
- 文件與圖片（二進位）皆以 SHA-256 比對，大檔案分段上傳

## 安裝

### 社群外掛目錄

設定 → 社群外掛 → 瀏覽 → 搜尋「OD Sync」→ 安裝並啟用。
（目錄審查通過後可用；在此之前請用 BRAT 或手動安裝。）

### BRAT（推薦，測試版）

1. 在 Obsidian 社群外掛安裝並啟用 BRAT。
2. BRAT 設定 → Add Beta plugin → 填入 `nxrk1324/obsidian-gdrive-sync`。
3. 在社群外掛清單啟用「OD Sync」。

### 手動安裝

1. 從 GitHub Releases 下載 `main.js`、`manifest.json`（與 `styles.css` 若有）。
2. 放到 `<vault>/.obsidian/plugins/cnr-od-sync/`。
3. 重新載入 Obsidian，在社群外掛啟用「OD Sync」。

> 從舊版升級：外掛 id 已改為 `cnr-od-sync`，
> 資料夾需改名為 `.obsidian/plugins/cnr-od-sync/`，原 `data.json`
> （含你填的憑證）一併搬過去，不要刪除，設定會保留。

## 設定（一鍵登入，不用建專案）

### Google Drive（一鍵登入，預設）

1. 安裝並啟用外掛（見上方安裝）。
2. 開啟外掛設定，確認 Google Drive 目標已啟用。
3. 按 **Sign in with Google**：外掛顯示一組短碼並開啟
   google.com/device，貼上代碼、用你自己的 Google 帳號登入並按同意。
4. 完成。按 **Sync now**（或等開啟時自動拉取）開始同步；
   Drive 資料夾首次同步自動建立。

不用建立 Google Cloud 專案、不用貼任何憑證。授權用的是開發者
C&R Studio 註冊的共用 OAuth app（「OD Sync」），你同意的是讓這個
app 以 `drive.file` 範圍存取外掛自己建立的檔案（見下方揭露）；
登入 token 只存在你本機 vault 的 `data.json`，不經過開發者伺服器
（沒有開發者伺服器）。

### OneDrive

OneDrive 目前仍需自備 Azure 應用程式（設定頁 Advanced 區有逐步精靈）：

1. 設定頁連結到 Azure App registrations 建應用程式
   （個人＋組織帳戶）。
2. API 權限加入 Microsoft Graph `Files.ReadWrite.AppFolder` 與
   `offline_access`；Authentication 開啟 **Allow public client flows**。
   檔案存在 app folder，碰不到其他 OneDrive 檔案。
3. 把 Application (client) ID 貼回外掛設定（不用 secret）。
4. 按 **Sign in with Microsoft**，在開啟的頁面輸入顯示的代碼，完成。
   Tenant 填 `common`（個人＋工作）或 `consumers`（純個人）。

### 進階：自備 Google OAuth 憑證（BYOK）

不想用共用授權 app 的使用者，可以改用自己的 Google Cloud 專案：
設定頁展開 **Advanced: use my own Google OAuth client (BYOK)**，
打開「Use my own OAuth client」，照精靈 5 步做：

1. 建 Google Cloud 專案。
2. 啟用 **Google Drive API**。
3. OAuth 同意畫面：External、加入 `drive.file` scope，並
   **Publish app（In production）**，否則登入 7 天過期。
   不要上傳標誌，會觸發品牌審查。
4. 建立 OAuth 用戶端，類型選 **「TVs and Limited Input devices」**，
   把 Client ID 與 Secret 貼回外掛設定。
5. 按 **Sign in with Google**，輸入顯示的代碼並同意，完成。

從舊版（自備憑證）升級的使用者：原有登入會自動保留、繼續用你自己的
憑證，不會被切換到共用 app；想改用一鍵登入，關閉 Advanced 裡的
「Use my own OAuth client」後再按一次 Sign in 即可。

> 進階備援：設定頁仍保留 Refresh token 手動欄位，
> 一般使用者不需要填，Sign in 會自動填入。

### 多個 vault

Obsidian 外掛跑在單一 vault 內，天生只能管自己那個庫。
多庫做法：每個 vault 各裝一份外掛，各自設定同步目標，
雲端用不同資料夾分開。帳號可共用同一個，也可不同庫不同帳號。

## 同步行為與衝突規則

- 推送前先檢查雲端清單：雲端版本跟你的基準版一致才准覆蓋。
  若別人（或另一台設備）先推送了，你的推送會被擋下改走衝突流程，
  不會後蓋前。
- 兩邊都改了同一檔案：先試三方合併（不同段落、尾端追加自動合），
  合不了才保留衝突副本，兩份都在，人工決定。
- 同步中途 crash：待辦清單已存本機，重新開啟自動續做，
  已完成的項目不重複，manifest 最後才更新。
- 刪除會傳播到其他設備，不會被舊副本復活。

## 限制

- **不是即時協作**：檔案同步搬的是整份檔案，兩個人同時改同一行
  仍需人工拼。輪詢 1 分鐘＋編輯後自動推送，接力編輯延遲約秒到一分鐘。
- Obsidian 關閉時不同步；iOS 背景不執行同步，開啟 app 時拉取。
- Google Drive 預設一鍵登入（共用授權 app）；OneDrive 仍需自備
  Azure 應用程式（見設定）。

## 隱私

- 筆記與圖片只在你的設備與你自己的 Google Drive / OneDrive 之間傳輸，
  無第三方伺服器、不收集任何資料、無分析追蹤。
- Google Drive 使用 `drive.file` 範圍：外掛只能存取自己建立的檔案，
  看不到你 Drive 裡其他檔案。
- OneDrive 使用 app folder：檔案存在專屬資料夾，碰不到其他檔案。
- Google 一鍵登入用開發者 C&R Studio 的共用授權 app 取得你的同意；
  refresh token 只存在本機 vault 的 `data.json`，不傳給開發者，
  開發者沒有伺服器、看不到你的 token 與筆記。
- 詳細說明見[隱私權政策](https://odsync.cnrstudio.cc/privacy.html)。

## Disclosures（揭露）

- **網路連線**：外掛只連線到 Google（`oauth2.googleapis.com`、
  `www.googleapis.com`，Drive API）與 Microsoft（`login.microsoftonline.com`、
  `graph.microsoft.com`，OneDrive/Graph API），依你啟用的同步目標而定。
  不連線到開發者或任何第三方伺服器。
- **共用授權 app（一鍵登入）**：Google Drive 預設使用開發者 C&R Studio
  註冊的共用 OAuth app（「OD Sync」）進行授權，你不需要建立自己的
  Google Cloud 專案。授權範圍只有 `drive.file`；你的 refresh token
  只儲存在本機 vault 的外掛設定檔 `data.json`，不會傳送給開發者，
  外掛不連線到任何開發者伺服器。你可隨時在 Google 帳號的第三方
  存取權頁面撤銷授權。
- **自備憑證（BYOK，進階選項）**：也可以改用你自己建立的
  Google Cloud / Azure 應用程式並提供 OAuth Client ID（Google 另需
  Client Secret），登入同樣在外掛內以裝置代碼流程完成，憑證只存本機
  `data.json`。OneDrive 目前僅支援此方式。
- **資料流向**：筆記與附件只在你的設備與你自己的 Google Drive / OneDrive
  之間傳輸；開發者不接收、不儲存、不分析任何使用者資料，無追蹤、無廣告。
- **剪貼簿存取**：僅寫入，且只在你登入時按下「複製代碼並開啟頁面」
  按鈕時觸發，複製畫面上顯示的短登入代碼，讓你貼到 Google／Microsoft
  登入頁。外掛從不讀取你的剪貼簿。
- **付費功能**：無。本外掛完全免費，沒有付費版或訂閱。
- **權限範圍**：Google 使用 `drive.file`（只能存取外掛自己建立的檔案）；
  OneDrive 使用 `Files.ReadWrite.AppFolder`（只能存取應用程式專屬資料夾）。

## 開發

```bash
npm install
npm test        # mock 測試（引擎 + 功能 + provider）
npm run build   # tsc 型別檢查 + esbuild 打包 main.js
```

架構：

```
src/engine.ts    同步引擎：掃描、diff、衝突、journal（與 API 解耦，可 mock 測試）
src/provider.ts  StorageProvider 介面：list/upload/download/delete/metadata/manifest
src/drive.ts     Google Drive 實作（drive.file scope）
src/onedrive.ts  OneDrive 實作（Microsoft Graph，Files.ReadWrite.AppFolder）
src/merge.ts     三方合併（段落合併 / 尾端追加 / 同行衝突）
src/debounce.ts  編輯後自動推送的 debounce
src/main.ts      Obsidian 外掛殼：設定、指令、輪詢、自動推送
src/deviceflow.ts 裝置代碼登入（Google/Microsoft），設定精靈在 main.ts
src/http.ts       HTTP 抽象層；正式版使用 Obsidian requestUrl
src/shared-client.ts 共用一鍵登入 OAuth client（內嵌）與 BYOK 選擇邏輯
src/i18n.ts      英文／繁體中文介面文字
src/status.ts    狀態列狀態與格式
src/conflicts.ts 衝突副本配對與解決計畫
tests/           mock 測試
```

遠端檔案以 URL 編碼扁平化檔名存在單一資料夾，實際路徑記錄在
manifest。編碼是單射的：`a/b.md`、`a__b.md`、`a%2Fb.md` 三者不撞名。

## 授權

MIT，見 [LICENSE](LICENSE)。
