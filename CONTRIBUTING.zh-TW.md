[English](CONTRIBUTING.md) | **繁體中文**

# 參與 Harness Relay 開發

謝謝你願意幫忙。回報問題、提出想法、修正程式、改善文件與翻譯都很歡迎。這份文件說明怎麼回報問題、怎麼建立開發環境，以及一個修改在合併前需要做到哪些事。

想了解程式怎麼運作，請讀[架構](docs/architecture.zh-TW.md)與[開發者說明](docs/developer-guide.zh-TW.md)。coding agent 依照 [AGENTS.md](AGENTS.md) 工作，裡面是同一套規則的精簡版。

參與的每個人都要遵守[行為準則](CODE_OF_CONDUCT.zh-TW.md)。

## 回報問題

請用 **Bug report · 回報問題** 表單開一個 issue，它會請你附上：

- 你做了什麼、預期會發生什麼，以及實際發生了什麼；
- 你怎麼執行 Harness Relay（桌面 app、`npm start` 或 `npm run dev`）；
- 作業系統、Node.js 版本（`node --version`）與 Harness Relay 的版本（桌面 app 在**設定 → 進階 → 版本**，或是 commit：`git rev-parse --short HEAD`）；
- 用到的 agent CLI 與版本（`claude --version`、`codex --version`、`grok --version`、`cursor-agent --version`、`agy --version`、`copilot --version`、`muse --version`、`opencode --version`…），開源 agent 再加上模型來源的種類（API 或你自己的端點，以及哪一種伺服器）；
- 對話的模式（圓桌、平行或接力）、權限（唯讀、可編輯或完全存取），以及是否直接採用首席 agent 組的團隊；
- 訊息上顯示的錯誤（裡面附有 CLI stderr 的最後一段），以及同一時間伺服器的輸出（用 `npm run dev` 時是其中的 `[server]` 行；桌面 app 則是選單裡的**查看記錄檔**）。

在 app 裡，也可以用**回報問題**（「設定」那一行最右邊的對話框圖示）改用 email 寄出回報，版本與系統資訊會自動附上。

貼上 log 或截圖之前，請先移除 API key、token，以及專案中任何你不想公開的內容。請不要附上 `data/relay.db` 或 `data/secrets.key`：資料庫裡有你的對話紀錄、簽署推播通知的金鑰；在沒有作業系統金鑰儲存區的系統上，也存著你的 API key（以 `secrets.key` 裡的金鑰加密）。

## 回報安全性問題

伺服器可以讓 agent 以寫入權限操作你的檔案，所以安全性問題很重要。請不要在公開的 issue 裡寫出細節，請用 GitHub 的 **[Report a vulnerability](https://github.com/Agentic-System-Lab/harness-relay/security/advisories/new)** 私下回報。要附上什麼、什麼算是漏洞、之後會怎麼處理，請見 [SECURITY.zh-TW.md](SECURITY.zh-TW.md)；現有的防護措施請見[架構 → 安全性](docs/architecture.zh-TW.md#安全性)。

## 提出功能建議

請用 **Feature request · 功能建議** 表單開一個 issue，先描述你想解決的問題，再談解法。比小修正更大的改動（新的對話模式、新的 agent CLI、schema 變更、新的設定）請先在 issue 中討論再動手寫程式，讓這份工作能符合整體設計。

要新增 coding agent？請照[新增 coding agent 的流程](docs/adding-a-coding-agent.zh-TW.md)做：Grok、Cursor、開源 agent、Antigravity、Copilot 與 Muse Code 都走過這套流程，從把 CLI 裝在你自己的環境之外、弄清楚它實際的行為，到錄製、在 macOS、Linux 與 Windows 上確認，以及寫文件。

## 建立開發環境

需要 Node.js **24.11 以上**（Node 24 LTS；用 nvm 的話，`nvm install` 與 `nvm use` 會從 `.nvmrc` 取得版本）。agent CLI（`claude`、`codex`、`grok`、`cursor-agent`、`agy`、`copilot`、`muse`，以及開源的 `opencode`、`goose`、`cline`、`openhands`、`pi`）只有在手動試用 app 時才需要；測試從不執行它們，也從不啟動真正的沙箱（那是手動執行的 `scripts/sandbox-check.ts` 做的事）。

```bash
git clone https://github.com/Agentic-System-Lab/harness-relay.git
cd harness-relay
npm install
npm run dev        # API 在 :8789（檔案變更時重啟）+ 介面在 http://localhost:5173，被佔用時改用下一個空的 port
```

要修改桌面 app（`desktop/`）？先執行一次 `npm install --prefix desktop`，再用 `npm run desktop` 建置並執行它；它的運作方式見[開發者說明](docs/developer-guide.zh-TW.md#桌面-app)。

`npm run dev` 會在伺服器檔案變更時重啟伺服器，重啟會中止正在執行的 agent 回合。執行時的資料放在 `data/`（已被 git 忽略）；想讓測試用的設定和自己的對話分開，可以設定 `RELAY_DATA_DIR`。其他環境變數列在[開發者說明](docs/developer-guide.zh-TW.md#執行)。工作目錄包含 Harness Relay 本身時，它會拒絕可編輯模式；所以要用 Harness Relay 開發這個 repository，請從另一份 checkout 執行你使用的那份。

## 進行修改

先 fork 這個 repository（有寫入權限的話也可以直接開分支），從 `main` 開出新分支，每個 pull request 只做一件事。以下是審查時最常檢查的規則。

### 程式碼

- 使用 strict TypeScript 與 ES modules。共用型別只放在 `src/shared/types.ts`。
- 程式碼由 [Prettier](https://prettier.io) 排版：commit 前執行 `npm run format`（編輯器的 Prettier 擴充套件也用同一份設定 `.prettierrc.json`）。它不動文件（`.prettierignore`）。不要在處理其他事情的 pull request 裡改它的設定：那會重新排版整個 repository。
- 子程序一律透過 `src/server/process.ts` 啟動，這樣才會被追蹤並在關閉時結束；伺服器等它結束的簡短檢查（`lsof`、`ps`、`chflags`）用它的 `runSync()`，逾時就結束它。Harness Relay 沙箱的 host（`relaySandboxHost.ts`）是獨立的程式，由它自己啟動 agent。程式要直接啟動，不經過 shell；shell 腳本（`runShellScript()`，或交給 `spawnDetached()` 的 `sh -c`）是固定的文字，它需要的值（路徑、名稱、設定）放在它的環境變數裡，絕不放進腳本文字或參數。會替要執行的程式另設環境的程式（`sudo`、`pkexec`）則執行 `env 名稱=值 … /bin/sh -c <固定文字>`，值都是 Harness Relay 自己的（`sandboxSetup.ts`）。在 Windows 上，找到的 CLI 若是 `.cmd`（npm 的包裝檔、Cursor 與 Muse Code 的啟動檔），會改為啟動它執行的程式（`src/server/winLaunch.ts`），絕不經過 `cmd.exe`。
- 找程式時用 `findOnPath()`，要走過 PATH 上的資料夾時用 `searchDirs()`（`src/server/executable.ts`），不要自己切開 PATH：在 WSL 裡，它們會略過 WSL 接在 PATH 後面、位於 Windows 磁碟上的資料夾；在那裡找程式很慢，找到的也是在 WSL 裡跑不起來的 Windows 程式。
- CLI 輸出的 parser 保持純函式（輸入一行行文字，輸出 `AgentEvent`），方便用錄下來的輸出測試。
- 測試在沒有 DOM 的 Node 環境執行。想測試的前端邏輯請放在一般模組（例如 `src/web/chat.ts`），不要寫在元件裡。
- 桌面 app 裡只有 `desktop/src/main.ts` 會 import `electron`。其他部分請放在不依賴它的模組（例如 `desktop/src/lifecycle.ts`），由根目錄的 `test/` 跟其他程式碼一樣測試。
- `node:sqlite` 無法綁定 `undefined`：選填值請經過 `nul()`，多個寫入敘述請包在 `transaction(db, fn)` 裡。

### 安全性

- 新的路由放在 `/api/` 底下，才會經過 Host/Origin 檢查、寫入請求的 JSON content-type 檢查、登入檢查，並取得請求的語言。請不要放寬這些檢查。只有瀏覽器自己載入的唯讀路由（圖片、下載連結）可以只憑 cookie、不帶金鑰（`src/server/app.ts` 的 `BROWSER_LOADS`）。
- 每個值放到哪裡，就用那個地方專用的方式完整地跳脫或編碼：URL 的路徑片段或查詢參數用 `encodeURIComponent()`（每個片段分開編碼），放進正規表達式的文字用涵蓋所有特殊字元的 `g` 表達式（`/[.*+?^${}()|[\]\\]/g`），自己加引號的字串連跳脫字元本身也要跳脫。絕不用傳入字串的 `replace()`，它只換掉第一個符合的地方：CodeQL 會回報（「Incomplete string escaping or encoding」），pull request 的 CodeQL 檢查會失敗。
- 絕不把機密傳給前端。API key 放在作業系統的金鑰儲存區（`src/server/secrets.ts`），絕不以原文放進資料庫：沒有金鑰儲存區時，透過同一個 `SecretStore` 加密後存進資料庫（`openSecretStore()`）。
- 伺服器只綁定 `127.0.0.1`，而且 agent 的回覆不能讓瀏覽器載入遠端內容（圖片以連結顯示；本機媒體要經過媒體端點的路徑檢查）。
- 開源 agent 的程序只能透過 `startOpenProcess()`（`src/server/agents/open.ts`）啟動：完全存取以外，它會把程序放進 Harness Relay 自己的沙箱，沙箱無法啟動就不執行。模型的金鑰以環境變數交給 CLI（只有這次執行的模型來源那一把），絕不寫進轉接器寫的設定檔；一次執行寫入的一切都放在對話成員自己的狀態資料夾（`home(root, state)`）。沙箱的開口只由一個轉接器為它自己的 CLI 申請，並寫在 [docs/open-agents.zh-TW.md](docs/open-agents.zh-TW.md) 與 [docs/sandboxing.zh-TW.md](docs/sandboxing.zh-TW.md)。
- Harness Relay 自己的工具（`src/server/gateway.ts`）只能透過 gateway 的 socket 連到伺服器，用只給一回合、存在 `data/tmp` 底下檔案中的權杖；或透過它的本機 HTTP 端點，權杖只留在 CLI 的記憶體中（要等 `scripts/mcp-headers-check.ts` 確認某個 CLI 不會把權杖寫進任何檔案，它才能這樣拿到），絕不經過 HTTP API。憑證留在伺服器中。要送出的訊息或邀請，以及 Google 文件和 Obsidian 筆記的寫入，都要放進待送出匣。顯示目的地與內容，等使用者確認該份預覽才執行。有兩條路由用自己的證明代替瀏覽器登入：排程的 webhook 用它的權杖（只存雜湊），OAuth 回呼（`POST /api/oauth/callback`）用已登入的瀏覽器開始的那次登入的 state（只能用一次、幾分鐘內有效、以雜湊比對）。
- 使用者在 agent 的卡片上提供的密鑰只存在憑證儲存區，而且只交給列出它的固定指令，放在它這次執行自己資料夾裡的檔案：從不進入訊息、從不以原樣存進資料庫，也從不送到介面、agent 的環境變數、指令列或記錄檔。固定指令只在 Harness Relay 自己的沙箱裡執行，只連得到它自己的主機，只在資料夾裡的程式碼和使用者儲存或核准時一樣時才執行，而且只在使用者按下按鈕時執行；它的輸出在送到任何地方之前都會遮蔽。
- 互動指令只在使用者按下卡片上的按鈕時才啟動，從不由 agent 或自動任務的執行啟動，環境是它自己的（從不用伺服器的環境），除非使用者選了工作目錄，否則在空資料夾裡執行；它的輸出只有在使用者送出時才給 agent，隱藏輸入的內容會遮蔽。交給使用者的瀏覽器沿用對話瀏覽器的所有規則，只讓 agent 知道它怎麼結束。檔案面板只寫入對話的工作目錄，從不經過連結，也從不在有執行正在那裡寫入時寫入。
- `run_code`（`src/server/runCode.ts`，只在「設定 → 進階 → 實驗室」開啟其中一種模式時才有）只在 Harness Relay 自己的沙箱裡執行 agent 的程式碼，所有權限都一樣：唯讀、沒有網路，也沒有伺服器的任何環境變數。它的呼叫只能透過 runner 自己的 stdin 與 stdout 連到伺服器，絕不使用權杖，而且每個呼叫都和這一回合自己呼叫那個工具時一樣依等級決定。RLM 模式下，由伺服器自己詢問子模型（`src/server/llmQuery.ts`）：沒有工具的單純補全，只送到那個模型連線自己的主機，金鑰絕不離開伺服器；或透過 CLI 帳號問（`src/server/cliSubModel.ts`），只限 Claude Code、Copilot 或 Muse Code，它們的執行完全沒有工具（`RunOptions.toolless`）。子模型絕不會有工具，一個 CLI 只有在它沒有工具的執行被證實完全不給模型工具之後，才能加進這個名單（`scripts/cli-check.ts` 的 `toolless` 情境）。
- OAuth 帳號的更新權杖存在憑證儲存區，存取權杖只放在記憶體；權杖只送到它服務的主機（郵件權杖只透過 TLS 或 STARTTLS 送到它服務自己的郵件伺服器），絕不跟隨重新導向，也絕不交給 UI 或 CLI。工具庫 MCP 伺服器自己的登入也這樣保存權杖，而且只在一回合裡、放在那台伺服器的標頭把存取權杖交給 CLI，只給伺服器自己的主機，走 https（純 http 只限這台電腦）；別處伺服器的登入請求只連網際網路上的位址，先查過並固定連到查過的位址；為了防止混淆攻擊，會檢查重新導向的 `iss`，不在授權伺服器來源上的登入頁面也要使用者確認後才打開。
- 瀏覽器工具的 Chromium 只透過它自己的 proxy（`src/server/browser/proxy.ts`）連線，proxy 會檢查每個連線要去的位址：絕不能不帶那個 proxy 啟動它，也不能讓它載入的任何東西用別的方式連上網路。它在網頁中執行的腳本在 isolated world 中執行，它只拿到 `launchEnv()` 給的環境變數，絕不是伺服器的；它也不在使用者自己瀏覽器的資料夾裡寫任何東西（在 Linux 上，它的設定與快取資料夾都在它的設定檔裡）。
- 專案裡的對話在專案資料夾裡工作，每個團隊在自己對它的 worktree 裡（`src/server/projectFolders.ts`）：完全存取以外，它們的執行都不寫入專案資料夾，每次執行也都讀不到其他對話的 worktree，以及專案裡檔名表示存著密鑰的檔案（`projectDenials()`）。對話的成果只能經過 Harness Relay 的分享進到專案資料夾（`Orchestrator.shareWork()`），看起來含有密鑰（只有使用者能越過，成員永遠不行）、另一個對話正在那裡寫入時，或和專案衝突的變更會被拒絕；Harness Relay 在專案資料夾和對話的 worktree 裡只寫檔案，從不寫它們的 `.git`，除了它自己新建的 repository 的 `info/exclude`。
- Harness Relay 自己的 git 指令（`src/server/workspace.ts` 的 `git()`）在任何沙箱之外執行，而 agent 可能寫得到工作 repository 的 `.git`：所以 Harness Relay 不在那裡寫入任何東西。它的快照、保留快照的 ref 與平行 worktree 的結果，都寫進它資料夾裡自己的 repository（`repoStore()`，`data/repos/`），那個 repository 讀取工作 repository 的 objects；平行 worktree 或檢查樹是給在那裡工作的人自己的 repository，由 Harness Relay 建立，之後不再寫入。請保持這樣，並在 `test/workspace.test.ts` 測試。

### 形式化驗證（Bend）

Harness Relay 使用 [Bend 2](https://github.com/bendlang/bend) 維護安全性邊界與狀態機不變量的形式化模型（`bend/*.bend`）、定律（`LAWS.bend`）與機械證明（`PROOF.bend`）。只要你的修改新增或調整以下任一類行為，請在同一個 pull request 一併更新 Bend 規格與證明：

- **權限、核准與沙箱**：權限等級、「替我核准」的排除與審查規則、`allowRules`、沙箱要求、受保護資料夾，或 worktree／路徑隔離；
- **安全性、驗證、密鑰與路徑邊界**：`/api/` 的 Host／Origin／JSON／登入／`BROWSER_LOADS` 規則、webhook／OAuth／推播驗證、固定指令的釘選與密鑰、密鑰掃描與遮蔽，或路徑／符號連結／`.git` 隔離；
- **自主執行上限與訊息來源**：由 Harness Relay 自行產生的訊息種類（`scheduled`、`job`、`autoFix`、`taskWake`、`suggested`）、`byUser`／`userMessages` 判定，或連續喚醒／重試／自動修復上限（確保不同自主來源不會互相重置計數器造成無限迴圈）；
- **多實體狀態機、擁有權與原子性**：專案進出確認（`confirmTask`）與群組整理限制、使用者與 agent 的欄位擁有權（`task_purpose`、卡片 `notes`、長期記憶筆記）、多步驟還原與先驗證再產生副作用的規則、回合排程／引導／佇列／暫停／`[PASS]` 規則、團隊檢查狀態與設定變更閘門，或通知／發布轉換規則。

純 UI 樣式與文案、翻譯、純文件修改、CLI 串流 parser 接線，或不涉及安全與狀態機不變量的調整，**不需要**加上 Bend。

需要 Bend 時：更新對應的 `bend/*.bend`、`LAWS.bend`、`PROOF.bend`（不可含 `@unsafe` 或 `?TODO`），並在 `test/bend-verify.test.ts` 補上編譯後 `.mjs` 與 TypeScript 實作的交叉比對，然後執行 `npm run bend:check`（在 macOS／Linux／WSL 可用 `curl -fsSL https://bend-lang.com/install.sh | sh` 安裝 Bend 2；詳見[開發者說明 → 形式化驗證（Bend）](docs/developer-guide.zh-TW.md#用-bend-做形式驗證)）。

### 資料庫

要修改 schema，請在 `src/server/db.ts` 的 `MIGRATIONS` 最後新增一段 SQL；不要修改已發布的遷移。接著更新 `store.ts` / `settings.ts` 中的資料列型別與查詢，以及 `test/store.test.ts` 的測試。

### 語言

Harness Relay 是雙語的：每一段給使用者看的文字都有繁體中文（`zh-TW`）與英文（`en`）。

- **介面**：先在 `src/web/locales/zh-TW.ts` 加上 key（它定義了 `Messages` 的結構），再加到 `en.ts`。
- **伺服器訊息**：在 `src/server/i18n.ts` 加上兩種翻譯，並在產生文字的地方呼叫 `t()`。
- **內建範本**：`src/server/presets.ts`，兩種語言都要有。
- **給 agent 的 prompt**（簡報、回合 prompt、首席 agent 的 prompt）維持英文；agent 會用使用者的語言回答。

如果你只會寫其中一種語言，還是歡迎送出 pull request，並在說明中註明；維護者會協助補上另一種。

### 文件

文件成對存在：`README.md` / `README.zh-TW.md`、`CONTRIBUTING.md` / `CONTRIBUTING.zh-TW.md`、`CODE_OF_CONDUCT.md` / `CODE_OF_CONDUCT.zh-TW.md`、`SECURITY.md` / `SECURITY.zh-TW.md`、`docs/<name>.md` / `docs/<name>.zh-TW.md`，以及 `e2e/` 與 `desktop/` 的 README（各自的 `README.md` / `README.zh-TW.md`）。當修改影響到行為、HTTP API、schema、設定、環境變數或測試清單時，請在同一個 pull request 中更新兩種語言。開發者說明列出了 `src/` 的每個檔案、每一條 HTTP 路由與每個測試檔涵蓋的內容，請保持這些清單是最新的（專案結構少了 `src/` 的檔案時，`test/project-layout.test.ts` 會失敗）。README 只是簡短的概覽：每一節用幾句話摘要，再連到有細節的文件，所以細節請寫在文件裡（使用者說明、架構、沙箱、開發者說明），新功能在 README 最多加一行並附上連結。

[`e2e/README.zh-TW.md`](e2e/README.zh-TW.md) 列出每個端對端測試的情境：新增、修改或刪除端對端測試時，請在同一個 pull request 中一起更新它與英文版。[`desktop/README.zh-TW.md`](desktop/README.zh-TW.md) 是寫給開發者的桌面 app 說明：app 的檔案、指令或檢查改變時，請更新它（兩種語言）。

使用者在 App、網站與使用說明看到的，都依照同一份設計語言：[`design/design-language.md`](design/design-language.md)（用語、元件與頁型；用瀏覽器打開 `design/preview/index.html` 可看投影片與互動樣稿）。每次修改 UI 都要依照它，包括垂直置中：先讀改動會碰到的部分；它還沒涵蓋的，在同一個 pull request 裡把規則寫進去；並照它的驗收清單（第 10.7 節）檢查結果：滑鼠與觸控、從手機寬到桌面寬、中英文都要檢查。凡是跟 UI 有關的修改（功能、修正或樣式），完成前都要在各種裝置上檢查，不只是當初要改的那一種：窄手機（320px）、一般手機（360–412px）、平板（768–1024px，觸控）、筆電與桌機（1280px 以上，滑鼠），以及桌面 App 的視窗；中英文、淺色與深色，Chromium 與 Safari（WebKit）都要看。看改動周圍的整個畫面，不只看改到的那一塊：同一個位置的其他東西間距不變，沒有重疊、不該換行的沒有換行、沒有超出框或橫向捲動，固定或浮動的東西（選單按鈕、固定的列）沒有蓋住內容。可能壞掉的寬度與操作方式要加端對端測試。

`site/` 裡的網站有英文與中文兩個頁面。修改前請先讀 [`site/DESIGN-GUIDELINES.md`](site/DESIGN-GUIDELINES.md)，兩個頁面一起改，並用 `npm run site:preview` 預覽。每個頁面的結構化資料（JSON-LD）與 `site/llms.txt` 寫的是頁面上說的事，給搜尋引擎與 AI 回答引擎讀：要和頁面文字一起修改（`test/site-structured-data.test.ts` 會檢查）。`site/assets/downloads.js` 裡安裝檔的檔名結尾，必須跟發佈 workflow 給安裝檔的名稱一致：下載按鈕與桌面 app 的更新都靠它們找到安裝檔。`UPDATE_INSTALLERS`（workflow 另外發佈到專用 repository（`UPDATES_REPO`）、給 app 更新用的副本的名稱）也一樣。下載鏡像（`mirror/worker.ts`，`MIRROR` 有設定時網站按鈕使用的 Cloudflare Worker）也靠這些結尾找到安裝檔：它們改了的話，要重新部署它（開發者指南，「發佈」）。

### 測試

每個行為上的改變都要新增或更新測試。測試保持離線：不執行真正的 CLI（在 macOS 與 Linux 上，測試找不到你安裝的任何 CLI）、不連網路，也不使用真正的金鑰儲存區。請沿用現有的做法：

- 把假的 runner 換進 `runners`（`test/orchestrator-harness.ts`）；
- 轉接器用錄下來的 CLI 訊息；
- `workspace.ts` 用真正的暫存 git repository；
- HTTP API 用 `app.request()`；
- 把假的 keyring 傳給 `SettingsStore`；
- 端對端測試（`e2e/`）用 `e2e/fake-cli/` 裡的假 CLI，由訊息中的 `e2e:` 指令操控（見[端對端測試](docs/developer-guide.zh-TW.md#端對端測試)）；情境的每個改變也要寫進 [`e2e/README.zh-TW.md`](e2e/README.zh-TW.md)，兩種語言都要。

端對端測試要保持快，因為每個測試都會啟動自己的伺服器、瀏覽器與 agent：測試的伺服器只裝了 Claude Code，所以只為用到其他 CLI 的測試安裝它（`withClis()`），需要更多時間的測試給它自己的上限（`test.setTimeout()`）。在 CI 上，每個端對端 job 會對通過了、但用掉自己上限 70% 以上的測試發出警告，workflow 的最後一個檢查則把每個系統整套測試花的時間加總，和它的預算比較（`scripts/e2e-budget.ts`）：超過時，Linux 上的檢查會失敗。只在說明原因的 commit 裡提高預算（見[它們花的時間](e2e/README.zh-TW.md#它們花的時間)）。

測試在 Windows 上也要通過，CI 也會在那裡跑：用 `join()` 與 `resolve()` 組路徑，不要直接寫成以 `/` 分隔的文字；只有 macOS 或 Linux 才有的東西用 `skipIf(process.platform === 'win32')` 跳過；時間限制取自 `test/timeouts.ts`。詳見[開發者指南](docs/developer-guide.zh-TW.md#測試)。

若修改模型涵蓋的不變量，請同步更新 `bend/` 裡的 Bend 2 模型、`LAWS.bend` 中的定律、`PROOF.bend` 中的證明及對應的 TypeScript 測試。除了執行測試，也請執行 `npm run bend:check`。詳見[用 Bend 做形式驗證](docs/developer-guide.zh-TW.md#用-bend-做形式驗證)。

### 很多程式路徑共用的規則

有些規則同時由很多程式路徑遵守：使用者按「停止」會取消什麼、誰可以開始一次執行、權限允許什麼。你的修改要定這種規則時，請把它當成一個整體來定，而不是照審查的發現一個一個修：

- 先把規則寫成一張表：每個入口（每個路由、按鈕、在背景開始的事、重試、計時器），從程式列出來，對應它該怎麼做，放在功能的提案（`docs/proposals/`）或架構文件裡；
- 由一個函式（或每個路由都會經過的一個中介層）負責這條規則，每個入口在任何其他檢查或副作用之前先套用它；
- 用一個表格式的測試跑過每個入口，也檢查沒有發生其他事（沒有存任何東西、沒有送事件給瀏覽器、沒有執行指令），並把每個檢查各拿掉一次，確認少了它會有測試失敗；
- 規則在 Bend 涵蓋範圍內時，用真正的程式對照它的模型，而不是測試裡寫死的值；
- 放在它自己的 pull request 裡，並在第一輪審查之前和維護者講好審查何時結束：例如某一輪審查沒有找到嚴重（HIGH 或 MEDIUM）的問題，剩下的就開成後續 issue，在那裡修。沒有這樣講好時，審查找到的每個問題都在這個 pull request 裡修。

[開發者說明](docs/developer-guide.zh-TW.md#很多程式路徑共用的規則)說明了原因，並附上例子。

## 開 pull request 之前

請執行和 CI 一樣的檢查：

```bash
npm run format:check   # npm run format 會修正它找到的地方
npm run typecheck
npm test
npm run build
npm run bend:check     # 修改到 Bend 涵蓋的不變量或 *.bend 檔時（macOS／Linux／WSL 且已安裝 Bend 2）
```

如果修改了介面、HTTP API、協調器或轉接器，也請執行端對端測試：`npm run test:e2e`（第一次先執行 `npm run test:e2e:install`）。如果修改了轉接器、沙箱或模型來源，而且你有自己的模型伺服器，也請盡量在各系統上用真正的 CLI 執行實機測試（`npm run test:e2e:live`；見開發者指南「實機測試」）。

如果修改了桌面 app，也要執行 `npm run desktop:typecheck`，並用 `npm run desktop` 試用；修改它的打包方式時，建置安裝檔（`npm run desktop:dist`），再用 `npx tsx desktop/scripts/check-package.ts` 檢查。

發佈只由維護者透過發佈 workflow 進行（**Actions → Release**，從 `main`，以今天的日期為版本）：絕不要手動建立版本 tag。詳見開發者說明的[發佈](docs/developer-guide.zh-TW.md#發佈)。

[CI](.github/workflows/ci.yml) 會在每個 pull request 與每次推送到 `main` 時檢查排版，並以 Node 24 在 Linux 與 Windows 上執行型別檢查、測試與建置；Linux 上會安裝 Bend 2，所以 Bend 的證明與對照也會在那裡執行。它也會型別檢查並建置桌面 app、像 app 一樣執行打包好的伺服器，並為 Linux 打包它，像檢查發佈一樣檢查。[另一個 workflow](.github/workflows/e2e.yml) 會在 Linux、macOS 與 Windows 上執行端對端測試：你的 pull request 會跑，每個候選版本在發佈前也會跑（維護者自己的 pull request 則交給候選版本去跑）。在 pull request 上，Windows 上的測試、打包好的 app 與端對端測試，只在它碰到它們依賴的檔案時才會跑（[`scripts/ci-scope.ts`](scripts/ci-scope.ts)），執行摘要會說明哪些跑了、為什麼。推送到 `main` 時會跑前兩者，不跑端對端測試。如果你讓其中一個開始讀取、import 或打包它的 `IGNORES` 清單上的檔案，請把那個檔案從清單拿掉。每個 workflow 最後的檢查（**CI passed**、**End-to-end passed**）代表它所有的 job。[第三個](.github/workflows/docker.yml)會在 pull request 碰到組成 [Docker 映像檔](docs/docker.zh-TW.md)的檔案或它的發布方式時，在 x86_64 與 Arm 上建置並檢查它（每個正式版的映像檔都會放上 Docker Hub）：伺服器執行時會 import 的套件必須是 dependency，不能是開發用的 dependency，因為映像檔安裝時不含它們（`npm ci --omit=dev`）。

如果你的修改會影響 agent 看到或做的事，也請在 app 中用至少一個真正的 CLI 試過，並說明用了哪些。

如果你的修改把某個 agent CLI 推到較新的版本（`src/shared/cliVersions.ts`），請先用 `npx tsx scripts/cli-check.ts <cli> --bin <新版本>` 檢查那個版本並跑它的實機測試，說明它們報告了什麼，並在同一個 commit 裡存下新版本的形狀（`--accept`）、更新使用指南那一行（兩種語言），以及你用它重新試過之後，其他說明某個行為是在哪個版本看到的文件：見[檢查 CLI 的新版本](docs/developer-guide.zh-TW.md#檢查-cli-的新版本)。CLI versions workflow 會在 Linux 上檢查每個新版本：有可讀版本說明的 CLI 每個新版本都會開（或疊加到該 CLI 已開著的）issue（標籤 `cli-check`），其餘沒有公開版本說明的 CLI（Grok、Cursor、Muse Code）只在檢查失敗或有東西消失時才開。

如果你的修改要用 Harness Relay 會啟動的最舊版本還沒有的子指令（或決定它怎麼執行的旗標）啟動某個 CLI（同一個檔案的 `MIN_VERSIONS`），請在同一個 commit 把那個最低版本提高到第一個有它的版本，並更新使用指南兩種語言的那一行：Harness Relay 啟動 CLI 時不給它終端機，舊版會把它不認得的子指令當成 prompt（見[檢查 CLI 的新版本](docs/developer-guide.zh-TW.md#檢查-cli-的新版本)）。

## Commit 訊息

commit 訊息請用英文撰寫。

- **標題**：一句祈使句，說明使用者得到什麼，例如 `Let agents ask the user before answering, and wait for the answer`。
- **內文**：簡短的條列項目；一個 commit 涵蓋好幾個部分時，用小標題分組。說明改了什麼與原因，有 schema 版本變更時要提到，並列出更新了哪些文件與語系檔。
- **版本說明**：直接推送到 `main` 的 commit（只有維護者）要在最後附上它的版本說明，就是 pull request 說明裡的那個區塊（見下文）。

## Pull request

pull request 範本會請你填寫這些。請在說明中寫出：

- 這個修改做了什麼、為什麼，並附上相關 issue 的連結；
- 你怎麼測試（新增了哪些測試，以及用哪些 CLI 實際跑過）；
- 更新了哪些文件與語系檔，或為什麼不需要更新；
- 介面上的修改請附截圖或短片；有改到文字時兩種語言都要，有改到版面時也附上手機尺寸的畫面；
- 在 **Release note** 段落說明這個修改對使用 Harness Relay 的人有什麼意義：一個 ```` ```release-note ```` 區塊，寫出類型（`feature`、`improvement`、`fix`、`docs` 或 `other`，也就是新功能、優化、修復問題、文件更新或其他）、改了什麼（`summary`）以及對他們的影響（`impact`），英文與繁體中文都要（`summary-zh-TW`、`impact-zh-TW`），用使用者的話說，不是開發者的。正式版本的版本說明會把它列在它的類型下。區塊填完整之前，**Release note** 檢查不會通過；修改還做了另一類的事，就再加一個區塊。見[版本說明](docs/developer-guide.zh-TW.md#版本說明)。

每個 pull request 都會經過維護者審查。可能會有提問或修改要求，目的是讓這個修改融入專案，不是針對你。

你的 commit 合併進來之後，README 的[貢獻者](README.zh-TW.md#貢獻者)名單會自動加上你（Contributors workflow，`scripts/contributors.ts`）。以其他方式幫忙的人（測試、想法、審查）則依帳號加在 [`.github/contributors.json`](.github/contributors.json)。

## 搭配 coding agent

歡迎用 Claude Code、Codex、Grok 或其他 agent 來寫你的修改，也可以直接在 Harness Relay 裡進行。[AGENTS.md](AGENTS.md) 提供它們需要的指令、專案結構與規則，[CLAUDE.md](CLAUDE.md) 則替 Claude Code 匯入這份文件。成果仍由你負責：請讀過 diff、跑過檢查，並確認說明中的每一句都是事實。

修改適用於所有人的規則時，請同時更新 AGENTS.md 與這份文件（兩種語言）。

## 授權

Harness Relay 以 [Sustainable Use License](LICENSE) 授權：任何人都可以使用與修改，也可以免費、為非商業目的分享，但不能販售（見 [README](README.zh-TW.md#授權)）。你提交貢獻時，就是以相同條款授權它，作為 Harness Relay 的一部分。
