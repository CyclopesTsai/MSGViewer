# 無網路／無殘留驗證步驟

對應 SPEC §2（S1–S4）與 §10 安全測試。分成「自動」與「手動」兩部分；發佈前兩者都應執行。

## A. 自動檢查

```bash
npm ci
npm run check        # 型別檢查 + 單元測試（含 HTML 清理、遠端資源封鎖）
npm run e2e          # 啟動未打包的 Electron，逐項驗證（見下）
npm run dist         # macOS：打包 arm64 的 .app / .dmg
npm run dist:win     # Windows：打包 x64 的安裝版與免安裝版 .exe
npm run e2e:packaged # 對打包後、符合本機平台的 App 再跑一次
npm run audit:prod   # 執行期依賴無已知弱點
```

`npm run e2e` 在 macOS 與 Windows 上都能執行（CI 兩個平台都會跑），會：

1. 載入 `test/fixtures/` 內所有自製測試信（含 `remote-content.msg`：遠端圖片、CSS `url()`、`@import`、`<script>`、`<iframe>`、`<meta refresh>`、`<base>`、`srcset`、`background` 屬性、跳脫字元繞過等）。
2. 確認 HTML 檢視的 iframe 為 `sandbox=""`，清理後內容不含任何遠端主機。
3. 從頁面主動嘗試 `fetch()`、載入遠端圖片 → 必須被 CSP 擋下。
4. 以 DevTools Protocol 直接導覽主框架到 `https://…` → 必須被網路層（`webRequest`）以 `ERR_BLOCKED_BY_CLIENT` 取消（證明即使 CSP 失效也還有第二層）。
5. 列出 App 所有程序（macOS：`lsof`；Windows：`netstat -ano`，程序樹由 `Win32_Process` 取得）的 socket → 不得有任何非 localhost 連線（唯一的 localhost socket 是測試用的 DevTools 埠）。
6. 關閉最後一個視窗 → App 必須完全結束。
7. App 結束後，掃描 userData（macOS：`~/Library/Application Support/msg-viewer`、`~/Library/Caches/local.msgviewer.app`；Windows：`%APPDATA%`、`%LOCALAPPDATA%` 下的 `msg-viewer`／`MSG Viewer`）與暫存目錄，以 UTF-8／UTF-16 搜尋測試信中的字串 → 不得找到。

## B. 手動檢查

### 1. 斷網測試（S1）

1. 關閉 Wi-Fi、拔掉網路線。
2. 開啟 App，拖入任一 `.msg`，切換 HTML 檢視、另存附件、全部另存、開啟內嵌信件。
3. 所有功能應完全正常，且不出現任何「無法連線」的提示。

### 2. 連線監控（S1、S4）

擇一：

- **Little Snitch / LuLu**：將 MSG Viewer 設為「詢問」，完整操作一輪（含 `test/fixtures/remote-content.msg` 的 HTML 檢視）→ 不應跳出任何連線請求。
- **終端機**：App 開著時執行

  ```bash
  lsof -nP -i | grep -i "msg viewer"
  ```

  應沒有任何輸出。
- **nettop**：`nettop -p "MSG Viewer"` 觀察整個使用過程，流量應為 0。
- **Windows**：App 開著時在 PowerShell 執行

  ```powershell
  $ids = (Get-Process "MSG Viewer").Id
  Get-NetTCPConnection | Where-Object { $ids -contains $_.OwningProcess }
  Get-NetUDPEndpoint  | Where-Object { $ids -contains $_.OwningProcess }
  ```

  應沒有任何輸出；也可用「資源監視器 → 網路」觀察。

### 3. 暫存與日誌（S3）

操作完畢、結束 App 後：

```bash
# 以某封信的獨特字串（例如主旨的一部分）搜尋
grep -rl "某個主旨字串" ~/Library/Application\ Support/msg-viewer ~/Library/Caches "$TMPDIR" /tmp 2>/dev/null
log show --last 10m --predicate 'process == "MSG Viewer"' | grep "某個主旨字串"
```

兩者都不應有結果。

Windows（PowerShell）：

```powershell
Get-ChildItem -Recurse -File "$env:APPDATA\msg-viewer", "$env:LOCALAPPDATA\MSG Viewer", $env:TEMP -ErrorAction SilentlyContinue |
  Select-String -SimpleMatch "某個主旨字串" -List | Select-Object Path
```

不應有結果。

> 說明：Chromium 仍會在 `~/Library/Application Support/msg-viewer` 建立一些空的設定檔（Preferences、Local State 等）。
> 顯示信件的視窗使用**記憶體內 session**（無 `persist:` 前綴），快取與儲存不會寫入磁碟。

### 4. 連結（S5）

開啟含連結的信件（`test/fixtures/basic.msg`），預設即為 HTML 檢視：

- 點擊連結不應有任何反應（游標顯示「禁止」）。
- 「信件中的連結」清單應列出完整網址，按「複製網址」可複製；App 不會自行開啟瀏覽器。

### 5. 附件（S6）

開啟 `test/fixtures/basic.msg`：

- `invoice.pdf.exe` 應以紅色標示並說明「雙重副檔名」。
- 按「另存…」應先出現確認對話框（含檔名與大小），預設焦點在「取消」。
- 另存後檔案不會被自動開啟。
- 打包版的 Info.plist 設定了 `LSFileQuarantineEnabled`，另存的檔案應帶有 macOS 隔離屬性：以 `xattr -l <檔案>` 確認可見 `com.apple.quarantine`，日後開啟時 Gatekeeper 會再檢查一次。
- Windows：另存的檔案應帶有「來自網際網路」標記：PowerShell 執行 `Get-Content <檔案> -Stream Zone.Identifier` 應看到 `ZoneId=3`；檔案內容的「內容」頁籤下方也會出現「解除封鎖」。

### 6. 大檔與大量信件（SPEC §10 手動測試）

- 大附件：附件 > 50 MB 的信件，開啟應正常，另存後檔案大小一致。
- 大量信件：一次拖入數百封 `.msg`，再逐一關閉分頁；以「活動監視器」（Windows：工作管理員）觀察記憶體，關閉後應回落。
