# MSG Viewer

離線、本機執行的 Outlook `.msg` 檢視器（macOS Apple Silicon／Windows x64，另有單檔網頁版）。

核心目標：**機密信件內容絕不離開使用者的電腦**——不連網、無遙測、無自動更新、信件內容不寫入暫存檔或日誌，而且這些都可以被驗證（見 [scripts/check-no-network.md](scripts/check-no-network.md)）。

## 功能

- 開啟 `.msg`：拖放、`⌘O`／`Ctrl+O`、在 Finder 或檔案總管雙擊（v1.0）；可同時開啟多封（分頁）
- 顯示寄件者、收件者（To／Cc／Bcc）、日期、主旨、內文、附件
- 有 HTML 內文時預設以「HTML 檢視」顯示（白名單清理＋沙盒 iframe），可切換為純文字
- 遠端圖片、樣式、字型、追蹤像素一律封鎖，並顯示封鎖數量
- 連結一律停用，另列出完整網址供「複製網址」
- `cid:` 內嵌圖片以本機 data URI 顯示
- 附件：列出檔名／大小／類型，「另存…」與「全部另存…」（同名不覆寫）
- 高風險附件（`.exe`、`.js`、`.docm`…、雙重副檔名、RTL 偽裝檔名）紅色警告，另存前再次確認
- 附件中的內嵌信件（`.msg`）可在新分頁檢視
- 支援 Unicode 與舊版 ANSI 信件（依信件 code page 自動判斷，也可手動選 Big5／GBK／Shift_JIS…）
- 支援只有 RTF 內文的信件（反封裝 RTF 內的 HTML）

## 兩種版本

| | v0.1 單檔 HTML | v1.0 Electron App |
|---|---|---|
| 取得 | [Releases](https://github.com/CyclopesTsai/MSGViewer/releases) 的 `MSG-Viewer-<版本>-web.html`，或線上版 <https://cyclopestsai.github.io/MSGViewer/> | [Releases](https://github.com/CyclopesTsai/MSGViewer/releases) 的：<br>• macOS：`MSG-Viewer-<版本>-arm64.dmg`（僅支援 Apple Silicon，macOS 13 以上）<br>• Windows：`MSG-Viewer-<版本>-setup-x64.exe`（安裝版）或 `MSG-Viewer-<版本>-portable-x64.exe`（免安裝，直接執行）；Windows 10／11 x64 |
| 使用 | 以瀏覽器開啟該 HTML 檔，拖入 `.msg` | 安裝後雙擊 `.msg` 或拖入視窗（免安裝版不會設定檔案關聯，請拖入或用「開啟…」） |
| 網路防護 | 頁面 CSP（`connect-src 'none'`、`img-src data:`…） | CSP ＋ 網路層封鎖 ＋ 記憶體內 session |

兩版共用 `src/core/`（解析、清理）與 `src/ui/`（介面），只有外殼不同。

> **線上版與下載版**：兩者是同一個檔案，信件都只在你的瀏覽器裡解析（CSP 禁止一切對外連線）。差別在於線上版每次開啟都會從 GitHub Pages 載入程式，等於信任網站上的程式沒有被竄改；下載版則固定不變，可以比對 Release 附的 `SHA256SUMS.txt`。處理機密信件建議用下載版或 App。

## 建置

需要 Node.js 22.12 以上（見 `.nvmrc`）。

```bash
npm ci
npm run build:web       # → dist/web/msg-viewer.html
npm start               # 開發模式執行 Electron App
npm run dist            # macOS → release/<版本>/MSG-Viewer-<版本>-arm64.dmg
npm run dist:win        # Windows → release/<版本>/MSG-Viewer-<版本>-setup-x64.exe、-portable-x64.exe
```

Windows 版請在 Windows 上建置（CI 用 `windows-latest`）。

其他指令：

```bash
npm run check           # 型別檢查 + 單元測試
npm run e2e             # Electron 端對端測試（含無網路、無殘留驗證；macOS 與 Windows 皆可跑）
npm run e2e:packaged    # 對 release/<版本>/ 中打包好的 App 跑同一套測試
npm run dump -- 信件.msg [--html] [--encoding big5]   # CLI：以 JSON 輸出解析結果
npm run fixtures        # 重新產生 test/fixtures/*.msg（自製、無機密）
npm run audit:prod      # 檢查執行期依賴
```

建置過程（`npm ci`、`electron-builder` 下載 Electron）需要網路；**App 執行時完全不連網**。

## CI／自動發版

- **CI**（`.github/workflows/ci.yml`）：每次推送到 `main` 與每個 PR，在 macOS 與 Windows 上各跑一次型別檢查、單元測試、執行期依賴稽核與 Electron 端對端測試。
- **發版**（`.github/workflows/release.yml`）：推送 `v*` tag（必須與 `package.json` 的版本相同）時，兩個平台同時建置：
  - macOS（Apple Silicon runner）：建置 arm64 `.dmg`，檢查簽章與架構
  - Windows（`windows-latest`）：建置 x64 安裝版與免安裝版 `.exe`，檢查架構
  - 兩邊都對打包後的 App 再跑一次端對端測試；全部通過後才：
  - 建立 GitHub Release，附上 `.dmg`、兩個 `.exe`、單檔網頁版 `.html` 與 `SHA256SUMS.txt`
  - 接著 `pages.yml` 把該 Release 的網頁版（以 SHA256SUMS 驗證後）部署到 GitHub Pages；也可在 Actions 頁面手動重新部署指定版本

  ```bash
  npm version patch      # 或 minor / major：更新版本、commit 並建立 tag
  git push --follow-tags
  ```

  在 Actions 頁面手動「Run workflow」只會建置並保留 artifact，不會發版。

- **正式簽章與公證**（選用）：在 repository secrets 設定 `CSC_LINK`（Developer ID Application 憑證 .p12 的 base64）、`CSC_KEY_PASSWORD`，以及公證用的 `APPLE_API_KEY_P8`（.p8 內容）、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`。沒有設定時使用 ad-hoc 簽章。

### 關於 Gatekeeper（macOS）

App 只做 ad-hoc 簽章，沒有經過 Apple 公證。第一次開啟時：

1. 在 Finder 對「MSG Viewer」按右鍵 →「打開」→ 再按一次「打開」；或
2. 到「系統設定 → 隱私權與安全性」，在下方按「強制打開」。

若系統顯示「已損毀」，代表下載時加了隔離屬性，可自行確認來源後執行：

```bash
xattr -dr com.apple.quarantine "/Applications/MSG Viewer.app"
```

最安全的做法是自己從原始碼建置（上面的 `npm ci && npm run dist`），建置流程可重現、可審查。有 Apple Developer 帳號的話，把 `package.json` 的 `build.mac.identity` 改成你的簽章身分即可正式簽章與公證。

### 關於 SmartScreen（Windows）

Windows 版沒有程式碼簽章。第一次執行時若出現「Windows 已保護您的電腦」，按「其他資訊」→「仍要執行」。可先比對 Release 附的 `SHA256SUMS.txt`：

```powershell
Get-FileHash .\MSG-Viewer-<版本>-setup-x64.exe -Algorithm SHA256
```

安裝版裝在使用者自己的資料夾（不需要系統管理員權限），可選擇安裝位置，會建立桌面與開始功能表捷徑，並把 `.msg` 關聯到 MSG Viewer；從「設定 → 應用程式」解除安裝。免安裝版不需安裝、不設定檔案關聯（執行時會先解壓到暫存資料夾再啟動，所以開啟稍慢）。

## 安全設計

詳細需求見 SPEC §2、§7。實作重點：

**解析**：`@kenjiuno/msgreader` 為純 JS，於本機解析 `ArrayBuffer`。它原本透過 `iconv-lite` 解碼舊式字串，我們在建置時把 `iconv-lite` 換成以平台內建 `TextDecoder` 實作的替身（`src/core/iconvShim.ts`），瀏覽器端因此不需要 Buffer polyfill。

**HTML 清理**（`src/core/sanitizeHtml.ts`）：以惰性的 `DOMParser` 解析後，**只複製白名單內的元素與屬性**到新文件：

- 移除 `<script>`、所有 `on*` 屬性、`<link>`、`<meta>`、`<base>`、`<iframe>`／`<object>`／`<embed>`、表單、影音、SVG…
- 遠端 `src`／`srcset`／`background`、CSS `url()`、`@import`、`@font-face`、`image-set()`、`expression()` 全部移除（先解開 CSS 跳脫字元再檢查，防止 `u\72l(` 之類的繞過）
- 只允許 `data:image/(png|jpeg|gif|bmp|webp)` 圖片
- 連結移除 `href`，網址另外回傳給介面

**顯示**：清理後的 HTML 放在 `<iframe sandbox>`（沒有任何 `allow-*`）的 `srcdoc` 中，並附上自己的 CSP。

**Electron**（`src/electron/main.ts`）：

- `nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`
- 頁面從自訂的 `app://viewer/` 協定載入，回應標頭與 meta 都帶 CSP
- `webRequest.onBeforeRequest` 取消所有非 `app:`／`data:` 的請求（http、https、ws、wss、ftp、file…）
- `setWindowOpenHandler` 一律拒絕；`will-navigate`／`will-frame-navigate` 禁止離開本機頁面（信件 iframe 只允許 `about:srcdoc`）
- 關閉最後一個視窗即完全結束 App（macOS 也不在背景常駐；Windows 沒有系統匣圖示），信件資料隨程序一併釋放
- 使用記憶體內 session；拒絕所有權限要求（剪貼簿寫入除外，供「複製網址」使用）；停用拼字檢查與下載
- 不含 `electron-updater`、crashReporter、Sentry、Analytics
- Electron fuses：停用 `RunAsNode`、`NODE_OPTIONS`、`--inspect`，啟用 asar 完整性驗證、只從 asar 載入
- 另存的附件標記為「來自網際網路」：macOS 由 `LSFileQuarantineEnabled` 加上隔離屬性，開啟時 Gatekeeper 會再檢查一次；Windows 寫入 `Zone.Identifier`（Mark of the Web，`ZoneId=3`），開啟時 SmartScreen 會檢查、Office 文件以「受保護的檢視」開啟
- 另存檔名去除路徑與 Windows 不允許的字元，`CON`、`NUL`、`COM1` 等保留名稱前面加上 `_`

**IPC**（`src/electron/preload.ts`）：只暴露 `openFile`、`saveAttachment`、`saveAllAttachments` 三個 invoke 通道，加上兩個由主程序推送的事件（Finder／檔案總管開檔、選單指令）。主程序會驗證呼叫來源與參數，另存的檔名一律經過 `safeFileName()` 去除路徑。

## 與規格的差異與決策

| 項目 | 決策 | 原因 |
|---|---|---|
| CSP `style-src` | 加上 `'unsafe-inline'` | `srcdoc` iframe 會繼承上層頁面的 CSP；不允許行內樣式的話，幾乎所有 HTML 信件都會失去排版。由於 `img-src`／`font-src`／`connect-src` 都已封鎖，行內樣式無法用來對外連線。`script-src` 仍嚴格限制為 `'self'`（單檔版為 hash）。 |
| `ParsedMail.bodyHtml` | 改為 `bodyHtmlRaw`（未清理），顯示時才清理 | 清理需要 DOM（瀏覽器端），而解析也要能在 CLI／Node 中執行；cid 圖片也要在顯示時才轉成 data URI。介面一律經過 `sanitizeHtml()` 才顯示。 |
| IPC | 三個 invoke 通道之外，多兩個主程序 → 頁面的事件 | Finder 開檔（M4 檔案關聯）與選單的「關閉分頁」需要由主程序通知頁面。 |
| 開放問題：連結 | v1 完全停用，另外提供「複製網址」 | 兼顧安全與實用；也方便使用者看出「顯示文字」與實際網址不符的釣魚連結。 |
| 開放問題：多檔 | 單一視窗、多分頁（另可 ⌘N／Ctrl+N 開新視窗） | 實作簡單，且關閉分頁即可釋放記憶體。 |
| 開放問題：搜尋、`.eml`／`.oft` | 不在 v1 範圍 | — |
| 內嵌 `.msg` 附件 | 可在 App 內以新分頁檢視 | 由同一個解析器處理，不執行任何附件內容。 |
| 附件 MIME | 顯示信件內記載的類型 | 不嗅探附件內容。 |
| 內文預設檢視（SPEC §5.2 原為純文字） | 有 HTML 內文時預設 HTML 檢視 | 清理與沙盒、CSP、網路封鎖都不變，遠端資源一律不載入；預設顯示 HTML 較接近信件原貌。 |
| 架構（SPEC §11 原為 universal） | macOS 只發佈 Apple Silicon（arm64）版本 | 不再支援 Intel Mac。 |
| 平台（SPEC 原為僅 macOS） | 加上 Windows x64：NSIS 安裝版（每位使用者安裝、不需系統管理員）與免安裝版 | 與 macOS 版共用同一份程式與安全設定；CI 在 Windows 上跑同一套端對端測試（含無對外連線、無殘留）。目前未簽章。 |

## 專案結構

```text
src/
├─ core/                 # 解析與資料模型（兩版共用，無 DOM 依賴，sanitizeHtml 除外）
│  ├─ parseMsg.ts        # .msg → ParsedMail；附件內容延後取出
│  ├─ sanitizeHtml.ts    # HTML／CSS 白名單清理
│  ├─ riskyExt.ts        # 高風險副檔名判斷
│  ├─ rtf.ts             # RTF 反封裝 HTML／擷取純文字
│  ├─ encoding.ts        # code page → TextDecoder
│  ├─ iconvShim.ts       # 取代 iconv-lite
│  ├─ fileName.ts        # 安全檔名、大小格式
│  └─ types.ts
├─ ui/                   # 介面（兩版共用）
├─ web/                  # v0.1 單檔 HTML 外殼
├─ electron/             # v1.0 主程序、preload、renderer
└─ cli/                  # M1 驗證用 CLI
test/
├─ fixtures/             # 自製測試 .msg（由 test/helpers/fixtures.ts 產生）
├─ helpers/msgBuilder.ts # 依 MS-OXMSG 產生 .msg 的測試工具
└─ *.test.ts
build/                   # App icon（icon.svg 為原始檔）
scripts/
├─ build.mjs             # esbuild 建置
├─ e2e-electron.mjs      # Electron 端對端測試
└─ check-no-network.md   # 手動驗證步驟
```

## 測試信件

`test/fixtures/` 內的 `.msg` 全部由 `test/helpers/fixtures.ts` 產生，內容虛構。`.gitignore` 排除其他所有 `*.msg`：**請勿將任何真實信件提交到此 repo。**
