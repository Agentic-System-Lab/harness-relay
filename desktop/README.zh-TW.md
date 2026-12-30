[English](README.md) | **繁體中文**

# 桌面 app

Harness Relay 的桌面 app（Electron），適用於 macOS、Windows 與 Linux：在背景啟動和 `npm start` 相同的伺服器，在自己的視窗中顯示聊天，並有系統匣選單。使用者從[網站](https://harnessrelay.app/zh-TW/)或 [Releases](https://github.com/Agentic-System-Lab/harness-relay/releases) 安裝；用法見[使用者說明](../docs/user-guide.zh-TW.md#桌面-app)。

這一頁寫給開發桌面 app 的人。細節在開發者說明的[桌面 app](../docs/developer-guide.zh-TW.md#桌面-app)，設計在架構文件的[桌面 app](../docs/architecture.zh-TW.md#桌面-app)。

## 獨立的套件

`desktop/` 有自己的 `package.json` 與 lockfile，所以在根目錄執行 `npm install` 時不會替只用 `npm start` 的人下載 Electron（約 100 MB）。它使用根目錄的 `tsx` 與 `typescript`，所以要先安裝根目錄：

```bash
npm install                      # 根目錄，一次即可
npm install --prefix desktop     # Electron、electron-builder 與 esbuild，一次即可
```

## 指令

都在 repository 的根目錄執行。

| 指令 | 作用 |
| --- | --- |
| `npm run desktop` | 建置 UI 與 app（`desktop/build/`），不安裝直接執行 |
| `npm run desktop:dist` | 同上，再於 `desktop/release/` 產生這個系統的安裝檔（`.dmg`、`.exe`、`.AppImage`；沒有為發佈簽署）；加上 `-- --output <資料夾>` 可放到別處 |
| `npm run desktop:typecheck` | 檢查 app 的型別（`desktop/tsconfig.json`） |
| `npm --prefix desktop run format` | 用 Prettier 排版 app 的程式碼，設定和 repository 相同（`.prettierrc.json`；`desktop/.prettierignore`：它不動的檔案）；`format:check` 只檢查。根目錄的 `npm run format` 也會排版它 |
| `npx tsx desktop/scripts/smoke.ts` | 用 app 的方式執行打包好的伺服器（以一般的 Node 代替 Electron），檢查 app 需要它做到的事，包括由 e2e 的假 CLI 回答一個問題 |
| `npx tsx desktop/scripts/check-package.ts` | 照發佈時的方式檢查 `desktop/release/` 裡打包好的 app：它的 fuse、資源、各平台圖示（`app.asar` 裡的執行期 PNG、macOS 的 `icon.icns` 與 `Info.plist`、Windows 的 `resources/icon.ico`、嵌入的 PE `RT_GROUP_ICON`（小於 256 為 DIB、256 為 PNG）與實機 Win32 `LoadImageW`/`PrivateExtractIconsW` 繪製驗證、Linux 的 hicolor 圖示組與 `desktopName`）、伺服器的檔案裡沒有 `github_pat_` token、app 的檔案裡也沒有 token 的文字、它自己的環境變數 `RELAY_UPDATES_REPO` 與 `RELAY_UPDATES_TOKEN` 指定的 repository 與（編碼後的）token（請給它建置時的值），以及它自己的 `--smoke-test`（其中 e2e 的假 CLI 會回答一個問題；Linux 上要在 `xvfb-run` 下執行）；在 Windows 上設定 `RELAY_CHECK_WSL=1` 時，還會跑 `--smoke-test-wsl`，讓伺服器在 WSL2 中執行（用檢查自己的發行版，下載 Ubuntu 與 Node.js，結束後移除；也檢查以小寫與短檔名拼寫的 Windows AppData 都會拒絕編輯模式，以及那裡關掉了 interop、`cmd.exe` 啟動不了）。兩者都要寫出報告才算通過 |

有 Harness Relay 從 `desktop/release/` 執行時，`npm run desktop:dist` 會拒絕開始：請先結束它，或用 `-- --output <資料夾>` 建置。要和自己的資料分開試用建置結果，見[開發者說明](../docs/developer-guide.zh-TW.md#桌面-app)中「和自己的資料分開試用」的說明。

## 檔案在哪裡

```
src/main.ts          視窗、系統匣選單、更新、它自己的檢查（--smoke-test）與 app 的生命週期；
                     唯一匯入 electron 的檔案
src/supervisor.ts    啟動、看顧與停止伺服器；登入連結，以及有幾個對話的 agent 正在工作
src/env.ts           登入 shell 的環境（Windows 則是重新啟動時讀取的環境）、伺服器的環境，以及全新安裝 ~/harnessrelay/chats 資料夾建立
src/wsl.ts           在 Windows 上預設讓伺服器在 WSL2 中執行：設定 app 自己的發行版（HarnessRelay）、
                     透過系統管理員提權引導安裝／更新 WSL（`wsl --install --no-distribution`、`wsl --update`）與自動套用，
                     把伺服器複製進去、透過 wsl.exe 在那裡執行，訊息走 stdio，以及 Windows 路徑的轉換
src/wslMigrate.ts    首次從原生 Windows 切到 WSL2 的資料遷移：複製 relay.db、將 Windows 路徑改寫為 /mnt/…、
                     把 Windows 認證管理員的金鑰加密寫入新的 secrets.key，並複製可攜資料夾
src/wslBridge.ts     Windows 端經驗證的反向 loopback 橋接用戶端：透過 WSL2 的 localhost 轉送連進 WSL2，
                     讓 WSL2 預設 NAT 網路模式也能連上監聽在 Windows 127.0.0.1 的本機模型與 HTTP MCP 伺服器
src/selftest.ts      app 需要伺服器透過 HTTP 做到的事（smoke.ts 與 --smoke-test）
src/update.ts        更新到 GitHub 上最新的版本，等沒有對話的 agent 在工作時才切換
src/rollback.ts      每次更新前保留前一版程式與資料庫快照，供更新遇問題時在 macOS、Linux 與 Windows（本機快取或官方簽章安裝檔）退回前一版
src/updateSource.ts  app 從哪裡下載更新（建置時的 RELAY_UPDATES_REPO、RELAY_UPDATES_TOKEN），
                     以及發佈 workflow 檢查建置之前讀得到那個 repository、安裝檔是用它們建置的、app 能下載副本
src/traymenu.ts      系統匣選單開著時的處理
src/lifecycle.ts     不需要 Electron 的決定，以及視窗的防護
src/displayPicker.ts 會議的 getDisplayMedia 拿到什麼：macOS 15 以後是 macOS 自己的選擇畫面，否則是 app 自己的
                     螢幕與視窗選擇畫面；影像旁邊附上系統聲音（loopback）
src/proactiveCapture.ts 實驗室主動助理的宿主機截圖：desktopCapturer 縮圖、64x36 灰階 MSE 差異、powerMonitor
                        閒置／休眠／電池保護、macOS 錄屏權限預檢、Wayland 背景阻擋與敏感視窗排除
src/proactiveToast.ts 實驗室主動助理的右上角懸浮建議卡：無 Node、沙箱化、focusable:false、嚴格 CSP、safeJson 防 XSS、
                      hover 暫停自動消失與透過 page-title-updated 回報互動與停留時間
../src/server/tailscale.ts  分享到 tailnet（tailscale serve）
src/autostart.ts     Linux 上的登入時開啟
src/prefs.ts         desktop.json：防止睡眠（預設開啟）、登入時自動啟動初始化標記、port、視窗大小、tailnet 名稱、語言、伺服器在哪裡執行，以及預設資料夾選擇
src/profile.ts       視窗的瀏覽器資料夾，不讓 agent 讀取
src/log.ts           伺服器的紀錄
src/manifest.ts      app 資料夾的 package.json
src/i18n.ts          選單與對話框的文字，兩種語言，用視窗裡對話介面的那一種
src/icons.ts         應用程式、視窗與系統匣圖示（Windows 多解析度 ICO，小於 256 為 DIB、256 為 PNG；Linux hicolor 圖示組；macOS 樣板／ICNS 檢查；PE 圖示檢查）
scripts/build.ts     把伺服器與 app 打包到 build/（發佈時用 RELAY_VERSION，否則是 -dev 建置；
                     下載更新的地方用 RELAY_UPDATES_REPO 與 RELAY_UPDATES_TOKEN；它會寫出
                     build/update-source.txt，也就是它們的指紋，給發佈 workflow 用）
scripts/dist.ts      npm run desktop:dist（electron-builder）
scripts/smoke.ts     以 app 的方式執行打包好的伺服器；parent-port.mjs 代替 Electron 的 parentPort
scripts/check-package.ts、scripts/packaged.ts   打包好的 app 的檢查
electron-builder.yml 安裝檔；entitlements.mac.plist 與 macos/（各語言的麥克風使用說明）；
                     nsis/installer.nsh（複製每次安裝專屬的版本化 icon.ico、重新整理現有的 Windows 捷徑——桌面、OneDrive 分流後的本機桌面、開始功能表、工作列釘選——與應用程式清單的 DisplayIcon 以繞過 Shell 圖示快取，並透過 SHChangeNotify 與 ie4uinit -show 強制刷新 Explorer）
```

伺服器這一端是 `src/server/parent.ts`（透過 Electron 的 `parentPort` 傳的訊息，在 WSL2 中則透過伺服器的 stdin 與 stdout：開始監聽、登入連結、忙碌狀態、關閉、更新、Windows WSL2 狀態與設定要求、WSL2 loopback 橋接交握、即時 Tailscale 手機網址查詢，以及在 WSL2 中 Windows 的選擇資料夾對話框）、`src/server/updates.ts`（聊天中的更新）、`src/server/desktopWsl.ts`（設定頁與新對話裡的 Windows WSL2 引導設定），以及 `src/server/wslHostBridge.ts`（WSL2 端經驗證的 Windows loopback 橋接）。

桌面版的應用程式預覽使用聊天視窗中的獨立 frame。於 `src/lifecycle.ts`，`guardContents()` 只允許子 frame 重新導向到自己的 origin；跨 origin 的子 frame 重新導向會被阻擋，且無法開啟系統瀏覽器。主視窗仍由原本的導覽規則處理。打包驗證會透過伺服器開啟靜態預覽、確認其專屬 origin，並停止預覽。詳見[預覽架構](../docs/architecture.zh-TW.md#應用程式預覽)。

## 測試與檢查

- **單元測試。**除了 `main.ts`，這裡的程式都不需要 Electron，和其他程式一樣在根目錄的 `test/` 測試（`npm test`）：`desktop-app.test.ts`、`desktop-env.test.ts`、`desktop-rollback.test.ts`、`desktop-supervisor.test.ts`、`desktop-tailscale.test.ts`、`desktop-traymenu.test.ts`、`desktop-update.test.ts`、`desktop-wsl.test.ts`、`desktop-wsl-migrate.test.ts`、`wsl-bridge.test.ts`，以及測試伺服器這一端的 `parent.test.ts`。`electron` 只在 `main.ts` 匯入，其他檔案才能這樣測試。
- **打包好的伺服器**（`scripts/smoke.ts`）與**打包好的 app**（`scripts/check-package.ts`，會執行 app 自己的 `--smoke-test`）。兩者都會讓端對端測試的假 `claude`、`codex` 與 `grok`（[`e2e/fake-cli/`](../e2e/fake-cli/)）組成的團隊回答一個問題，確認伺服器找得到每個 CLI、說得通它的協定並把回答串流進對話；不會啟動真正的 CLI。CI（[`ci.yml`](../.github/workflows/ci.yml)）會檢查 app 的型別、建置它、執行 `smoke.ts`，並為 Linux 與 Windows 打包（更新用的 token 是編造的）、執行 `check-package.ts`；[發佈 workflow](../.github/workflows/release.yml) 在發佈前會在每個系統上執行這兩者。發佈 workflow 也會檢查 app 的更新：最先、在專用的 job 裡，寫入用的 token 有設定、讀取用的 token 不是它，兩者屬於同一個帳號或 GitHub 沒說屬於誰時發出警告；安裝任何東西之前，檢查更新來源（repository 的名稱、fine-grained 的讀取用 token，以及用它們建置的 app 讀得到那個 repository 的 release）；發佈副本之前，每個安裝檔都是用這次執行的 repository 與 token 建置的（它們的指紋）；發佈副本之後（發佈 release 之前），app 能下載副本。app 自己的檢查見[開發者說明](../docs/developer-guide.zh-TW.md#桌面-app)，發佈 workflow 的檢查見[發佈](../docs/developer-guide.zh-TW.md#發佈)。
- 修改這裡之後、commit 之前，請執行 `npm run desktop:typecheck`（見 [AGENTS.md](../AGENTS.md)）。

## 注意事項

- **在 macOS 上啟動。** 已安裝或打包好的 Harness Relay 用 `open -a "Harness Relay"` 啟動；要另一份或帶參數時用 `open -n "<路徑>/Harness Relay.app" --args <參數>`（環境變數用 `--env NAME=value`），不要在 shell 裡直接執行 `Contents/MacOS/Harness Relay`。那樣啟動時，macOS 26 會把它的選單列圖示永久歸到 shell 所在的 app（終端機、Codex、Claude…）底下，只要那個 app 在「系統設定 → 選單列 → 允許在選單列中顯示」被關掉，圖示就會被藏起來，打開 Harness Relay 自己那一列也救不回來（一位維護者的 Mac 在 Codex 啟動過 app 之後就這樣不見了）。控制中心的 log 會寫 "Moving host to blocked list"（`log show --predicate 'process == "ControlCenter" AND category == "appStatusItems"'`）；這個歸屬記在 `~/Library/Group Containers/group.com.apple.controlcenter/Library/Preferences/group.com.apple.controlcenter.plist` 的 `trackedApplications`，要有「完整磁碟取用權限」才讀得到。`--smoke-test` 不建立選單列圖示，所以 `check-package.ts` 可以直接啟動 app。
- **已有一個在執行時開新的建置。** 另一個 Harness Relay 正在執行時打開新的建置，只會把正在執行的那個帶到前面。
- **Electron 不能當 Node 執行。** app 的 Electron 不能當 Node 執行（它的 fuse），所以 Harness Relay 自己的沙箱 host 用登入 shell 的 `PATH` 上 22.12 以後的 Node.js 執行（`src/server/relaySandbox.ts` 的 `hostNode()`）；沒有的話，開源 agent 只能在完全存取下工作。伺服器除了 `server.mjs` 之外會執行或交給 CLI 的檔案（例如 `relaySandboxHost.mjs` 與 `piGate.js`），必須由 `scripts/build.ts` 寫在它旁邊，並由 `scripts/smoke.ts` 與 `scripts/check-package.ts` 檢查。
- **keyring 模組。** electron-builder 會略過 `extraResources` 資料夾最上層的 `node_modules` 資料夾，所以伺服器需要的 keyring 模組在 `electron-builder.yml` 裡單獨列成一項。
- **伺服器的環境。** app 交給伺服器的是它自己的環境（`src/env.ts`）：使用者 shell 裡的 `PORT` 與 `HOST` 會被忽略，`RELAY_WEB_DIR` 指向 app 裡的那份 UI。

## 發佈與更新

只能由手動執行的發佈 workflow 發佈：它為 macOS（Apple Silicon）、Windows 與 Linux（x64 與 Arm64）建置安裝檔、檢查後發佈，並把每個安裝檔再複製一份給 app 更新用，發佈在專用的 repository。見[發佈](../docs/developer-guide.zh-TW.md#發佈)。app 會自己更新到最新的版本（[使用者說明](../docs/user-guide.zh-TW.md#版本)），從 `Agentic-System-Lab/harness-relay-updates`、或建置時 `RELAY_UPDATES_REPO` 指定的 repository 下載它的副本，private 的再用 `RELAY_UPDATES_TOKEN` 給的 token（它會放進 app 裡，任何人都讀得到），拿不到副本時則下載安裝檔本身；建置時帶有網站的下載鏡像（`MIRROR`）時先從那裡下載，照舊在 GitHub 上對副本計數，鏡像給不出來時就從 GitHub 下載；見[桌面 app](../docs/developer-guide.zh-TW.md#桌面-app)，workflow 的 `UPDATES_REPO` 變數與 `UPDATES_READ_TOKEN` secret 見[發佈](../docs/developer-guide.zh-TW.md#發佈)。安裝檔的名稱必須和 `site/assets/downloads.js`（`INSTALLERS`、`UPDATE_INSTALLERS`）一致。

Dependabot 會為每個較新的 Electron 開 pull request（`.github/dependabot.yml`）；新的主版本要先在每個系統上建置、打包並檢查 app 才會合併。安全性監看（`.github/workflows/security-watch.yml`）在 app 的 Electron 不再受支援，或 app 在 WSL2 裡安裝的 Node.js 落後安全性版本時開 issue。

## 相關文件

- [使用者說明 → 桌面 app](../docs/user-guide.zh-TW.md#桌面-app)：安裝、視窗、系統匣選單、更新與疑難排解。
- [開發者說明 → 桌面 app](../docs/developer-guide.zh-TW.md#桌面-app)：它如何執行、建置、檢查、fuse、簽署與安裝檔。
- [架構 → 桌面 app](../docs/architecture.zh-TW.md#桌面-app)：程序、登入、環境、tailnet、視窗與更新。
- [開發者說明 → 發佈](../docs/developer-guide.zh-TW.md#發佈)：發佈 workflow 與版本規則。
- [用手機連線 → 用桌面 app](../docs/remote-access.zh-TW.md#用桌面-app)：從系統匣選單啟用分享、檢查 Tailscale 安裝狀態，再開啟**在其他裝置打開**內的配對操作。
- [各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md)與[架構 → 安全性](../docs/architecture.zh-TW.md#安全性)：agent 不能讀取的地方，包括視窗的登入資料。
- [參與開發](../CONTRIBUTING.zh-TW.md)與 [AGENTS.md](../AGENTS.md)：每個修改都要遵守的規則。
