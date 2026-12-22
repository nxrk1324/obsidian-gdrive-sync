# C&R OD Sync

把 Obsidian vault 同步到你自己的 **Google Drive** 或 **OneDrive**，多設備共用同一個庫。
免費、無第三方伺服器、資料只存在你自己的雲端帳號。

> English summary: Sync your Obsidian vault to your own Google Drive or OneDrive
> across devices. Full-scan SHA-256 three-way diff (external edits are detected,
> non-empty vaults can be adopted), transactional journal with crash resume,
> three-way Markdown merge, conflict copies that don't proliferate, tombstone
> deletes. Bring your own OAuth credentials; no third-party server ever sees
> your notes. Not real-time collaboration — see Limitations.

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
- Google Drive 與 OneDrive 雙供應商，可單一目標或雙目標同時同步（雙備份）
- 文件與圖片（二進位）皆以 SHA-256 比對，大檔案分段上傳

## 安裝

### 社群外掛目錄

設定 → 社群外掛 → 瀏覽 → 搜尋「C&R OD Sync」→ 安裝並啟用。
（目錄審查通過後可用；在此之前請用 BRAT 或手動安裝。）

### BRAT（推薦，測試版）

1. 在 Obsidian 社群外掛安裝並啟用 BRAT。
2. BRAT 設定 → Add Beta plugin → 填入 `nxrk1324/obsidian-gdrive-sync`。
3. 在社群外掛清單啟用「C&R OD Sync」。

### 手動安裝

1. 從 GitHub Releases 下載 `main.js`、`manifest.json`（與 `styles.css` 若有）。
2. 放到 `<vault>/.obsidian/plugins/cnr-od-sync/`。
3. 重新載入 Obsidian，在社群外掛啟用「C&R OD Sync」。

> 從舊版升級：外掛 id 已改為 `cnr-od-sync`，
> 資料夾需改名為 `.obsidian/plugins/cnr-od-sync/`，原 `data.json`
> （含你填的憑證）一併搬過去，不要刪除，設定會保留。

## 設定（幾步完成，不跑腳本）

使用你自己的 OAuth 憑證（BYOK），登入在外掛設定頁內完成，
不用下載或執行任何腳本、不用碰 refresh token。
設定頁有逐步精靈，每步附直達連結，照著按即可。

### Google Drive（5 步，一次設定）

1. 設定頁 Step 1 連結建 Google Cloud 專案。
2. Step 2 連結啟用 **Google Drive API**。
3. Step 3 連結設 OAuth 同意畫面：External、加入 `drive.file` scope
   （只能碰外掛自己建的檔案），並 **Publish app（In production）**，
   否則登入 7 天過期。不要上傳標誌，會觸發品牌審查。
4. Step 4 連結建立 OAuth 用戶端，類型選
   **「TVs and Limited Input devices」**，把 Client ID 與 Secret
   貼回外掛設定。
5. 按 **Sign in with Google**：外掛顯示一組短碼並開啟
   google.com/device，貼上代碼、本人登入按同意，完成。
   登入憑證自動存本機 `data.json`，之後不用再登入。

Drive 資料夾首次同步自動建立，ID 會回填設定。

### OneDrive（4 步）

1. 設定頁連結到 Azure App registrations 建應用程式
   （個人＋組織帳戶）。
2. API 權限加入 Microsoft Graph `Files.ReadWrite.AppFolder` 與
   `offline_access`；Authentication 開啟 **Allow public client flows**。
   檔案存在 app folder，碰不到其他 OneDrive 檔案。
3. 把 Application (client) ID 貼回外掛設定（不用 secret）。
4. 按 **Sign in with Microsoft**，在開啟的頁面輸入顯示的代碼，完成。
   Tenant 填 `common`（個人＋工作）或 `consumers`（純個人）。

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
- 目前需自備 OAuth 憑證（見設定）；共用授權 app 規劃中。

## 隱私

- 筆記與圖片只在你的設備與你自己的 Google Drive / OneDrive 之間傳輸，
  無第三方伺服器、不收集任何資料、無分析追蹤。
- Google Drive 使用 `drive.file` 範圍：外掛只能存取自己建立的檔案，
  看不到你 Drive 裡其他檔案。
- OneDrive 使用 app folder：檔案存在專屬資料夾，碰不到其他檔案。
- 憑證與 refresh token 只存在本機 vault 的 `data.json`。
- 詳細說明見[隱私權政策](docs/privacy.html)。

## Disclosures（揭露）

- **網路連線**：外掛只連線到 Google（`oauth2.googleapis.com`、
  `www.googleapis.com`，Drive API）與 Microsoft（`login.microsoftonline.com`、
  `graph.microsoft.com`，OneDrive/Graph API），依你啟用的同步目標而定。
  不連線到開發者或任何第三方伺服器。
- **自備憑證（BYOK）**：需你自己建立 Google Cloud / Azure 應用程式並提供
  OAuth Client ID（Google 另需 Client Secret），登入在外掛內以裝置代碼流程完成。憑證只儲存在本機 vault 的
  外掛設定檔 `data.json`，不會傳送給開發者。
- **資料流向**：筆記與附件只在你的設備與你自己的 Google Drive / OneDrive
  之間傳輸；開發者不接收、不儲存、不分析任何使用者資料，無追蹤、無廣告。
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
tests/           mock 測試
```

遠端檔案以 URL 編碼扁平化檔名存在單一資料夾，實際路徑記錄在
manifest。編碼是單射的：`a/b.md`、`a__b.md`、`a%2Fb.md` 三者不撞名。

## 授權

MIT，見 [LICENSE](LICENSE)。
