[English](README.md) | **繁體中文**

# 端對端測試的情境

端對端測試（`npm run test:e2e`）目前測到的情境，依功能分區列出。它們在真正的瀏覽器中（[Playwright](https://playwright.dev)）操作建置好的 UI，面對真正的伺服器，十一個 agent CLI 則各有一個假的代替（Claude Code、Codex、Grok、Antigravity、Copilot、Muse Code，以及五個開源 agent：OpenCode、Goose、Cline、OpenHands 與 Pi），所以不連網路、不花費用，在 macOS、Linux 與 Windows 上的執行方式也一樣，只差在各系統的沙箱允許什麼（見[平台與瀏覽器](#平台與瀏覽器)）。

它們如何運作、怎麼執行單一測試、怎麼撰寫新測試，見開發者說明的[端對端測試](../docs/developer-guide.zh-TW.md#端對端測試)。這一頁是情境清單：新增、修改或刪除端對端測試時，請在同一個 commit 裡一起修改這一頁與[英文版](README.md)（見 [AGENTS.md](../AGENTS.md) 的「Documentation」）。

目前共有 89 個 spec 檔、1010 個測試，在每個執行的瀏覽器中各跑一次（預設是 Chromium）。有些只在某些系統上執行，或只在 Harness Relay 自己的沙箱能運作的地方執行：見[平台與瀏覽器](#平台與瀏覽器)。

## 執行

```bash
npm run test:e2e:install                      # 一次即可：Playwright 驅動的 Chromium
npm run test:e2e                              # 所有 spec，在 Chromium 中執行（UI 過期時會先建置）
npx playwright test e2e/specs/approvals.spec.ts
npx playwright test -g "relay mode"           # 依標題
npx playwright test --ui                      # 在 Playwright 的視窗中挑選並觀看測試
```

其他瀏覽器、報告與測試會讀的環境變數，見開發者說明。

## 每個測試一開始有什麼

Playwright 給 `relay` fixture 兩分鐘來啟動、設定及清理伺服器。即使 Windows 上的伺服器啟動較慢，瀏覽器測試仍有完整的執行時間。

- **自己的伺服器**：從測試開始前打包好一次的伺服器啟動（[`support/server-bundle.ts`](support/server-bundle.ts)，打包到 `dist/e2e-server/`），比透過 tsx 從原始碼啟動快得多（在伺服器裡預先載入 hook 的測試，即 `serverEnv` 的 `NODE_OPTIONS=--import=…`，從原始碼啟動，因為 hook 可能會改掉它的某個模組；打包之後伺服器的檔案有改過時，例如在 `--ui` 或 watch 模式中，以及設了 `E2E_SERVER_SOURCE=1` 時，每個測試也都從原始碼啟動，這時錯誤的 stack trace 會指向原始碼的檔案），使用空閒的 port，資料、家目錄與各 CLI 的家目錄（那個家目錄裡的 `.claude`、`.codex`、`.grok`、`.gemini`、`.copilot`，以及 Muse Code 的 `.config/muse` 與 `.local/share/muse`，開源 agent 的則在資料資料夾裡）都在暫存資料夾裡，並關閉作業系統的鑰匙圈：不會讀取或更動你自己的 Harness Relay、CLI 或鑰匙圈，你的憑證（Antigravity、Google 與防禦性清除的 Cursor 變數也一樣）不會留在它的環境變數裡，指出你自己用開源 agent 的 CLI 的對話放在哪裡的變數（`CLINE_*`、`CURSOR_DATA_DIR`、`GOOSE_PATH_ROOT`、`OPENCODE_DB`、`OPENHANDS_*`、`PI_CODING_AGENT_*`，主動提議探索預設會讀）也一樣，git 找 repository 時也不會超出測試的資料夾（[`support/relay.ts`](support/relay.ts)）。在 macOS 與 Linux 上，它的資料夾放在 `/tmp`（或 `E2E_TMP_DIR`），路徑短到放得下 Harness Relay 自己的沙箱的 socket。
- **自己的假模型端點**：一個小 HTTP 伺服器，設成模型來源 `e2e`（**設定 → 成員 → 模型連線**），有 `e2e-model` 與 `e2e-model-mini` 兩個模型，每個開源 agent 的預設模型都設成 `e2e/e2e-model`，所以測試安裝的開源 agent 都可使用（OpenHands 的終端機開關也已打開）。伺服器列出這兩個模型，另外提供只能按 ID 查到的 `unlisted-model`，並收下在沙箱裡執行的假 CLI 送來的紀錄。測試可以不要它（`openBackend: false`）、關掉 OpenHands 的開關（`sandboxTerminal: false`），或讓某些 CLI 未安裝（`missingClis`）。
- **一個工作目錄**，裡面是一個小專案：`README.md`、`src/hello.ts` 與 `src/lib/math.ts`（`seedProject()`）。需要其他資料夾的測試會在它旁邊新增（`relay.addProject()`）。
- **已登入的瀏覽器頁面**：用一組新的一次性代碼登入，使用導覽已完成，沙箱元件的詢問已回答過（所以不論這台電腦缺什麼，新對話都不會詢問），「CLI 拿不到的金鑰」提示已看過（所以 spec 的 `serverEnv` 裡有金鑰時，新對話也不會提），介面為英文（[`fixtures.ts`](fixtures.ts)）。測試可用 `test.use()` 改變這些：`lang: 'zh-TW'`、`signIn: false`、`tour: true`、`sandboxAsk: true`、`envNotice: true`，或給伺服器更多環境變數（`serverEnv`）。
- **假的 CLI**（[`fake-cli/`](fake-cli/)），十一個 CLI 各一個。測試的伺服器裝了 Claude Code，以及測試要用的 CLI（每個 CLI 各一的測試裝它自己，兩個團隊的測試裝它那一隊的，其他的用 [`support/clis.ts`](support/clis.ts) 的 `withClis()`，整個 spec 都用到 Codex 與 Grok 的則在檔案開頭呼叫 `withClis('codex', 'grok')`）：其餘的在那裡都未安裝，因為每次開啟頁面時，伺服器會向每個已安裝的 CLI 詢問版本、登入、模型與它自己會載入的東西，每個大約啟動六次。它們說各 CLI 的協定，回答 `Hello from <名稱> (<CLI>). You said: “<使用者最新的訊息>”.`。測試用訊息中的 `e2e:` 指令操控它們（`e2e:write=notes.md`、`e2e:approve`、`e2e:slow`…）。假 CLI 總是會嘗試指令要求的事，成不成功只取決於 Harness Relay 給了 CLI 什麼（權限、參數與設定、沙箱、資料夾，以及它的核准請求得到的回答），所以在不該寫的地方寫檔的測試，能看出轉接器有沒有把 CLI 設定對。Claude Code、Codex、Grok、Copilot 與 Muse Code 的假 CLI 自己推算它們 CLI 的沙箱會允許什麼；Antigravity 的假 CLI 像真正的一樣先詢問；開源 agent 的假 CLI 則真的寫檔、真的連線，所以在完全存取以外，不屬於它們的事由 Harness Relay 自己的沙箱本身拒絕（在 macOS 與 Linux 上）。在沙箱裡的假 CLI 無法寫入假 CLI 的紀錄檔，所以把紀錄送到假模型端點。
- **假的 `gh`**（[`fake-cli/fake-gh.cjs`](fake-cli/fake-gh.cjs)），用於分享、問題回報的截圖，以及等 GitHub 的自動任務：它把 gist 存在測試自己的資料夾（`fake-github/`），從不送到 GitHub，並列出測試寫在那裡的 pull request 與執行（`fake-github/repos/<owner>/<name>/pulls.json`、`runs.json`）；`E2E_FAKE_SIGNED_OUT=gh` 會讓它處於未登入狀態，直到測試核准它自己的登入（`auth login --web`）。Linux 上還有假的選擇資料夾視窗（`zenity`）。AgentsView 則是 [`specs/sessions.spec.ts`](specs/sessions.spec.ts) 裡的一個小 HTTP 伺服器，因為 Harness Relay 只會送請求給它。
- **假的 PowerShell**（[`fake-cli/fake-pwsh.cjs`](fake-cli/fake-pwsh.cjs)）在每個 Teams 測試自己的程序和資料夾內模擬 Graph 裝置登入、讀取頻道與發文。

下面的表格中，CLI 欄寫出測試用哪些 CLI 執行：「**各一**」表示十一個 CLI 各跑一次；「**有登入的各一**」表示 Claude Code、Codex、Grok、Antigravity、Copilot 與 Muse Code 各跑一次；「**開源 agent 各一**」表示 OpenCode、Goose、Cline、OpenHands 與 Pi 各跑一次；「**兩個團隊**」表示測試跑兩次，一次是有登入的六個組成的團隊，一次是五個開源 agent 組成的團隊（這時標題以 `open agents:` 開頭）。某個 CLI 只能以完全存取執行的地方（Windows 上的開源 agent、Linux 上的 OpenCode），與權限有關的測試會跳過它並說明原因，其他測試則以完全存取執行它。在 CI 上，某個 CLI 自己的測試（各一的，以及它在兩個團隊中的位置）在 macOS 與 Windows 上只跑 Harness Relay 在那裡的執行方式和 Linux 不同的 CLI：見[平台與瀏覽器](#平台與瀏覽器)。

## 分區

| 分區 | Spec | 測試數 | 相關文件 |
| --- | --- | --- | --- |
| [文件目錄](#文件目錄) | [`docs-navigation.spec.ts`](specs/docs-navigation.spec.ts) | 11 | [工具文件](../site/zh-TW/docs/tools/index.html) |
| [登入](#登入) | [`signin.spec.ts`](specs/signin.spec.ts) | 14 | [架構 → 登入](../docs/architecture.zh-TW.md#登入) |
| [首頁](#首頁) | [`home.spec.ts`](specs/home.spec.ts) | 13 | [使用者說明 → 開始對話](../docs/user-guide.zh-TW.md#對話規則) |
| [新對話與首席 agent 的團隊](#新對話與首席-agent-的團隊) | [`chat.spec.ts`](specs/chat.spec.ts) | 20 | [使用者說明 → 自動組隊](../docs/user-guide.zh-TW.md#自動組隊)、[架構 → 自動組隊](../docs/architecture.zh-TW.md#自動組隊) |
| [範本](#範本) | [`templates.spec.ts`](specs/templates.spec.ts) | 8 | [使用者說明 → 範本](../docs/user-guide.zh-TW.md#範本) |
| [修改對話的團隊](#修改對話的團隊) | [`team.spec.ts`](specs/team.spec.ts) | 5 | [使用者說明 → 對話中修改團隊](../docs/user-guide.zh-TW.md#對話中修改團隊) |
| [首席 agent 的審閱](#首席-agent-的審閱) | [`review.spec.ts`](specs/review.spec.ts) | 16 | [使用者說明 → 首席 agent 審閱](../docs/user-guide.zh-TW.md#首席成員審閱)、[架構 → 首席 agent 審閱](../docs/architecture.zh-TW.md#首席成員審閱) |
| [重點閱讀](#重點閱讀) | [`focus.spec.ts`](specs/focus.spec.ts) | 18 | [使用者說明 → 重點閱讀](../docs/user-guide.zh-TW.md#重點閱讀)、[架構 → 重點閱讀](../docs/architecture.zh-TW.md#重點閱讀) |
| [非技術友善溝通與白話輔助](#非技術友善溝通與白話輔助) | [`accessible-tech.spec.ts`](specs/accessible-tech.spec.ts) | 3 | [使用者說明 → 技術說明程度與白話輔助](../docs/user-guide.zh-TW.md#技術說明程度與白話輔助)、[架構 → 非技術友善溝通與技術說明程度](../docs/architecture.zh-TW.md#非技術友善溝通與技術說明程度) |
| [AI 協作引導](#ai-協作引導) | [`coaching.spec.ts`](specs/coaching.spec.ts) | 4 | [使用者說明 → AI 協作引導](../docs/user-guide.zh-TW.md#ai-協作引導)、[架構 → AI 協作引導與四階段思維養成](../docs/architecture.zh-TW.md#ai-協作引導與四階段思維養成) |
| [團隊檢查](#團隊檢查) | [`checks.spec.ts`](specs/checks.spec.ts) | 13 | [使用者說明 → 團隊檢查](../docs/user-guide.zh-TW.md#團隊檢查)、[架構 → 團隊檢查](../docs/architecture.zh-TW.md#團隊檢查) |
| [成員的模型與推理強度](#成員的模型與推理強度) | [`models.spec.ts`](specs/models.spec.ts) | 13 | [使用者說明 → 預設模型與推理強度](../docs/user-guide.zh-TW.md#預設模型與推理強度)、[團隊成員](../docs/user-guide.zh-TW.md#團隊成員) |
| [成員如何輪流發言](#成員如何輪流發言) | [`turns.spec.ts`](specs/turns.spec.ts) | 65 | [架構 → 發言排程](../docs/architecture.zh-TW.md#發言排程模式)、[agent 之間如何共享上下文](../docs/architecture.zh-TW.md#agent-之間如何共享上下文) |
| [側邊私下追問](#側邊私下追問) | [`side-follow-up.spec.ts`](specs/side-follow-up.spec.ts) | 5 | [使用者說明 → 追問一位成員](../docs/user-guide.zh-TW.md#追問一位成員)、[架構 → 側邊私下追問](../docs/architecture.zh-TW.md#側邊私下追問) |
| [語音輸出](#語音輸出) | [`voice-output.spec.ts`](specs/voice-output.spec.ts) | 4 | [使用者說明 → 語音輸出](../docs/user-guide.zh-TW.md#語音輸出)、[架構 → 語音輸出](../docs/architecture.zh-TW.md#語音輸出) |
| [直接送進進行中的回合](#直接送進進行中的回合) | [`steer.spec.ts`](specs/steer.spec.ts) | 4 | [使用說明 → 對話](../docs/user-guide.zh-TW.md#4-對話)、[架構 → 發言排程](../docs/architecture.zh-TW.md#發言排程模式) |
| [重啟後自動接續執行上限](#重啟後自動接續執行上限) | [`auto-resume.spec.ts`](specs/auto-resume.spec.ts) | 2 | [使用說明 → 對話](../docs/user-guide.zh-TW.md#4-對話)、[架構 → 失敗的回合與停止的伺服器](../docs/architecture.zh-TW.md#失敗的回合與停止的伺服器) |
| [要使用者做的步驟](#要使用者做的步驟) | [`steps.spec.ts`](specs/steps.spec.ts) | 5 | [使用者說明 → 對話](../docs/user-guide.zh-TW.md#4-對話)、[架構 → 發言排程](../docs/architecture.zh-TW.md#發言排程模式) |
| [用 / 挑技能](#用--挑技能) | [`skills.spec.ts`](specs/skills.spec.ts) | 6 | [使用者說明 → 用 / 挑技能](../docs/user-guide.zh-TW.md#用--挑技能)、[架構 → 發言排程](../docs/architecture.zh-TW.md#發言排程模式) |
| [agent 回答前做了什麼](#agent-回答前做了什麼) | [`activity.spec.ts`](specs/activity.spec.ts) | 15 | [架構 → agent 活動](../docs/architecture.zh-TW.md#agent-活動) |
| [太複雜而無法排版的回答](#太複雜而無法排版的回答) | [`markdown-limits.spec.ts`](specs/markdown-limits.spec.ts) | 2 | [架構 → 顯示 Markdown](../docs/architecture.zh-TW.md#顯示-markdown) |
| [捲動對話](#捲動對話) | [`scroll.spec.ts`](specs/scroll.spec.ts) | 3 | [使用手冊 → 對話](../docs/user-guide.zh-TW.md#4-對話) |
| [核准](#核准) | [`approvals.spec.ts`](specs/approvals.spec.ts) | 47 | [使用者說明 → 核准](../docs/user-guide.zh-TW.md#核准)、[架構 → 核准](../docs/architecture.zh-TW.md#核准)、[權限對應](../docs/architecture.zh-TW.md#權限對應) |
| [使用者自己執行的指令](#使用者自己執行的指令) | [`interactive.spec.ts`](specs/interactive.spec.ts) | 3 | [使用者說明 → 你自己執行的指令](../docs/user-guide.zh-TW.md#你自己執行的指令)、[架構 → 互動指令](../docs/architecture.zh-TW.md#互動指令) |
| [背景工作](#背景工作) | [`jobs.spec.ts`](specs/jobs.spec.ts) | 3 | [使用說明 → 背景工作](../docs/user-guide.zh-TW.md#背景工作)、[架構 → 背景工作](../docs/architecture.zh-TW.md#背景工作) |
| [檔案與修改](#檔案與修改) | [`files.spec.ts`](specs/files.spec.ts) | 35 | [使用者說明 → 檢視與套用修改](../docs/user-guide.zh-TW.md#檢視與套用修改)、[瀏覽檔案](../docs/user-guide.zh-TW.md#瀏覽檔案)、[架構 → 修改檔案](../docs/architecture.zh-TW.md#修改檔案)、[架構 → 工作區與檔案修改](../docs/architecture.zh-TW.md#工作區與檔案修改) |
| [應用程式預覽](#應用程式預覽) | [`app-preview.spec.ts`](specs/app-preview.spec.ts)、[`app-preview-docker.spec.ts`](specs/app-preview-docker.spec.ts) | 34 | [使用者說明 → 預覽應用程式](../docs/user-guide.zh-TW.md#預覽應用程式) |
| [發布應用程式](#發布應用程式) | [`app-publish.spec.ts`](specs/app-publish.spec.ts) | 2 | [使用者說明 → 發布應用程式](../docs/user-guide.zh-TW.md#發布應用程式)、[架構 → 發布應用程式](../docs/architecture.zh-TW.md#發布應用程式) |
| [工作目錄與其他資料夾](#工作目錄與其他資料夾) | [`folders.spec.ts`](specs/folders.spec.ts) | 35 | [架構 → 多個工作目錄](../docs/architecture.zh-TW.md#多個工作目錄)、[各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md) |
| [Harness Relay 自己的沙箱](#harness-relay-自己的沙箱) | [`sandbox.spec.ts`](specs/sandbox.spec.ts) | 18 | [各平台的作業系統沙箱 → Harness Relay 自己的沙箱](../docs/sandboxing.zh-TW.md#harness-relay-自己的沙箱)、[開源 agent → Harness Relay 的沙箱](../docs/open-agents.zh-TW.md#harness-relay-的沙箱) |
| [除了 prompt 之外交給各 CLI 的東西](#除了-prompt-之外交給各-cli-的東西) | [`inputs.spec.ts`](specs/inputs.spec.ts) | 34 | [架構 → 工具庫](../docs/architecture.zh-TW.md#工具庫) |
| [工具庫](#工具庫) | [`tools.spec.ts`](specs/tools.spec.ts) | 22 | [使用者說明 → 工具庫](../docs/user-guide.zh-TW.md#工具庫mcp-伺服器skill-與記憶)、[架構 → 工具庫](../docs/architecture.zh-TW.md#工具庫) |
| [推薦情境工具包](#推薦情境工具包) | [`recommendations.spec.ts`](specs/recommendations.spec.ts) | 8 | [使用者說明 → 推薦情境工具包](../docs/user-guide.zh-TW.md#推薦情境工具包)、[架構 → 工具庫](../docs/architecture.zh-TW.md#工具庫) |
| [密鑰與固定指令](#密鑰與固定指令) | [`handoffs.spec.ts`](specs/handoffs.spec.ts) | 17 | [使用者說明 → 密鑰與固定指令](../docs/user-guide.zh-TW.md#密鑰與固定指令)、[架構 → 密鑰與固定指令](../docs/architecture.zh-TW.md#密鑰與固定指令) |
| [長期記憶](#長期記憶) | [`memory.spec.ts`](specs/memory.spec.ts) | 7 | [使用指南 → 長期記憶](../docs/user-guide.zh-TW.md#長期記憶)、[架構 → 長期記憶](../docs/architecture.zh-TW.md#長期記憶) |
| 設定調校、注意力摘要與專案狀態帳本 | [`harness-improvements.spec.ts`](specs/harness-improvements.spec.ts) | 2 | [架構 → 長期記憶](../docs/architecture.zh-TW.md#長期記憶)、[架構 → 通知](../docs/architecture.zh-TW.md#通知) |
| [主動提議探索](#主動提議探索) | [`suggestions.spec.ts`](specs/suggestions.spec.ts) | 4 | [使用指南 → 主動提議探索](../docs/user-guide.zh-TW.md#主動提議探索)、[架構 → 主動提議探索](../docs/architecture.zh-TW.md#主動提議探索) |
| [實驗室主動助理](#實驗室主動助理) | [`labs-proactive.spec.ts`](specs/labs-proactive.spec.ts) | 2 | [使用指南 → 實驗室](../docs/user-guide.zh-TW.md)、[架構 → 實驗室](../docs/architecture.zh-TW.md) |
| [草稿中可用的 App](#草稿中可用的-app) | [`draft-apps.spec.ts`](specs/draft-apps.spec.ts) | 8 | [使用者說明 → 常用 App](../docs/user-guide.zh-TW.md#常用-app) |
| [App 設定與確認](#app-設定與確認) | [`app-confirmation.spec.ts`](specs/app-confirmation.spec.ts) | 12 | [使用者說明 → 常用 App](../docs/user-guide.zh-TW.md#常用-app) |
| [聊天中的 App 存取權](#聊天中的-app-存取權) | [`app-lifecycle.spec.ts`](specs/app-lifecycle.spec.ts) | 7 | [使用者說明 → 常用 App](../docs/user-guide.zh-TW.md#常用-app) |
| [接手瀏覽器](#接手瀏覽器) | [`handover.spec.ts`](specs/handover.spec.ts) | 4 | [使用者說明 → Harness Relay 的工具](../docs/user-guide.zh-TW.md#harness-relay-的工具瀏覽器郵件與行事曆)、[架構 → Harness Relay 自己的工具](../docs/architecture.zh-TW.md#工具庫) |
| [對話的電腦](#對話的電腦) | [`computer.spec.ts`](specs/computer.spec.ts) | 7 | [使用者說明 → 對話的電腦](../docs/user-guide.zh-TW.md#對話的電腦cua)、[架構 → 對話的電腦](../docs/architecture.zh-TW.md#對話的電腦) |
| [用 OAuth 登入的帳號](#用-oauth-登入的帳號) | [`oauth.spec.ts`](specs/oauth.spec.ts) | 13 | [使用者說明 → Harness Relay 的工具](../docs/user-guide.zh-TW.md#harness-relay-的工具瀏覽器郵件與行事曆)、[提案 → OAuth](../docs/proposals/oauth.zh-TW.md) |
| [簡化的常用 App 快速連結](#簡化的常用-app-快速連結) | [`simplified-auth.spec.ts`](specs/simplified-auth.spec.ts) | 5 | [使用者說明 → 常用 App](../docs/user-guide.zh-TW.md#常用-app)、[架構 → 用 OAuth 登入的帳號](../docs/architecture.zh-TW.md#用-oauth-登入的帳號) |
| [直接連結 Microsoft Teams](#直接連結-microsoft-teams) | [`teams.spec.ts`](specs/teams.spec.ts) | 3 | [使用者說明 → 連結 Microsoft Teams](../docs/user-guide.zh-TW.md#連結-microsoft-teams-並發送訊息) |
| [需要登入的 MCP 伺服器](#需要登入的-mcp-伺服器) | [`mcp-oauth.spec.ts`](specs/mcp-oauth.spec.ts) | 5 | [使用者說明 → 工具庫](../docs/user-guide.zh-TW.md#工具庫mcp-伺服器skill-與記憶)、[架構 → 自己登入的 MCP 伺服器](../docs/architecture.zh-TW.md#自己登入的-mcp-伺服器) |
| [修改對話的歷史](#修改對話的歷史) | [`history.spec.ts`](specs/history.spec.ts) | 4 | [使用者說明 → 複製、編輯與重試](../docs/user-guide.zh-TW.md#複製編輯與重試)、[分支對話](../docs/user-guide.zh-TW.md#分支對話) |
| [複製與分享](#複製與分享) | [`share.spec.ts`](specs/share.spec.ts) | 26 | [使用者說明 → 分享對話](../docs/user-guide.zh-TW.md#分享對話)、[架構 → 分享對話](../docs/architecture.zh-TW.md#分享對話) |
| [專案](#專案) | [`task-groups.spec.ts`](specs/task-groups.spec.ts), [`project-goal.spec.ts`](specs/project-goal.spec.ts), [`project-adjustments.spec.ts`](specs/project-adjustments.spec.ts), [`task-review.spec.ts`](specs/task-review.spec.ts), [`project-discovery.spec.ts`](specs/project-discovery.spec.ts), [`project-ask.spec.ts`](specs/project-ask.spec.ts), [`project-share.spec.ts`](specs/project-share.spec.ts), [`cross-project.spec.ts`](specs/cross-project.spec.ts) | 81 | [使用者說明 → 專案](../docs/user-guide.zh-TW.md#專案)、[架構 → 專案](../docs/architecture.zh-TW.md#專案) |
| [側邊欄](#側邊欄) | [`sidebar.spec.ts`](specs/sidebar.spec.ts), [`workspace-ask.spec.ts`](specs/workspace-ask.spec.ts) | 25 | [使用者說明 → 群組](../docs/user-guide.zh-TW.md#群組)、[釘選的對話](../docs/user-guide.zh-TW.md#釘選的對話)、[搜尋](../docs/user-guide.zh-TW.md#搜尋)、[快速問首席成員](../docs/user-guide.zh-TW.md#快速問首席成員)、[在 GitHub 給 Harness Relay 一顆星星](../docs/user-guide.zh-TW.md#在-github-給-harness-relay-一顆星星) |
| [首席 agent 在團隊之外的協助](#首席-agent-在團隊之外的協助) | [`lead-drafts.spec.ts`](specs/lead-drafts.spec.ts) | 8 | [使用者說明 → 範本](../docs/user-guide.zh-TW.md#範本)、[團隊檢查](../docs/user-guide.zh-TW.md#團隊檢查)、[自動任務](../docs/user-guide.zh-TW.md#自動任務)、[群組](../docs/user-guide.zh-TW.md#群組)、[架構 → 自動組隊](../docs/architecture.zh-TW.md#自動組隊) |
| [自動任務](#自動任務) | [`schedule.spec.ts`](specs/schedule.spec.ts) | 13 | [使用者說明 → 自動任務](../docs/user-guide.zh-TW.md#自動任務)、[架構 → 排程](../docs/architecture.zh-TW.md#排程) |
| [動作安全護欄、集中簽核與外部事件通道](#動作安全護欄集中簽核與外部事件通道) | [`workspace-ops.spec.ts`](specs/workspace-ops.spec.ts) | 1 | [使用者說明 → 動作安全護欄](../docs/user-guide.zh-TW.md#動作安全護欄)、[架構 → 核准](../docs/architecture.zh-TW.md#核准) |
| [設定](#設定) | [`settings.spec.ts`](specs/settings.spec.ts) | 28 | [使用者說明 → 登入](../docs/user-guide.zh-TW.md#登入)、[實驗室](../docs/user-guide.zh-TW.md#實驗室)、[首席 agent](../docs/user-guide.zh-TW.md#首席成員)、[開源 agent → 模型來源](../docs/open-agents.zh-TW.md#模型來源) |
| [暫停與恢復成員](#暫停與恢復成員) | [`member-pause.spec.ts`](specs/member-pause.spec.ts) | 2 | [使用者說明 → 暫停與恢復成員](../docs/user-guide.zh-TW.md#暫停與恢復成員)、[架構 → Provider](../docs/architecture.zh-TW.md#provider狀態登入與模型) |
| [開源成員模型連線乾跑測試](#開源成員模型連線乾跑測試) | [`open-dry-run.spec.ts`](specs/open-dry-run.spec.ts) | 4 | [使用者說明 → 模型連線](../docs/user-guide.zh-TW.md#模型連線)、[開源 agent → 模型來源](../docs/open-agents.zh-TW.md#模型來源) |
| [自訂 ACP harness](#自訂-acp-harness) | [`custom-acp.spec.ts`](specs/custom-acp.spec.ts) | 6 | [使用者說明 → 自訂 ACP harness](../docs/user-guide.zh-TW.md#自訂-acp-harness)、[開源 agent → 自訂 ACP harness](../docs/open-agents.zh-TW.md#自訂-acp-harness) |
| [本機 Ollama](#本機-ollama) | [`ollama.spec.ts`](specs/ollama.spec.ts) | 2 | [使用者說明 → 模型連線](../docs/user-guide.zh-TW.md#模型連線)、[開源 agent → 模型來源](../docs/open-agents.zh-TW.md#模型來源) |
| [搜尋設定](#搜尋設定) | [`settings-search.spec.ts`](specs/settings-search.spec.ts) | 4 | [使用者說明 → 搜尋設定](../docs/user-guide.zh-TW.md#搜尋設定) |
| [安裝 CLI](#安裝-cli) | [`install.spec.ts`](specs/install.spec.ts) | 5 | [使用者說明 → 從設定頁安裝 CLI](../docs/user-guide.zh-TW.md#從設定頁安裝-cli)、[架構 → 從設定頁安裝 CLI](../docs/architecture.zh-TW.md#從設定頁安裝-cli) |
| [安裝 Git](#安裝-git) | [`git-install.spec.ts`](specs/git-install.spec.ts) | 3 | [使用者說明 → 對話設定](../docs/user-guide.zh-TW.md#對話規則) |
| [沙箱需要的元件](#沙箱需要的元件) | [`sandbox-setup.spec.ts`](specs/sandbox-setup.spec.ts) | 9 | [使用者說明 → 安裝沙箱需要的元件](../docs/user-guide.zh-TW.md#安裝沙箱需要的元件)、[各平台的 OS 沙箱 → 由 Harness Relay 安裝它們需要的東西](../docs/sandboxing.zh-TW.md#由-harness-relay-安裝它們需要的東西) |
| [在 Windows 上是腳本的 CLI](#在-windows-上是腳本的-cli) | [`windows.spec.ts`](specs/windows.spec.ts) | 5 | [架構 → CLI 轉接器](../docs/architecture.zh-TW.md#cli-轉接器) |
| [帳號](#帳號) | [`accounts.spec.ts`](specs/accounts.spec.ts) | 32 | [使用者說明 → 多個帳號](../docs/user-guide.zh-TW.md#多個帳號)、[API key](../docs/user-guide.zh-TW.md#api-key選用)、[架構 → 帳號](../docs/architecture.zh-TW.md#帳號) |
| [伺服器環境變數裡的金鑰](#伺服器環境變數裡的金鑰) | [`agent-env.spec.ts`](specs/agent-env.spec.ts) | 3 | [使用者說明 → 環境變數](../docs/user-guide.zh-TW.md#環境變數)、[架構 → 安全性](../docs/architecture.zh-TW.md#安全性) |
| [方案用量](#方案用量) | [`usage.spec.ts`](specs/usage.spec.ts) | 9 | [使用者說明 → 方案用量](../docs/user-guide.zh-TW.md#方案用量)、[架構 → Provider](../docs/architecture.zh-TW.md#provider狀態登入與模型) |
| [各 CLI 自己載入的內容，以及 Grok 的信任](#各-cli-自己載入的內容以及-grok-的信任) | [`native.spec.ts`](specs/native.spec.ts) | 7 | [使用者說明 → 各 CLI 自己載入的內容](../docs/user-guide.zh-TW.md#各-cli-自己載入的內容)、[Subagent 與 workflow](../docs/user-guide.zh-TW.md#subagent-與-workflow)、[架構 → 各 CLI 自己載入的內容](../docs/architecture.zh-TW.md#各-cli-自己載入的內容) |
| [成員的工作紀錄與 AgentsView](#成員的工作紀錄與-agentsview) | [`sessions.spec.ts`](specs/sessions.spec.ts) | 10 | [使用者說明 → 成員的工作紀錄](../docs/user-guide.zh-TW.md#成員的工作紀錄各-cli-自己的資料夾與-agentsview)、[架構 → Agent 的家目錄與 AgentsView](../docs/architecture.zh-TW.md#agent-的家目錄與-agentsview) |
| [語音輸入的安裝](#語音輸入的安裝) | [`voice.spec.ts`](specs/voice.spec.ts) | 5 | [使用者說明 → 語音輸入](../docs/user-guide.zh-TW.md#語音輸入)、[架構 → 語音輸入](../docs/architecture.zh-TW.md#語音輸入) |
| [整理會議筆記與上傳逐字稿](#整理會議筆記與上傳逐字稿) | [`meetings.spec.ts`](specs/meetings.spec.ts) | 7 | [使用者說明 → 會議筆記](../docs/user-guide.zh-TW.md#會議筆記)、[架構 → 會議筆記](../docs/architecture.zh-TW.md#會議筆記) |
| [回報問題](#回報問題) | [`report.spec.ts`](specs/report.spec.ts) | 9 | [使用者說明 → 回報問題](../docs/user-guide.zh-TW.md#回報問題)、[架構 → 回報問題](../docs/architecture.zh-TW.md#回報問題) |
| [使用導覽與主題](#使用導覽與主題) | [`appearance.spec.ts`](specs/appearance.spec.ts) | 14 | [使用者說明 → 介面語言與使用導覽](../docs/user-guide.zh-TW.md#介面語言與使用導覽) |
| [成員卡通角色圖案](#成員卡通角色圖案) | [`avatars.spec.ts`](specs/avatars.spec.ts) | 6 | [使用者說明 → 成員卡通角色圖案](../docs/user-guide.zh-TW.md#成員卡通角色圖案)、[架構 → 成員卡通角色與動態著裝](../docs/architecture.zh-TW.md#成員卡通角色與動態著裝) |
| [Agent 虛擬辦公室](#agent-虛擬辦公室) | [`virtual-office.spec.ts`](specs/virtual-office.spec.ts) | 5 | [架構 → Agent 虛擬辦公室](../docs/architecture.zh-TW.md#agent-虛擬辦公室25d-手繪等距工作室)、[官網文件 → 虛擬辦公室](../site/zh-TW/docs/avatars/index.html) |
| [通知與提示音](#通知與提示音) | [`notifications.spec.ts`](specs/notifications.spec.ts) | 10 | [使用者說明 → 通知與提示音](../docs/user-guide.zh-TW.md#通知與提示音)、[通知收件匣](../docs/user-guide.zh-TW.md#通知收件匣)、[架構 → 通知](../docs/architecture.zh-TW.md#通知) |
| [環境變數設定的上限](#環境變數設定的上限) | [`limits.spec.ts`](specs/limits.spec.ts) | 6 | [開發者說明 → 環境變數](../docs/developer-guide.zh-TW.md#環境變數) |
| [語言](#語言) | [`i18n.spec.ts`](specs/i18n.spec.ts) | 7 | [架構 → 語言](../docs/architecture.zh-TW.md#語言) |
| [外部 Bot](#外部-bot) | [`external-bots.spec.ts`](specs/external-bots.spec.ts) | 3 | [用手機連線 → 外部 Bot](../docs/remote-access.zh-TW.md#外部-botclaude-duetgrok-botopenai-dotmeta-muse) |
| [在手機上](#在手機上) | [`mobile.spec.ts`](specs/mobile.spec.ts) | 62 | [用手機連線](../docs/remote-access.zh-TW.md) |

測試以英文介面執行，所以下面括號裡附上測試實際操作的英文標籤。

## 文件目錄

以本機網站檔案驗證繁中工具頁的深層連結（連到頁面「進階」折疊裡的登入設定步驟時，折疊與目錄的「進階」分支都會打開）、手機鍵盤展開與返回、英文手機指南捲動時的小節標示，以及停用 JavaScript 後仍能經由目錄的「Advanced」分支展開並開啟 Google 設定步驟（關著的折疊由 Chromium 自己打開）。捲動時，原先自動展開的分支會收起，手機上的閱讀位置會保持穩定；關著的折疊裡的標題不會被標示：捲到頁尾時標示的是「遇到問題」。手動展開的分支和仍有鍵盤焦點的分支會保持開啟。手機與平板會檢查固定的單行目錄、跳到章節後的鍵盤焦點、長目錄內捲、切換搜尋及文件頁面，以及調整到桌面寬度。測試也會延後版面切換事件，確認只有即將隱藏的目錄控制項會移交焦點；搜尋與正文則維持原焦點。在 390、1024 和 1366 CSS 像素寬度，實際檢查文件選單從上排下緣展開，整列接收點擊，且鍵盤無法聚焦被蓋住的「本頁內容」。

首頁的 App 預覽：在中文頁按每個範例（整理會議筆記、比較三家報價、幫我寫週報）再送出，會打開一份 App 對話的副本：標題與問題、團隊進度列（每位成員都是**已完成**：Claude，或 Claude 與 Codex）、每位成員的回覆、它的檔案（本週會議摘要.pdf、報價比較.pdf、本週週報.md），以及等你決定的卡片（寄給 team@ 或 buy@example.com 的信，按鈕是確認寄出；發到 Slack 的訊息，按鈕是確認送出），標著**需要你決定**，輸入框上方有「還有 1 件事等你決定 ›」；點提醒會把焦點移到卡片，回應後卡片寫著**已送出**，提醒消失，回答對象那一行回來；自己打的問題會得到一則說明這是預覽的回覆，沒有卡片。英文頁在減少動態效果時，三家報價的對話立刻出現，按 **Not now** 後顯示 *Kept on this computer* 與 *The whole team answers next*。

三個範例在首頁與「第一次對話」說明頁都排成一行，中英文、在 320、390、820 和 1280px 都一樣，頁面不會橫向捲動；820px 起放得下，更窄時放不下的那一行在自己裡面橫向捲動。

[收合的本頁內容](../docs/media/docs-contents-phone-zh-TW.webp) · [展開的本頁內容](../docs/media/docs-contents-open-phone-zh-TW.webp) · [文件選單蓋住本頁內容](../docs/media/docs-pages-over-contents-phone-zh-TW.webp)

## 登入

[`signin.spec.ts`](specs/signin.spec.ts)：還沒登入的瀏覽器（`signIn: false`）。最後四個也在介面的開發版 build 中執行（React 的 StrictMode 會把每個 effect 跑兩次），由 `global-setup.ts` 在一般的 build 旁邊建置。

| 情境 | 檢查的內容 |
| --- | --- |
| 還沒登入的瀏覽器看到登入頁，輸入代碼後登入 | 顯示登入頁（**在這台裝置繼續**，Continue on this device）與三個編號步驟，API 回應 401；錯誤的代碼會說連結已經用過或過期了，以及怎麼取得新的，不出現 token、session 這類字；把整個登入連結貼進**貼上連結或代碼**，會用它的代碼打開 app 的首頁，重新載入後仍保持登入。 |
| 登入連結只能用一次 | `/#code=…` 會登入，代碼也會從網址列消失；另一個頁面開同一個連結時說它已經用過或過期了。 |
| 在已顯示登入頁的分頁打開連結就會登入 | 分頁從登入頁進入 app。 |
| 用代碼登入後又被登出時，不再顯示連結的錯誤 | 再次登出後，登入頁沒有過時的錯誤。 |
| 在已登入的分頁打開登入連結，帶舊金鑰還在路上的請求不會讓它登出 | 這些請求的「已登出」回應與登入的回應同時到達，頁面一次也不會登出。 |
| 顯示登入頁的分頁跟著同一個瀏覽器的另一個分頁登入 | 不需要自己的代碼就進入 app。 |
| 在另一個分頁打開登入連結，所有分頁都保持登入 | 第一個分頁即使有請求還在路上，也留在 app 裡。 |
| 還在做第一次檢查的分頁跟著別的分頁登入 | 它的第一個回答那時已過時，仍會登入。 |
| 登入沒有回應時，30 秒後放棄並顯示訊息 | 把頁面的時鐘往前調，登入頁說連不上電腦上的 Harness Relay，**繼續**（Continue）可以再按。 |
| 瀏覽器在設定中自己登出 | **設定 → 進階 → 已登入的瀏覽器**列出「this browser」；按**登出**（Sign out）後回到登入頁。 |
| 開發版 build：登入連結第一次載入就進入 app，只問一次是否已登入 | StrictMode 第二次執行 effect 時不會再問，也不會弄丟代碼。 |
| 開發版 build：在已登入的分頁或另一個分頁打開連結 | 同上，在 StrictMode 下。 |
| 開發版 build：無效的連結在第一次載入時顯示錯誤 | 錯誤顯示在登入頁上。 |

## 首頁

[`home.spec.ts`](specs/home.spec.ts)

| 情境 | 檢查的內容 |
| --- | --- |
| 新對話與新自動任務的固定操作區（兩個案例） | 長說明在文字框內捲動。內容少時外框隨內容縮短，送出按鈕固定在框內底部（新自動任務是**下一步**，最後一步是**建立**）。有無捲動箭頭時，按鈕列的上下留白都相等。組隊選項與首席審閱隨表單捲動，收在**更多設定**，打開前是收合的（新自動任務的在最後一步），點箭頭會往下捲。最後一個欄位完全可見時箭頭隱藏，包含下方只剩留白的情況，偏好減少動態效果時箭頭靜止，並在圓框內水平垂直置中。 |
| 新對話與新自動任務預設「替我核准」，預設資料夾不能修改時為唯讀 | 預設資料夾是測試伺服器的專案資料夾時，新對話的**更多設定**那一行與新自動任務最後一步的那一行都寫著 **Approve for me**；預設資料夾改成家目錄（那裡的設定決定成員怎麼執行）時，兩者都寫著 **Read-only**。每次都在新的視窗裡，不帶前一次的草稿。 |
| 更多設定：先是團隊怎麼開始與首席審閱，再來是軟預算上限，最後是團隊檢查，沒有標題欄也沒有團隊範本；那一行寫著首席成員審不審閱與軟預算上限 | 新對話與新自動任務的最後一步，各在新的視窗裡：**更多設定**那一行在團隊怎麼開始之後寫著 **No lead review**；展開後依序是組隊確認與首席審閱、**Soft budget limit**、**Advanced settings**（團隊檢查），沒有團隊範本、上方沒有分隔線（沒有上框線），也沒有標題欄；軟預算上限與團隊檢查之間維持均勻間距；勾選首席審閱後，那一行最後改為 **Lead member reviews**，輸入軟預算上限後摘要行會即時附上該上限值。 |
| 從收合側欄的首頁提出第一個問題 | 提問框寫著*What would you like the team to do?*，空白時下方有三個範例，每個都不需要使用者的檔案或帳號就能做完（**Plan a Tokyo trip**、**Make a focus timer**、**Explain compound interest**）：點一個會把完整的問題放進框裡並聚焦。資料夾、檔案權限、組隊確認、審閱、軟預算上限與檢查收在**更多設定**（More settings），預設收合，那一行寫著權限、資料夾名稱、團隊怎麼開始，以及首席成員審不審閱。問題尚未填寫、只有空白或清除後，即使有附檔也不能送出。瀏覽器裡第一次的新對話會直接開始回答。在手機版可從問題欄位用 Tab 移到下方第一個按鈕「常用 App」，按 Enter 展開選擇器。勾選與取消勾選會更新隨提問送出的 App 名單，從管理連線返回後，問題、附件與 App 選項仍在，也尚未建立對話或變更任何助理權限。前往首席 agent 設定也會保留資料夾、權限與組隊確認方式，對話以問題為名。問題和附件一起送出一次，首頁能回到待確認團隊，下一個對話反映記住的確認偏好。 |
| 新對話與新自動任務的建立請求較慢時（各測一次） | 從設定返回後，失敗訊息、草稿與審閱選擇都保留（新自動任務回到摘要，上面寫著訊息）。重試成功時仍停留在設定，在手機寬度也能從該頁直接開啟剛建立的對話或自動任務、取得一次性 webhook 權杖。 |
| app 打開時是首頁，點 logo 與名稱會回到首頁 | 首頁顯示 logo 與下面的標語；從新對話頁和對話中點側邊欄的 logo 與 **Harness Relay**（在首頁時標為目前的頁面），都會回到首頁（`#/`）。 |
| logo 每次進入首頁播放一次動畫，只動 transform 與 opacity，減少動態效果時不播放 | logo 的圓點、轉圈與標語都有一段播放時間（而不是像沒寫名稱的 `animation` 簡寫被壓縮成 `none` 那樣完全不播），只播一次，只改變 `transform` 與 `opacity`；播完會自己結束，再次打開首頁時會重播；開啟減少動態效果時完全沒有動畫。 |
| 載入不了的頁面部分：頁面為它重新載入一次，之後說明原因；說明可以關閉，「重新載入」會把它找回來 | 回報對話框的檔案不見時（404，就像頁面在更新前就開著），點 **回報問題** 會讓頁面重新載入一次；一分鐘內再點一次，會顯示說明而不是一片空白：按 **關閉** 會關掉它，按 **重新載入** 會重新載入頁面，之後對話框就能打開。每個頁面在開始時就計數，不會漏算。 |
| 載入了卻畫不出來的頁面部分會這樣說明，而不是說無法載入，頁面也不會重新載入 | 回報對話框在繪製時拋出錯誤時，點 **回報問題** 會顯示它出了問題的說明（而不是無法載入），頁面不會重新載入，按 **關閉** 會關掉說明。 |
| 載入不了的圖會顯示原始碼，頁面不會為它重新載入 | Mermaid 的檔案不見時，有圖的回覆（`e2e:mermaid`）會顯示圖的原始碼並說無法畫出；頁面不會像上面那些部分一樣重新載入。 |
| 桌面 app 自己的視窗裡，新版本以對話框共用的框架提示 | — | 用 Electron 的 user agent，`/api/update` 提供 2026.11.29 時，**新版本已經推出**（A new version is out）會打開並寫出版本：標題在左上，**稍後**（Later）在左，**團隊工作完就更新**（Update once the team is done）在右並取得焦點。 |

## 新對話與首席 agent 的團隊

[`chat.spec.ts`](specs/chat.spec.ts)：從新對話頁開始的對話，首席 agent 會為每個問題組隊。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 首席 agent 提議團隊，確認後團隊回答 | Claude Code | 從新對話送出問題會直接看到團隊卡片，列出團隊、理由與成員；按**確認團隊**（Confirm team）後，回答帶著它的 CLI 標籤；對話以第一個問題列在側邊欄，回答存成已完成。 |
| 首席 agent 組隊時，卡片顯示首頁的 logo，轉一圈後停半秒再轉下一圈，不停地轉；減少動態效果時則靜止不動 | Claude Code | 首席 agent 慢慢組隊時（`e2e:slowplan`），寫著它正在組隊的卡片會顯示首頁的 logo：三個圓點先旋轉著聚合一次（`logo-join-*`、`logo-orbit`），之後不停地轉（`logo-turn`，執行中）：每 1.9 秒轉 1.4 秒，從第一圈轉完半秒後開始，全部只改變 `transform` 與 `opacity`，而且沒有任何元素同時有兩個 `transform` 動畫（那樣 Chrome 兩個都不會交給 compositor）。把它的動畫暫停並跳到各個時間點，logo 在 0.3、2.2、4.1 秒時正在轉，在 1.5、1.8、3.4、3.7 秒時靜止；靜止時大小是 18px，也就是設計完成後卡片上 Logo 的大小，每個圓點都在 Logo 畫它那個圓的位置。按 **■ 停止**後，卡片顯示已中斷，logo 不見了，也沒有任何動畫，✦ 佔著 logo 原本的位置（文字不會移動），已展開的進度也維持展開；減少動態效果並使用強制色彩時，下一次組隊的卡片顯示靜止的 logo，三個圓點保持各自的顏色。 |
| 不詢問直接採用首席 agent 組的團隊 | Claude Code | 團隊不必等待就回答；回答之後卡片收合成一行（*Answered: @Claude · View team*），把畫面讓給答案；按 **View team**（查看團隊）展開，寫著**已直接採用**（Used without asking）與成員，按 **Hide**（收合）再收起來。 |
| 還在載入的東西顯示旋轉的標誌，不顯示文字 | — | 通知被擋住時，通知匣顯示 app 的旋轉標誌，是螢幕閱讀器讀作 *Loading…* 的狀態，畫面上沒有 *Loading* 字樣；通知送到後改顯示它的空白說明。 |
| 使用者確認的團隊立刻收合 | Claude Code | 等**確認團隊**（Confirm team）時卡片保持展開；確認後收合成一行（*Team confirmed: @Claude · View team*，接著 *Answering: @Claude*），按 **View team**（查看團隊）展開（*Team confirmed*），按 **Hide**（收合）再收起來。 |
| 問題用量明細貼在它的問題下方（2 個情境：桌面、手機寬度） | Claude Code | 團隊回答後，**Question usage**（問題用量明細）離問題 8px、離團隊卡片 12px，在 1280px（訊息間距 26px）和 390px（間距 22px）都一樣。 |
| 新對話的範例膠囊在任何寬度都排成一行（2 個情境：英文、中文） | — | 在 320、390、820 和 1280px，三個膠囊都在同一行；820px 起放得下，手機寬度時可能放不下（看系統的字型），這時在那一行裡橫向捲動。 |
| 首席 agent 為下一題組隊時，輸入框上方不顯示由誰回答，「還在處理」那行和輸入框對齊 | Claude Code | 一位成員單獨回答後（*@Claude answers next*），用 `e2e:slowplan=30` 再問全隊：組隊期間輸入框說明訊息會和問題一起交給團隊，不顯示由誰回答；十秒後（頁面的時鐘往前撥），*Still working on it…* 從輸入框的左緣開始。 |
| 所有 CLI 組成的團隊依序回答 | 兩個團隊 | 每位成員帶著自己 CLI 的標籤回答，依圓桌順序：Claude Code、Codex、Grok；Antigravity、Copilot、Muse Code；以及 OpenCode、Goose、Cline、OpenHands、Pi（團隊裡有在這裡只能以完全存取執行的 CLI 時，對話以完全存取執行）。首席 agent 為新問題組的團隊最多五位成員，所以有登入的六個分成三人與三人的兩個團隊，各在自己的對話中回答。 |
| 追問時再組一次團隊 | Claude Code、Codex | 第二個問題改問全隊（**Ask the whole team**，成員單獨回答過時 `askAndConfirm()` 會這樣做），有自己的團隊，只有那位成員回答。 |
| 下一次設計重新查詢額度 | Claude Code、Codex | Claude Code 回答第一個問題。它的額度用完後，第二次組隊不提供它作為候選，首席 agent 仍選到它時也會用 Codex 取代。 |
| 指定的首席 agent 無法使用 | Claude Code | 卡片先列出這次採用的預設團隊，再說明首席 agent 的五小時額度已用盡，並顯示回報的重設時間。重新載入後仍看得到。 |
| 沒有可用的模型 | Claude Code、Codex、Grok | 三個 CLI 的額度都用完時，失敗卡片標明無法使用的首席 agent，並說明直接採用為何無法啟動團隊。 |
| 可展開的團隊設計進度 | Claude Code | 在設計卡片裡展開標題正下方的進度（設計完成後也是：卡片標題、進度，再來才是團隊），模型實測完成後仍在同一卡片內維持展開。團隊回答前，模型只收到固定測試提示。 |
| 完全存取團隊確認後才實測 | Claude Code | 等待確認時沒有用完全存取實測。確認後才實測並啟動團隊。 |
| 模型實測全數失敗 | Claude Code | 直接採用會顯示實測失敗，且不會啟動團隊。 |
| 離線時，對話說明連不上 Harness Relay，保留草稿並自動重新連線 | Claude Code | 瀏覽器離線時，一條中性色的橫幅寫著「Can't reach Harness Relay on this computer. Your draft is still here.」與**Reconnecting**，左邊的點是琥珀色（沒有卡片在等）；打到一半的草稿留著，恢復連線後橫幅自己消失，草稿仍在。 |

## 範本

[`templates.spec.ts`](specs/templates.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 團隊範本只在設定 → 團隊管理（不出現在新對話與新自動任務），可儲存與刪除，且自動任務草稿會保留 | — | 新對話與新自動任務的**更多設定**都不顯示團隊範本。打開**設定 → 團隊**（`#/settings/teams`）會在**團隊範本**卡片直接列出內建與自訂範本；另存一份（「Triage crew」）會出現在卡片中，刪除後隨即移除。回到新自動任務仍會先提供未完成草稿（**1 unfinished draft**），按 **Continue** 回到摘要（平日），任務內容和目標都還在。 |
| 列出內建範本，打開其中一個可看到成員 | — | 「三方辯論」（Three-way debate）標為內建，對話框直接打開在摘要（**Confirm this team**），那一句話寫出 Proposer、Pragmatist 與 Skeptic。 |
| 新範本只放這裡已安裝 CLI 的成員，在各 CLI 狀態還沒到時打開也一樣，狀態到之前選的範例也會把角色給它們 | — | 重新載入後擋住 `/api/providers`，**＋ 新增範本**打開在 **What should this team do together?**；按 **Next** 後沒有成員；狀態到了之後，Claude Code、Codex 與 Grok（測試伺服器的）各一列，關閉時不會詢問。再擋一次，先選一個範例（它的兩個角色），按 **Next** 沒有成員；狀態到了之後，Claude Code 與 Codex 依序帶著範例的角色（以前團隊會一直是空的：選了範例算是改過，狀態的成員就不再替換；在狀態來得晚的 Windows 上看到）。 |
| 範本裡用了這裡沒安裝的 CLI 的成員改用已安裝的，會說明，也能照這樣儲存 | — | 沒有安裝 Grok 時：新範本第二步只有 Claude Code 與 Codex；「三方辯論」打開在摘要，第二步裡 Skeptic 改用 Claude Code（另外兩個 CLI 都已用到），對話框列出 Skeptic 被改過，雖然沒有其他修改，**另存成我的範本**（Save as my template）也可以按。 |
| 範本的成員一列一位：上移、下移（或 Alt + 方向鍵）調整順序，加入成員列出每個程式 | — | 內建接力範本的第二步（摘要上的 **Change**）列出 @Architect、@Builder、@Reviewer：第一位不能上移，最後一位不能下移；**Move down @Architect** 把它移到第二，焦點留在那個按鈕上，Alt + ↑ 再移回去。**Detailed settings @Builder** 打開它的名稱；**＋ Add a member** 列出十一個 CLI，加入一位 Codex 的成員，它的設定隨即打開；再把 @Architect 往下移一次，摘要依列的順序寫出四位成員，@Architect 排第二，**另存成我的範本**可以按。 |
| 有修改就關閉的範本會留成草稿，範本庫提供繼續填寫或放棄 | — | 在**設定 → 團隊 → ＋ 新增範本**按 **Write, then check**，會填好說明，並把職責交給兩位成員，它們的列上看得到；摘要寫著 *First @Claude (Write a first draft), then @Codex (Check the content and the details).* 命名為「Draft pair」後按 Esc 關閉，不會詢問：**團隊範本**顯示 **1 unfinished draft**，卡片寫出名稱和第 3 步；**Continue** 帶回名稱。打開另一個範本會先問 *Discard this unfinished draft? It cannot be undone.*：拒絕時什麼都不會打開，草稿還在。繼續並按 **Create** 建立後，「Draft pair」成為範本，草稿也消失。 |
| 首席 agent 直接使用範本 | Claude Code、Codex、Grok | 卡片寫著使用「三方辯論」；兩輪中每位成員先以自己的 CLI 回答，再 PASS（共六則回答）。 |
| 把首席 agent 設計的團隊存成範本 | Claude Code、Grok | **存成範本**（Save as template）預設帶入團隊的名稱，卡片顯示已儲存，**設定 → 團隊**也出現這個範本。 |

## 修改對話的團隊

[`team.spec.ts`](specs/team.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 請首席 agent 調整團隊，儲存後新成員回答 | Claude Code、Grok | 已有成員的空白對話會顯示團隊介紹。在**團隊設定 → 請首席成員調整**（Team settings → Ask the lead member）中，要求會交給首席 agent；它工作時（`e2e:slowrevise=2`），app 的載入標示排在它說的話前面，在同一行裡：14px，在文字之前並對齊文字的中線；之後抽屜顯示它加入的成員，按**儲存**後兩位成員都回答。 |
| 首席 agent 的回答無法解讀時，改用範本 | Claude Code | 卡片顯示改用的預設團隊，原始回應收在「技術細節」。確認到完成期間會顯示任務狀態，提出新問題後，舊卡片的即時狀態會消失。 |
| 拒絕為新問題提議的團隊 | Claude Code、Codex | 按**不採用，沿用目前的團隊**（No, keep the current team）：卡片顯示沒有採用，由目前的團隊回答，提議的成員不回答。 |
| agent 工作時（團隊回答中、首席 agent 審閱中）團隊設計卡片的「調整團隊」不能按，調整團隊後卡片顯示調整後的團隊 | Claude Code | 回覆緩慢串流時，卡片的**調整團隊**（Adjust team）是停用的，提示說明原因，審閱很慢時也一樣；按 **■ 停止**停止審閱後可以按。直接採用的卡片在團隊回答時收合，按 **View team** 展開。在它開啟的抽屜中為成員改名並儲存：卡片列出 **@Ada** 而不是 **@Claude**，寫著*你調整過這個團隊*（You adjusted this team），伺服器保存的設計（`adjustedAt`）與重新載入後的卡片（又收合，展開後）也是。 |
| 新增成員卡和旁邊的成員一樣高，下面還有 CLI 時底部有陰影，自己一列時列出所有 CLI，一張卡變高只撐高自己那一列 | — | 在**團隊設定**中（1280px 下兩欄），清單是名為**新增成員**（Add member）的群組：在一位成員旁邊時，那位成員保有自己的高度（隱藏新增成員卡再量一次比對），十一個 CLI 的清單可以捲動。瀏覽器支援捲動驅動動畫時，清單底部邊緣有陰影（那一條的截圖和拿掉陰影時不同），減少動態效果時也有，取得焦點的每個按鈕都停在它上方，捲到底後陰影消失。兩位成員時它自己一列，全部列出、不用捲動，也沒有陰影；硬讓它取用沒有給它的高度時（欄數算錯時就會這樣），它至少有 280px 高並可以捲動，不會變成空框。在第三位旁邊時那一位保有自己的高度，而第一列的角色框拉高後，第二列的卡片高度不變。 |

## 首席 agent 的審閱

[`review.spec.ts`](specs/review.spec.ts)：**團隊回答後，請首席成員審閱回覆**（Have the lead member review the team's replies）。假首席 agent 會把它讀到的第一則回覆開頭的幾個字標成風險，並建議一個給使用者、一個給團隊的下一步（`e2e:badreview`、`e2e:slowreview` 與 `e2e:reviewkind` 會改變這些）。新對話頁面每個新對話都不勾選這個勾選框，`startChat()` 只在測試要求時（`leadReview: true`）才勾選，其他 spec 就不會出現審閱。`startChat()` 也一定會選好團隊怎麼開始：除非測試要求（`autoConfirm: true`），都是等待確認，而瀏覽器裡第一次的新對話則會直接開始回答；自己在這個頁面開始對話的測試（`folders.spec.ts`、`i18n.spec.ts` 與 `schedule.spec.ts` 裡的）也會自己選。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 首席 agent 審閱團隊的回覆，把它引用的文字標在回覆中，給團隊的下一步可以放進輸入框 | Claude Code | 勾選後開始的新對話，回覆之後出現**首席成員的審閱**（Lead member's review）卡片：摘要、一個**風險**（Risk）及回覆的原文與說明，以及下一步（**你**，與附上**交給團隊**的**團隊**）。引用的文字標在回覆中（`CSS.highlights` 的 `review-risk` 裡有一個範圍），回覆標頭顯示 **⚑ 1 處注意**（1 to note）：點它跳到卡片（卡片會閃一下），點卡片上的 **@Claude** 跳到引用的那段話，那段話會在標記上短暫加強顯示（`review-focus`），焦點移到那則回覆。**交給團隊**（Ask the team）會把那一步的訊息放進輸入框；送出後團隊回答並再次被審閱，每則回覆各有一個標記範圍（第一則回覆不會重複標記）。首席 agent 拿到了編號的回覆；設定有保存，以勾選開始一個對話之後，新對話頁面又會是未勾選的。 也驗證問題用量明細含組隊、模型檢查、成員回合和審閱；重新載入後，點名追問只列成員回合與審閱。 |
| 對話沒要求就不審閱；在團隊設定開啟後，讀的是最新一個問題的回覆 | Claude Code | 透過 API 建立、沒開啟的對話沒有卡片；在**團隊設定**勾選並儲存後，下一次回答的卡片只讀了那次的回答（**讀了 1 則回覆**，Read 1 reply），第一個問題則作為背景放在首席 agent 的 prompt 中。 |
| 「停止」會停止它，讀不懂首席 agent 的回答時也會說明，「再審閱一次」會讓它再讀那些回覆 | Claude Code | 審閱很慢時，卡片顯示首席 agent 正在審閱，並有團隊設計卡片那個旋轉中的標誌（`.plan-logo.turning`），輸入框也這樣說明；**■ 停止**讓卡片顯示已中斷，標誌消失，原處換成 ✦。下一次回答的審閱會再讀那些回覆（prompt 中有被停止的那次審閱的問題，並編了兩則回覆），回答不是 JSON 時卡片會說明無法審閱，以及原因。這張結束對話的失敗卡片有**再審閱一次**（前面那張被停止的沒有按鈕）：只跑審閱，多一次讀同一個問題的審閱，在同一張卡片上，沒有新的使用者訊息。 |
| 審閱期間送出的訊息會停止審閱並立刻送出，下一次審閱從被停止的那次開始讀的地方讀起，團隊設定也能在審閱途中關閉它 | Claude Code | 審閱很慢時，輸入框的提示說明按 Enter 會停止審閱並立刻送出（Enter to stop the review and send it now），提示文字也說明送出訊息會停止審閱。這時按 ⌘/Ctrl+Enter 送出的訊息（這裡它和 Enter 一樣）不算使用者的停止（它的請求是 `interrupt: false`），讓卡片顯示已中斷，並立刻送出：佇列區從頭到尾都不會出現。它的回答有第二次審閱，同樣很慢，因為它從被停止的那次開始讀的地方讀起（prompt 中有第一個問題和新的訊息）。這段期間 **團隊設定** 會說明只改首席 agent 審閱或插話方式的話現在就能儲存（lead review and steering alone can be saved now）：**儲存**（Save）在取消勾選之前是停用的，之後就能儲存，那次審閱也隨之停止。之後兩張被停止的卡片都說明 *審閱已中斷。首席成員審閱目前已關閉…*（The review was stopped. Lead review is off now…），對話的審閱是關閉的、沒有等待中的訊息，也沒有多出 *已停止*（Stopped.）的說明。 |
| 審閱期間到期的排程訊息會在佇列區等審閱，「略過審閱並立即送出」會立刻送出它 | Claude Code | 對話裡有排程（透過 API 設定），審閱很慢時執行排程（`POST …/schedule/run`，和到期時一樣）：佇列區顯示 **1 則等待送出**（1 waiting）與 *首席成員審閱完回覆後送出*（Sent once the lead member has reviewed the replies）。**略過審閱並立即送出**（Skip the review and send now）送出時不算使用者的停止（`interrupt: false`），讓卡片顯示已中斷，佇列區消失，由團隊回答排程訊息。 |
| 團隊設計卡片上有勾選框，首席 agent 不會去動它：在卡片上勾選後，正在回答的問題與之後的問題都會被審閱 | Claude Code | 在以未勾選開始的新對話中，設計卡片顯示未勾選的勾選框與說明，首席 agent 組隊的 prompt 完全不提它。在卡片上勾選後對話就開啟審閱；確認團隊後，回答會被審閱。下一個問題改問全隊（**Ask the whole team**：Claude 單獨回答過）後，它的設計卡片上勾選框仍是勾選的（第一張卡片已經沒有勾選框），它的回答也會被審閱；在最新的卡片上取消勾選後，下一個回答就不審閱。 |
| 新自動任務頁的勾選框一開始是未勾選的，排程的對話照那裡的設定 | — | 在**新自動任務**，勾選框（在摘要的**更多設定**裡）一開始是未勾選的。勾選它並勾選**每次開新對話**（Start a new chat each time；它開的新對話會像複製其他設定一樣複製這個設定）後，**建立**（Create）開的對話有開啟審閱，它的**團隊設定**中勾選框是勾選的；再建立一次、讓（一開始又是未勾選的）勾選框保持未勾選，對話就是關閉的。 |
| 重點上的 @名稱 把它引用的文字帶到對話中間，即使在比視窗還高的回覆開頭 | Claude Code | 用 `e2e:long`（回覆多了四十段），卡片引用回覆開頭的幾個字，在畫面中的卡片上方很遠處；按它的 **@Claude** 會捲動對話，直到那段標記離中間不到 30px，並在標記上加強顯示（`review-focus`），對話停在那裡。 |
| 分享的對話保留審閱與它的標記，每個重點的 @名稱 連到它引用的文字，但不含 app 的按鈕與設計卡片的勾選框 | Claude Code | 直接採用的設計在回答後收合，按 **View team** 展開後有勾選框。分享頁面（假 `gh` 的 gist）有審閱的摘要、那一點與下一步；引用的文字在回覆中是 `<mark class="review-quote-mark risk">`，那一點的 **@Claude** 變成連結（`#quote-…`），指向它的 id。在 Harness Relay 的分享頁開啟（離線攔截），在它不執行腳本的框架裡捲到底後，點連結會把標記帶進畫面，成為框架的 `:target`（`about:srcdoc#quote-…`）並加上底線，分享頁本身的網址不變。沒有設計卡片的勾選框、**交給團隊**（Ask the team）、回覆的標籤，也沒有任何按鈕。 |
| 標出回覆中跨越清單項目的引用，用它類型的顏色 | Claude Code | 用 `e2e:markdown`、`e2e:reviewquote=list` 與 `e2e:reviewkind=decision`，卡片以**待你決定**（Your call）引用「first point second point」，`CSS.highlights` 中（`review-decision`）有一個範圍從第一個項目延伸到第二個（聊天畫面在區塊之間視為有空白）。在分享頁上它們是兩個標記，每個項目各一個、項目之間沒有，那一點的 **@Claude** 連到第一個。 |
| 標出回覆中跨越數學式的引用，每個數學式整個標出，在聊天室與分享頁都是 | Claude Code | 用 `e2e:math` 與 `e2e:reviewquote=math`，卡片照回覆原本的寫法引用 *rate is $r$ over \(n\) periods*：伺服器在回覆的 Markdown 裡找到它，聊天畫面在排版好的數學式的 TeX 裡找到。`CSS.highlights` 中（`review-risk`）有一個範圍從 *rate is* 延伸到 *periods*，中間的兩個數學式整個在範圍裡，後面第三個不在。在分享頁上，每一段文字與每個數學式外面各有一個標記，數學式的 MathML（含 TeX 註記）原封不動，任何數學式裡面都沒有標記。 |
| 針對回覆但沒有引用文字的重點會跳到回覆，在分享頁上它的 @名稱 連到回覆 | Claude Code | 用 `e2e:reviewquote=none`，那一點不引用任何文字：它的 **@Claude** 讓回覆閃一下並取得焦點，不加強顯示任何文字；在分享頁上它連到回覆（`#msg-…`），也沒有任何標記。 |
| 伺服器拒絕變更時，設計卡片的勾選框會恢復原狀並說明原因 | Claude Code | 變更被拒絕時（以替代的回應模擬），勾選框恢復為未勾選，錯誤列說明原因。 |
| 開啟決策模型時，問題用量明細顯示機率、通過/未過與目前閾值 | Claude Code | 在實驗室設定本機假 SystemOne 伺服器（門檻 `0.85`）後，第一題未過 `firstQuestion`（72% → `Not passed (threshold 85%)`，退回組隊規劃）而 `leadReview` 通過略過審閱（96%）；追問通過 `keepTeam`（93%，略過組隊規劃），重新載入後所有決策列皆保留且 token/費用欄顯示 `—`。每次略過的審閱都留下一張說明的卡片，只有結束對話的那張有**仍要審閱**（Review anyway）；按下後審閱會跑（同一張卡片變成已完成），問題用量在預篩那列之後多一列**首席審閱**（Lead review）。 |
| 中文、窄手機上的審閱卡片 | Claude Code | 在 320px、中文介面下，卡片有標題、類型（風險）、下一步、讀了幾則回覆與 **交給團隊**，頁面不會左右捲動。 |
| 中文：問題用量明細在開啟決策模型時顯示機率、通過/未過與目前閾值 | Claude Code | 在 `zh-TW` 介面搭配假 SystemOne 伺服器，驗證 `決策模型 · 首題分流 · 72% · 未過（閾值 85%）`（退回組隊規劃）與 `決策模型 · 沿用團隊 · 93% · 通過 · 沿用團隊（閾值 85%）`（略過組隊），並於重新載入後保留。 |

## 非技術友善溝通與白話輔助

[`accessible-tech.spec.ts`](specs/accessible-tech.spec.ts)：**技術說明程度**（設定 → 成員 → 首席成員、個別對話與專案覆蓋）、選取文字與等待提問／規劃草案的一鍵**白話解釋／白話解讀**，以及一般提問、互動選擇卡（`relay-ui`）與專案需求釐清列的一鍵**交給團隊決定**。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 設定 → 成員 → 首席成員 → 技術說明程度可搜尋、儲存並跨重載保留 | — | 在設定搜尋 `plain language` 可跳到首席成員的**技術說明程度**列，確認預設已選取**白話優先**，切換成**完整工程細節**並儲存後，重新載入頁面仍保持選取。 |
| 選取文字一鍵白話解釋、等待提問委派與 `relay-ui` 建議預設委派於各寬度正常運作 | Claude Code | 於 320px／390px／768px／1280px 驗證零橫向捲動且選取浮動列不裁切：反白文字顯示雙鍵浮動列（**追問 @Claude**｜**白話解釋**），點白話解釋即開啟私下側邊追問並自動送出、不寫入主對話；在等待提問卡（`e2e:ask`）點**交給團隊決定**或在互動決策卡（`e2e:uidecide`）點**交給團隊決定（採用建議）**，以建議預設恢復團隊進度。 |
| 專案需求釐清提供「技術細節交給團隊決定」，規劃草案顯示可折疊 `techDefaults` 與逐題一鍵白話解讀 | Claude Code | 建立專案時選擇專案專屬**白話優先**並保存於 `task.techDepth`，需求釐清列提供**技術細節交給團隊決定**，`PlanCard` 的 `techDefaults` 預設折疊（點擊可展開）且在 320px–1280px 零橫向捲動，點選待確認問題旁的**白話解讀**開啟唯讀「問專案」面板。 |

## AI 協作引導

[`coaching.spec.ts`](specs/coaching.spec.ts)：**AI 協作引導**（首頁四階段進度卡、功能導覽心法頁與即時實戰清單、新對話團隊工作法起手式與白話安全護欄、快速問首席成員協作健檢捷徑，以及設定 → 成員 → 首席成員開關）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| AI 協作引導：四階段進度卡、心法導覽、新對話工作法、設定開關、問首席健檢與多寬度檢查 | — | 首頁顯示 `0 / 4` 四階段進度卡且於 `320px`／`390px`／`768px`／`1280px` 零橫向溢位；點**Mindset guide**直接開啟功能導覽至**Work like an AI lead**並呈現四階段清單；點擊階段動作帶入結構化起手式並於新對話顯示四組團隊工作法（零溢位）；**快速問首席成員**內建個人協作健檢提問；於設定 → 首席成員關閉**Collaboration coaching**後，首頁進度卡與新對話工作法皆正確隱藏。 |
| 四項實戰習慣全部體驗過後，新對話自動隱藏四項團隊工作法 | Claude Code | 完成 3 / 4 項真實習慣（雙成員可編輯對話並寫入檔案）時，新對話仍顯示四項團隊工作法，而整頁重載且 `/api/coaching` 回傳 HTTP 500 時採預設隱藏（正常重載僅送出單次 `/api/coaching` 並恢復顯示）；完成第 4 項習慣（`POST /api/memory/notes` → `4 / 4`）後，功能導覽顯示 `4 / 4` 且點「試試團隊工作法」仍可在首頁按需展開並帶入新對話，同時自動隱藏首頁進度卡與新對話的四項團隊工作法（不論頁內導覽或整頁重載 `#/new`），保留經典範例膠囊並於 `320px`–`1280px` 維持零橫向溢位。 |
| 首次使用光影聚焦引導（未連接成員）：首頁加入成員 → 設定連接區塊 | — | 尚無可用成員時（`tour: true, spotlight: true`），首頁顯示光影聚焦遮罩（`Step 1 of 3`）、阻擋亮區外誤觸、於 `320px`／`390px`／`768px`／`1280px` 零橫向溢位，點選亮起的**Add your first member**後平順切換至設定連接成員聚焦步驟。 |
| 首次使用光影聚焦引導（成員就緒）：首頁試問一題 → 新對話 → 送出解鎖 | Claude Code | 有可用成員時（`tour: true, spotlight: true`），首頁聚焦**Try a question**（`Step 2 of 3`），點入後聚焦新對話卡片（`Step 3 of 3`）且於 `320px`–`1280px` 零橫向溢位，送出第一個問題後自動解除聚焦遮罩。 |

## 重點閱讀

[`focus.spec.ts`](specs/focus.spec.ts)：**重點閱讀**（Focus reading）是首席成員卡片的一項設定（預設開啟），把每則完成的回覆收合到答案的開頭，並在一輪結束後加上**本輪重點**；以及使用者回到對話時的提示。測試伺服器把它關掉（`RELAY_FOCUS_READING=off`，讓其他 spec 讀到完整的回覆）；這些測試的伺服器和新安裝時一樣，只有提示的那一個除外，因為提示在關閉時也有效。用 `e2e:tool` 與 `e2e:long`，回覆會有一次工具呼叫和另外四十段可以收合的內容。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 新安裝時就開啟：把完成的回覆收合到答案開頭、隱藏工具呼叫，「顯示完整回覆」可展開，首席成員卡片可以關掉再打開 | Claude Code | 對話標題列沒有開關。回覆收合：工具列隱藏，答案只顯示開頭最多 200px，其餘仍留在頁面中。**Show full reply**（`aria-expanded`）展開它，工具列也回來；**Key points only** 再收合。只有一位成員又沒有審閱時，不顯示本輪重點。在**設定 → 成員 → 首席成員**，**Focus reading** 列（*Fold replies to their conclusions and sum up each round*）的 **Open chats in focus reading** 是勾選的；取消勾選後，要按卡片的 **Save** 才生效。回到對話，回覆完整顯示、沒有按鈕，`localStorage` 記為 `off`；透過 `PUT /api/settings` 打開（像從另一個瀏覽器），重新載入後又收合。 |
| 短回覆沒有東西可收合；向使用者提問的回覆保持完整，並列在本輪重點的最前面 | Claude Code | 短回覆不收合，也沒有按鈕。一則提問的回覆（`e2e:ask`），帶工具呼叫和長答案，仍保持完整，工具列也看得到；本輪重點寫 **Needs you (1)**、*@Claude is asking you*，它的 **Go** 會從對話最上方把提問捲回畫面中。 |
| 本輪重點在首席審閱卡片上面，給出審閱摘要與每位成員的第一句話、列出標記的風險，審閱的引用會先展開收合的回覆 | Claude Code | 兩位成員、開著首席審閱：審閱的要點是一則**注意**（`e2e:reviewkind=note`），指向回覆開頭以外的文字（`e2e:reviewquote=list`），回覆仍收合；本輪重點的 **Review summary** 一段是審閱摘要（整張卡沒有「conclusion」，也沒有教人開啟審閱的小字），本輪重點緊接在結束對話的審閱卡片上面，沒有列出需要使用者處理的事，每位成員那一行是回覆的第一句話，在自己一行的成員名稱下面、從同一條左緣開始，成員之間至少隔 16px（比名稱和句子之間寬）；滑鼠懸停時句子加底線。**Read the review** 把審閱卡片捲進畫面；卡片的 **@Claude** 先展開收合的回覆，再標出那段文字（`review-focus`）。之後審閱標成**風險**的回覆保持完整，並連同說明列出。 |
| 沒有工具呼叫的收合回覆會跟著對話寬度重新截斷，重新載入後仍保有審閱的標示 | Claude Code | 兩位成員、開啟首席審閱，回覆的答案就是整則回覆（沒有工具呼叫，第一段很長）：收合時截在 `leadCut()` 依區塊排版算出的位置；從 1400px 縮到 480px 後，截在區塊新的結束處。審閱備註引用的字在重新載入前後、按 **Show full reply** 後都有標示（`CSS.highlights`）。「顯示完整回覆」出現在答案旁，不會重新掛載答案。 |
| 失敗的回覆保持完整並列出，收合回覆裡的卡片仍看得到 | Claude Code | 有一次工具呼叫、四十段與提議排程（`e2e:propose`）的回覆會收合，工具列隱藏，排程卡片仍看得到。失敗的回覆（`e2e:fail`）顯示錯誤、不收合，本輪重點列出 *@Claude could not finish its reply*。 |
| 回到對話時說明之後新增了什麼、標出上次看到的位置，讀過後就不再顯示 | Claude Code | 讀到底後，對話最新的回覆記在 `localStorage`（`relay:readUpTo`）。離開對話期間，透過 API 送出的訊息得到回答；回到對話時，提示寫 *Since you were last here, @Claude sent 1 reply.*，在提示條裡一行置中，**Read from there** 在文字後 8px、× 接在它後面，各自垂直置中；**Read from there**（先捲走）把 **Where you left off** 捲進畫面，提示隨即消失。再讀到底後重新載入，兩者都不會出現。 |
| 離開分頁期間有新回覆，回到分頁時也會提示，× 可關掉提示 | Claude Code | 讀到底後頁面轉到背景（`visibilityState` 為 hidden），新回覆進來：列表跟著捲動，但閱讀位置不動。回到前景時，提示寫 *Since you were last here, @Claude sent 1 reply.*，並標出上次看到的位置；閱讀位置移到最新回覆，按 **Dismiss this note**（×）提示就消失。 |
| 在手機上：提示的文字換行，「從那裡讀」在旁邊或下面，× 留在提示條的行尾，手指點得到 | Claude Code | Pixel 7 的觸控下各一個測試。兩個測試裡，× 都在提示條的行尾、不超出螢幕，在文字與「從那裡讀」的右邊、對它們垂直置中（× 以前會單獨掉到下一行，孤零零地在提示條中間），文字從提示條左緣開始、換成兩行以上。中文 390px（*你上次看到這裡之後，@Analyst 回覆了 1 則。*）：**從那裡讀** 與 × 和文字在同一行，各自垂直置中。英文 320px：按鈕旁放不下 10 個全形字寬，**Read from there** 排到文字下面、和文字同一條左緣，文字比它寬。**Read from there** 高 44px、× 44×44px，畫面不會左右捲動，點 × 提示就消失。 |
| 分享出去的對話預設將每位符合條件的成員回覆收合到重點，於該輪有本輪重點時一併帶出並省略 App 專用提示與語音按鈕 | Claude Code | 兩位成員、沒開首席審閱，包含分享前先在畫面上展開的長回覆、帶工具呼叫的短回覆（工具列被 `SHARE_DROP` 移除）、失敗回覆與正在等待使用者的長回覆（`e2e:ask`）：整段對話（最後一輪只有單一提問成員、無審閱）的分享頁不含本輪重點，兩則長回覆預設收合（`<= 200px`，顯示 **Show full reply**），短回覆、失敗與等待回覆保持完整無切換鈕，點擊可各自展開（**Key points only**）與再收合；即使在設定關閉重點閱讀後分享到第一輪第二位成員，仍預設收合並附上第一輪的 **This round at a glance**（附可點擊成員連結，無 `.focus-hint`、**Needs you** 或 **Listen**／**Spoken briefing** 按鈕）。 |
| 分享頁上被審閱標記的回覆保持完整、點審閱備註引用以零腳本自動展開收合回覆，且本輪重點位於尾端審閱卡上方並省略需要你處理與語音按鈕 | Claude Code | 第一輪帶首席審閱**注意**（`e2e:reviewquote=list`、`e2e:reviewkind=note`），第二輪帶**風險**標記。在分享檢視頁中，第一輪預設收合（`<= 200px`），點審閱卡片的 `@Claude` 連結透過 `:has(:target)` 自動展開回覆並捲動顯示 `<mark>` 引用；第二輪保持完整、沒有切換鈕；第二輪的 **This round at a glance** 卡片緊接在最後一張審閱卡片上方，含 **Review summary**、**Read the review** 連結與各成員連結，不含 **Needs you**、`.focus-hint` 與語音按鈕。 |
| 在觸控手機（繁體中文與深色 320px）：分享頁重點收合與本輪重點維持 44px 觸控高度、零橫向捲動，並省略開啟審閱提示與語音按鈕 | Claude Code | 於 390px（`zh-TW` 淺色觸控）與 320px／768px／1280px（`zh-TW` 深色），分享頁成員回覆預設顯示重點（**顯示完整回覆**，觸控高度 `>= 44px`、零橫向捲動）且點按可展開（**只看重點**）與再收合；**本輪重點**卡片一併分享出去並附可點擊的成員重點列（觸控高度 `>= 44px`），且已移除即時對話中顯示的「這一輪沒有首席成員審閱」提示與右上角 **聽重點**／**語音簡報** 按鈕。 |
| 在手機上：收合的回覆與本輪重點都不超出寬度，按鈕手指點得到 | Claude Code | 320px、Pixel 7 的觸控下，收合回覆的 **Show full reply** 與本輪重點的一行都有 44px 高，每位成員的名稱在句子上面、成員之間有間隔，畫面不會左右捲動，點過本輪重點的一行不會留下底線（觸控沒有懸停），點一下就展開回覆。 |
| 在手機上：一輪以首席成員的審閱結束時，停在本輪重點頂端，審閱在它下面，一輪結束時與打開對話時都一樣 | Claude Code | 320px、Pixel 7 的觸控、回覆很長時，一輪與審閱結束後，列表停在本輪重點頂端距列表頂端 16px 的地方（WebKit 的進位誤差容許 ±1），而不是最底部；**捲到最新的訊息**出現，按下會捲到底；重新載入後打開對話也一樣，而且停在那裡就算讀過這一輪：只記到提問為止時，打開對話會先出現「之後新增了什麼」的提示，列表停在它下方的本輪重點，再打開一次就沒有提示。 |
| 在手機上：從按鈕再審閱同一張卡片，審閱寫好後列表會再停到本輪重點 | Claude Code | 用一個每次都略過審閱的假決策模型，一輪以略過的卡片結束；按**仍要審閱**後，同一張卡片（同一個 id）寫出已完成的審閱，連同本輪重點比螢幕高，列表再次停在本輪重點頂端距列表頂端 16px 的地方（±1），而不是跟著捲到卡片底部。 |

## 團隊檢查

[`checks.spec.ts`](specs/checks.spec.ts)：**團隊檢查**（Team checks），團隊回答後由 Harness Relay 自己檢查，以及它的 hook，由 Harness Relay 在成員的呼叫前後執行。假 CLI 會寫入對話保護的檔案（`e2e:write=…`）；假 Claude Code 會像真的一樣，在它的指令（`e2e:approve`）和 Write 前後呼叫 `initialize` 註冊的 hook。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 團隊寫入受保護檔案時檢查未通過，擋住使用者這段時間寫的訊息，略過後才送出 | Claude Code | 在保護 `secret.txt`（透過 API 設定）的編輯對話裡，一則很慢的回覆寫入它，同時使用者再送出一則訊息。回覆後，**Team checks** 卡片顯示 **Failed**、**Protected paths**、「secret.txt added · in @Claude's turn」，以及不會撤銷任何修改；佇列說等待的訊息還沒送出，並提供 **Send anyway**。按 **Skip**（確認）後卡片標為已略過，佇列消失、訊息送出；卡片仍顯示 **Failed**，也不再有 **Skip**。 |
| 在團隊設定設定；檔案移除後重新檢查會通過，也能請成員修正 | Claude Code | 在**團隊設定**底部展開**進階設定**，打開在 **After each answer, what should be checked?**，還沒有規則；在**詳細設定**（Detailed settings）裡，每條規則的名稱都在輸入框上方，`../outside` 會被拒絕並說明原因，`*.key` 寫成句子 *After each answer, check that nothing in \*.key changed*。在 **When a check fails, who fixes it?**，預設選 **Ask the member who just answered to try again**；改選 **Ask me first** 後，**Confirm these rules** 上看得到，儲存後對話設定裡只有這條路徑。寫入 `deploy.key` 的回覆未通過；**Ask @Claude to fix it** 會把使用者的訊息傳給 @Claude，卡片顯示已請 @Claude 修正。把檔案移走後，**Check again** 會貼出第二張顯示 **Passed** 和 **Checked again** 的卡片。 |
| 團隊做的應用程式必須能在預覽中開啟，沒通過時自動交回團隊 | Claude Code | 在**團隊設定**的**進階設定**按 **The result must open**，加上 *After each answer, check that the app the team built opens in the preview*，第二步維持預設的 **Ask the member who just answered to try again**（對話的清單兩個都有）。假 CLI 寫出 `snake/main.py`：卡片上 **應用程式預覽** 未通過，指出 `snake` 和缺少的 Dockerfile，Relay 自動送出的訊息（「sent by Relay automatically, attempt 1 of 3」，標著 **Relay's fix 1/3**）讓 Claude 再發言一次；卡片說明已自動交回。那一輪沒改任何東西，所以不會再有新卡片。 |
| 團隊設定重新載入後保留新版規則 | — | 清單打開在摘要。另一個工作階段更新受保護路徑：重新載入的摘要寫出新路徑，在**詳細設定**修改 commit 格式並儲存會保留新版路徑。 |
| 記憶下方的 Hooks 與團隊檢查預設分別驗證、儲存 | — | 在**設定 → 工具 → 工具庫**中，**Hooks** 在**記憶**與**背景工作**之後（長期記憶屬於首席成員，在**設定 → 成員 → 首席成員**）；展開 **Hooks** 與**團隊檢查預設**才會顯示各自的編輯欄位；**團隊檢查預設**沒有自己的收合、也沒有 hook，欄位在第一步的**詳細設定**裡。兩區各自驗證資料夾與時限。收合團隊檢查並儲存 hook 後，再展開團隊檢查時，草稿指令及無效的資料夾仍在。儲存團隊檢查也會保留 hook 的草稿。重新載入可看到已儲存的值：團隊檢查打開在摘要，寫著沒過時交回剛剛回答的成員（預設），存下的清單有它的指令和 `autoFix`。在桌面與 320 px 寬的畫面上，移除按鈕都在 hook 卡片右上角。移除最後一個 hook 也會保留已儲存的指令。 |
| 團隊設定要求有效的 hook 資料夾和時限 | — | 在**詳細設定**裡，資料夾或時限無效時不可儲存。修正後，儲存按鈕重新啟用。 |
| 在團隊設定設的 hook 在成員的呼叫前後執行：「執行前」的 hook 拒絕指令，「執行後」的 hook 沒通過時交回給它 | Claude Code | 在完整權限的對話裡，**Team settings** 在**詳細設定**加上兩個 hook，第一步隨即寫成句子（*Before a member runs a command, run … first*、*After a member changes a file, run …*）：**Before**、**Commands**，印出指令後失敗；**After**、**File changes**，印出檔名後失敗（對話設定裡兩個都有）。執行 `env echo e2e-approval` 的回覆說團隊的 hook 拒絕了它，附上 hook 的話，回覆裡的註記說 hook 拒絕了 `` `env echo e2e-approval` ``；寫入 `notes.txt` 的回覆說出「執行後」hook 的話（`lint: notes.txt has 1 problem`），註記說它沒有通過，檔案也寫入了（「執行後」的 hook 不會撤銷任何事）。Windows 上略過（那裡還不能執行 hook）。 |
| 唯讀對話不檢查 | Claude Code | 唯讀對話設了同樣的清單，想寫入的回覆不會有卡片。 |
| 未通過的指令顯示它怎麼結束和它的輸出；團隊設定可以試跑指令 | Claude Code | 在完整權限的對話裡，指令在 `broken.txt` 存在時會失敗；寫入它的回覆後，卡片顯示 **Failed**、指令列、「exit 3」、沒有在沙箱裡執行，以及 **Output (the end)** 裡它印出的內容。在 **Team settings**，清單打開在摘要；在第一步的**詳細設定**按 **Add a command**、再按 **Try it**，顯示 **Passed**；存檔後對話有兩條指令。Windows 上略過（那裡還不能執行指令）。 |
| 低於完整權限時，指令在 Harness Relay 自己的沙箱裡執行，不能寫到工作目錄以外 | Claude Code | 在編輯對話裡，寫入工作目錄的指令通過，並說明它自己改了 `inside.txt`；寫到家目錄的指令無法執行（被沙箱擋下），整份結果也是無法執行，絕不是 **Failed**。Harness Relay 自己的沙箱不能用的地方略過。 |
| 平行模式下，沒通過檢查的結果不會套用，直到使用者仍要套用 | Claude Code | 在保護 `secret.txt` 的平行編輯對話裡，回覆在它的 worktree 裡寫入它，回覆後的卡片在那裡找到它。按 **Apply to folder** 會貼出套用前檢查的卡片（目前的工作目錄加上 @Claude 的結果），顯示 **Failed** 和沒有套用（不說是事後檢查），工作目錄裡也沒有這個檔案；按 **Apply anyway**（確認）會套用它，按鈕也隨之消失。 |
| 平行模式下，結果的指令在 Harness Relay 自己的沙箱裡、在加上結果的工作目錄上執行 | Claude Code | 在平行編輯對話裡，指令需要 `result.txt`；套用回覆的結果時，會在真正的沙箱裡、在檢查樹上檢查它：卡片顯示 **Passed** 和已套用，檔案進了工作目錄，指令寫出的檔案則沒有。Harness Relay 自己的沙箱不能用的地方略過。 |
| 設定裡的預設讓每個新對話和新自動任務一開始就帶著，可以修改或拿掉 | — | 在 **設定 → 工具 → 工具庫 → 團隊檢查預設** 的**詳細設定**存下 `.env` 和 `*.pem`，並選 **Ask me first**（伺服器的設定裡只有這兩條路徑）。**新對話**的**更多設定**和**新自動任務**最後一步的**更多設定**裡，**進階設定**打開在寫著這些路徑的摘要，開出來的對話也有，並標記為預設。在自動任務中按規則句子旁的 ×，就沒有規則，它的對話是空清單。之後再存另一份預設（`*.key`），兩個之前建立的對話都不受影響。 |

## 成員的模型與推理強度

[`models.spec.ts`](specs/models.spec.ts)：在**團隊設定**中選擇並儲存。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 為成員選的模型與推理強度以 `--model` 與 `--effort` 交給 Claude Code | Claude Code | `opus` 與 High 存在成員上，它的回合拿到 `--model opus --effort high`。 |
| 為成員選的模型與推理強度會交給它的 CLI | Claude Code 以外各一 | CLI 自己清單裡的模型（`codex debug models`、`grok models`、Antigravity 與 Copilot 列出的那些，以及 Muse Code 固定的那份；開源 agent 的則來自它的模型來源：假端點的 `e2e/e2e-model-mini`）與它為這個模型提供的推理強度存在成員上，假 CLI 記下回合以它們執行，依轉接器交給它的方式（Codex 的 `thread/start` 參數、Grok 在 prompt 之前的 `session/set_config_option`、Copilot 的 `--model` 與 `--reasoning-effort`、Muse Code 的 `--model` 與 `-c reasoning_effort=…`…），以及 CLI 自己的名稱（OpenCode 與 Pi 的 `relay-e2e/e2e-model-mini`、OpenHands 的 `openai/e2e-model-mini`）。OpenCode 與 Goose 對這個端點模型不提供推理強度，所以不會存下（Goose 用於端點的 provider 會以 `off` 執行）。Antigravity 在它假的 Google 登入上也會列出其他廠商的模型（`claude-fake-sonnet`），模型選單不會提供它：只有 Google 自己的 Gemini 模型。 |
| 設定中的預設模型與推理強度，就是保留「預設」的成員執行時用的 | Claude Code | 把 sonnet 與 Low 存成預設後，抽屜顯示「Default: sonnet」，成員仍是預設，它的回合拿到 `--model sonnet --effort low`。 |

## 成員如何輪流發言

[`turns.spec.ts`](specs/turns.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| agent 向使用者提問，等回答之後再用它來回答 | Claude Code | 問題顯示時沒有 `[ASK_USER]`，並有等待回答的卡片；輸入框提示回答 @Claude，側邊欄顯示**等你回答**（Answer needed）；回答會交給 agent。 |
| 略過問題，團隊其他人繼續 | Claude Code、Grok | 按**略過，讓團隊繼續**（Skip, let the team go on），下一位成員回答。 |
| 接力模式：成員把發言權交給它 @ 的隊友 | Claude Code、Codex | 第一位成員先回答並 @ 第二位，第二位接著回答；之後發言權交還給使用者（共兩則回答）。 |
| @ 某位成員的訊息只由那位成員回答 | Claude Code、Codex、Grok | 只有 @Grok 回答。 |
| 直接追問線索的作者，之後由單獨回答的成員接手，也能從回覆開啟側邊追問或改問全隊 | Claude Code、Codex | 兩位都回答後，輸入框上方寫著*The whole team answers next*；最後發言的是 Dev，只有 QA 回答關於先前錯誤碼的追問（*@QA answers next*）。QA 單獨回答後，預設由 QA 接手。在 Dev 回覆下方的追問圖示（名稱「Ask @Dev a follow-up question」，不顯示文字）按 Enter，會打開對話右側的私下追問面板，不影響主對話；在主輸入框裡，下一題預設仍交給 QA，除非字句要問全隊（打 *Everyone, what do you think?* 就自己寫著 *The whole team answers next*），或按 **Ask the whole team**：草稿保留，寫著 *The whole team answers next*，並提供 **Ask @QA instead**；送出後兩位都回答。 |
| 之後的回合沒有補充的成員 PASS，提前結束 | Claude Code、Codex | 設定三輪：兩人都回答、兩人都 PASS，沒有第三輪。 |
| 按下送出之後才按了停止的訊息不會送出，留在輸入框 | Claude Code | 一則慢慢的回答串流時送出訊息，瀏覽器讓它的送出暫停一下（它的請求的摘要），期間按**停止**：回答以「(stopped)」結束，訊息絕不會送出，顯示 *You pressed Stop after this: do it again to go on*，輸入框保留文字；再送一次就送出，輸入框清空。 |
| 回答可以停止 | 各一 | 回答串流時按**停止**（Stop），回答以「(stopped)」結束，即時標籤與停止按鈕都消失。 |
| CLI 協定之內的錯誤顯示在回答上 | 各一 | 各 CLI 以自己的方式回報的錯誤都顯示在回答上：Claude 的錯誤結果、失敗的 Codex 回合、ACP agent 的 JSON-RPC 錯誤、Pi 失敗的訊息。 |
| 成員的下一回合接續自己的 session | 各一 | 第二回合接續第一回合開始的 session（假 CLI 和真正的 CLI 一樣，拒絕接續從沒開始過的 session），它的回覆顯示這一輪自己的費用與 token，和第一回合的相同（Muse Code、OpenCode 與 Goose 沒有用量，見[沒有測到的部分](#沒有測到的部分)）；假 CLI 像真正的 CLI 一樣回報整個 session 的累計時也是如此（Claude Code 的從它檔案最後一筆 `cost-state` 紀錄接著算，並像 2.1.323 一樣附上這次執行自己的用量；Cline 的；OpenHands 的）。 |
| CLI 遺失 session 的成員，帶著到目前為止的對話重新開始 | Claude Code | 刪掉 CLI 的 session 後，下一個 prompt 帶著整段對話，連第一則訊息也在。 |
| 失敗的回答顯示 CLI 的錯誤，重試後再回答 | 各一 | CLI 帶著錯誤結束：錯誤顯示在回答上，按**重試**（Retry）後回答。 |
| 團隊回答途中送出的訊息先等待，再交給下一位成員 | Claude Code、Grok | 第一位成員慢慢回答時，訊息在等待送出的區塊裡，下一位成員會回答它。 |
| 用滑鼠時，輸入框的文字在旁邊按鈕的垂直中線上 | Claude Code | 那一行字（先是 placeholder，再是輸入的字）和同一列每個按鈕的中線相差不超過 1px（`composerRowOffset()`）：空白時在**讓團隊繼續**（Let the team continue）旁，輸入後在**送出**（Send）旁，團隊工作時在有邊框的**停止**（Stop）旁，它和其他按鈕一樣高（38px）。 |
| 輸入框上方那一行，顯示「還在處理」和顯示待決定提醒時一樣高（2 個情境：滑鼠、觸控） | Claude Code | 從團隊進度列到輸入框的距離（差 1px 以內）在顯示 *Still working on it…*（十秒後，頁面的時鐘往前撥）和有核准等待、離開輸入框時（*1 thing needs your decision ›*）相同：那一行只有一個高度，滑鼠與觸控都是 32px。 |
| 用滑鼠時，輸入框上方的每一行一直延伸到輸入框，從一行的上緣到輸入框，字在正中間 | Claude Code | 長回覆（`e2e:long`）排滿列表：先是 *@Claude answers next*，再是團隊進度列與「還在處理」（頁面的時鐘往前撥十秒）：最後一行的下緣就是輸入框的上緣，每一行上下都沒有外距，字在行的正中間，以畫面看到的為準（從截圖的像素量），相差不超過 2px（WebKit 畫字較低，4px；Windows 的 Segoe UI 在行裡較低，3px），離輸入框不超過 12px（`linesOverBoxRoom()`）。 |
| 選的回覆或「改問全隊」不會留到以其他方式開始的執行 | Claude Code | 按**改問全隊**（Ask the whole team），再按回覆的**重試**（Retry）（回覆要三秒，`e2e:slow=3`，看得到那次執行在進行）：那次執行進行中，輸入框上方沒有回答對象那一行；結束後又寫著 *@Claude answers next*。 |
| 失敗的成員在回合結束後仍留在團隊進度列，附重試，按了會再問它一次 | Claude Code | `e2e:error`：回合結束後，進度列仍顯示 Claude 與「Couldn't finish.」和**重試**（Retry），按了會再送一次它的回合（Claude Code 收到第二個 prompt）。頭像的字母在圓的正中間（以前列本身的行高讓它偏下）。 |
| 用完方案額度的成員，回覆說額度重置後會自己再回覆一次，團隊照常進行；按取消就不再回覆；320px 也一樣 | Claude Code、Codex | Claude 的用量說方案已用完（`E2E_EXHAUSTED_CLIS`），它的回合因額度失敗（`e2e:usagelimit@claude`）：Codex 照樣回答，回合結束；Claude 的回覆寫著 *@Claude answers again by itself at …, once the plan's limit has reset.* 和**取消**（Cancel），按鈕名稱是 *Cancel @Claude's answer once the limit resets*。在 320px，按鈕在句子下方、從句子的左緣開始，畫面不會左右捲動；在 1280px，按鈕在句子旁邊。按**取消**後這一行消失，重新載入頁面也不會再出現。幾小時後額度重置時再接著做的那一輪，由 `test/durable-runs.test.ts` 涵蓋。 |
| 工作超過十秒後，一行字告訴使用者可以先去做別的；輸入框仍可用 | Claude Code | 頁面的時鐘由測試控制，慢的回覆（`e2e:slow=30`）一開始沒有這行字；過了十秒，輸入框上方出現「Still working on it. You can do something else meanwhile.」，輸入框仍能打草稿；按**停止**後這行字消失。 |

## 側邊私下追問

[`side-follow-up.spec.ts`](specs/side-follow-up.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 針對整則回覆與選取文字的側邊追問與隊友隔離、顯示歷史提示，並在分享頁面上可用 | Claude Code、Codex | 點回覆下方的追問按鈕會打開右側面板（`.chat.previewing`），提供附件選擇與語音輸入按鈕，可附加檔案向該成員私下提問而不進主對話；關閉後按鈕變成 `.follow-up-has-history` 並顯示次數 `1`。在回覆裡選取文字會顯示浮動按鈕 `.selection-follow-up-trigger`，打開帶有引言的面板，回覆中的文字加上 `<mark class="side-follow-up-mark">` 色底，且同一則回覆支援多筆追問分頁切換與**在回覆中顯示**。後續主對話送給隊友的提示完全不包含私下追問。重新載入後按鈕與色底皆保留。在無 JS 的分享頁面中，變色按鈕與色底文字皆可透過 `:target` 打開唯讀追問面板（顯示附件與置中的 SVG 關閉圖示），且只分享到較早回覆時會排除後續回覆的側邊追問。 |
| 輸入法組字按 Enter（`isComposing` 與 Safari `keyCode 229`）不送出、回覆顯示費用，並支援編輯問題重送 | Claude Code | 在側邊追問輸入框與行內編輯框內，組字中按 Enter（`isComposing: true` 與 Safari `keyCode: 229`）不會送出，一般按 Enter 才送出；Claude 回覆底部顯示回報費用（`$0.xxx`）；編輯先前問題並重送會刪除該段追問後續問答、不影響主對話且重載後保留；在窄版對話框（768px）內編輯時按 Escape 只取消編輯而不關閉側邊面板。 |
| 在窄手機（320px）、手機（390px）、平板（768px）與桌面（1280px）皆正常顯示且無水平捲動 | Claude Code | 點色底文字在 320px、390px 與 768px 以滿版對話框（`role="dialog"`）開啟，在 1280px 以右側面板（`role="region"`）開啟，每個尺寸皆無水平捲動。 |
| 內嵌顯示原生生成的圖片、音訊與影片，帶入目標回覆思考步驟，320px 無水平捲動，分享頁內嵌圖片 | Grok、Codex | 對含思考與工具步驟的回覆（`e2e:think e2e:tool`）開啟私下追問，面板顯示 `.side-follow-up-steps-note` 且側邊提示帶入 `<target_reply_steps>`；向 Grok（`e2e:imagegen e2e:audiogen e2e:videogen`）與 Codex（`e2e:imagegen`）追問會透過隔離的側邊 `/media` 路由內嵌顯示 `img.chat-media`（`naturalWidth > 0`）、`audio.chat-audio`（`200 audio/wav`）與可播放的 `video.chat-media`（`videoWidth > 0`、`200 video/webm`、`Accept-Ranges: bytes`），在 1280px 與 320px 皆無水平捲動；分享頁會在 `.share-side-follow-up:target` 內嵌側邊生成的圖片為 `data:` URL，音訊與影片則顯示 `.media-missing` 佔位提示。 |
| 在觸控手機上（繁體中文）完整適配畫面，所有操作目標皆 ≥ 44px | Claude Code | 在 Pixel 7（繁體中文、觸控）點擊追問按鈕會開啟滿版對話框，關閉、送出、行內編輯取消／傳送、變色歷史按鈕與浮動選取觸發鈕的高度皆 ≥ 44px，顯示回覆費用並可編輯重送，且畫面無水平捲動。 |

## 語音輸出

[`voice-output.spec.ts`](specs/voice-output.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 朗讀成員回覆、把程式碼與表格改寫成口語、切換倍速／深度／暫停，並從選單開啟自動朗讀 | Claude Code | 點回覆的朗讀按鈕開啟 `.tts-playback-strip` 並標記 `.tts-speaking-highlight`，將 `e2e:markdown` 程式碼區塊改寫為口語摘要（不念原始程式碼），切換語速（`1×` → `1.25×`）、在播放中切換深度（`Key points` → `Full reply`）不中斷、暫停／繼續、關閉，並透過對話 `⋯` 選單持久開啟 **自動朗讀新回覆**。 |
| 播放本輪重點摘要與第三階段語音簡報 | Claude Code | 開啟重點閱讀並由兩位成員回覆後，本輪重點顯示 **聽重點**（播放規則式 **Round digest**）與 **語音簡報**（呼叫 `POST /api/conversations/:id/briefing` 並播放 **Round summary**）。 |
| 在快速問首席成員側邊面板內朗讀回答，關閉後由全域朗讀列無縫接續 | — | 點 **問首席成員** 回答的朗讀按鈕在 `LeadAskPanel` 內直接顯示內嵌 `.tts-playback-strip.embedded` 並標記該筆回答，可在面板內暫停／繼續；關閉面板後，聲音由頂端全域 `.tts-playback-strip` 無縫接續並可關閉。 |
| 在設定 → 進階 → 語音輸出切換引擎、保存設定，並於各尺寸裝置保持無溢位版面 | — | 於 `#settings-tts` 試聽語音，驗證朗讀列顯示時 `320px`、`390px`、`768px`、`1280px` 皆零水平捲動；切換系統語音、雲端模型與本機神經語音（Kokoro v1.1）；重新整理後保留語速 `1.5×`；設定搜尋可找到 **語音輸出**。 |

## 直接送進進行中的回合

[`steer.spec.ts`](specs/steer.spec.ts)：團隊設定的 **團隊工作時，把訊息直接送進進行中的回合**。Claude Code 的假 CLI（在輸入寫一則使用者訊息，用 `command_lifecycle` 回報）與 Codex 的假 CLI（`turn/steer`）能把訊息收進進行中的回合；它們的 `e2e:steer` 步驟（`=<秒數>`）在回答之後等一則訊息，再說它聽到了什麼（` I also heard: “…”.`）。其他的假 CLI 會直接回答；各 CLI 自己的方式在離線測試裡（`test/steer.test.ts`）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 開啟後，成員工作時送出的訊息直接送進它進行中的回合 | Claude Code、Codex | 成員回答完、它的回合在等待時（`e2e:steer=20`：它的 CLI 回合正在進行，所以能接收訊息），輸入框寫著 **（可以的話直接送進進行中的回合）**（goes into the running turn when it can）；送出的訊息立刻出現在對話中，標上 **已送進 @<名稱> 的回合**（Sent into @<name>'s turn），沒有等待區；回答說它聽到了，也沒有另一次執行回答它（只有一則回答；訊息的 `steered` 是那位成員）。 |
| 關閉時（預設），訊息照常排隊，由下一回合回答 | Claude Code | 輸入框寫著 **（下一位發言前送達）**（delivered before the next turn）；訊息在等待區，第一則回答沒有它，第二次執行回答它，並標上 **插話**（Added mid-reply）。 |
| 團隊回覆中，在團隊設定開啟這個設定 | Claude Code | 回合進行中，勾選 **團隊設定** 裡的勾選框（它的說明講訊息會送到哪裡），單獨儲存；下一則訊息就送進進行中的回合。 |

## 重啟後自動接續執行上限

[`auto-resume.spec.ts`](specs/auto-resume.spec.ts)：**設定 → 進階 → 執行上限與環境參數 → 重新啟動後自動接續**（`RELAY_RESTART_RESUMES`，預設 `10`、範圍 `0–20`）、跨重整持久保存與各尺寸裝置版面。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 預設值為 10（0–20）、修改後跨重整持久保存並可還原預設 | — | 開啟 `#/settings/limits`，確認 `RELAY_RESTART_RESUMES` 顯示預設 `10`（範圍 `0–20`）與全階段自動接續說明，改存 `15` 後重整確認持久化，再還原回 `10`。 |
| 在 320px、390px、768px、1024px 與 1280px 視窗完整呈現設定列 | — | 驗證極窄手機（`320px`）、手機（`390px`）、平板（`768px`、`1024px`）與桌面（`1280px`）零水平捲動且 `RELAY_RESTART_RESUMES` 控制項清楚可見。 |

## 要使用者做的步驟

[`steps.spec.ts`](specs/steps.spec.ts)：成員把要在 Harness Relay 之外做的步驟交給使用者。假 CLI 用 `e2e:steps` 在回覆最後加上一個 `<steps>` 區塊，三個步驟，第一步附連結（這裡用 `@claude`，讓排在它後面的 Grok 等待）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 使用者做一步勾一步，重新載入與另一個分頁都保留，按「完成」後由那位成員先繼續 | Claude Code、Grok | 回覆顯示 **@Claude 給你的步驟**（Steps from @Claude）卡片而不是區塊（**完成 0 / 3**，每一步有一個以編號與文字命名的方框，連結到 `https://example.com/console` 並在新分頁開啟），沒有提問卡片；Grok 還沒發言；橫幅寫著 **@Claude 給了你要做的步驟**（Steps waiting for you: @Claude），側邊欄 **等你回答**，輸入框 **回答 @Claude…**。用鍵盤（空白鍵）勾的方框會存到伺服器，重新載入後仍是勾選的；在另一個分頁勾的，第一個分頁也看得到。附上備註後，**送出（完成 2 / 3）**（提示說沒勾的步驟會說成未完成）送出使用者的回答，逐步標示並附上備註；Claude 先再回答一次，接著是讀到這個回答的 Grok；卡片顯示 **已回覆**，不再有方框或按鈕，兩步完成並顯示備註。 |
| 「我卡住了」指出卡在哪一步，並附上備註 | Claude Code、Grok | 勾了第 1 步後，**我卡住了** 讓焦點移到 **卡在**，預設是第一個沒勾的步驟；選了第 3 步、寫下原因，**送出** 送出「I'm stuck at step 3 of the 3 steps @Claude gave me (1 done).」，那一步標成 **stuck here**；Claude 的下一則回覆有那個原因；卡片顯示 **卡在第 3 步** 並標出那一步。 |
| 改在輸入框用文字回覆時，卡片保持原樣，不再被等待 | Claude Code、Grok | 勾了第 2 步後，在輸入框打的回答照一般的回答繼續；之後卡片說團隊已不再等這些步驟，第 2 步仍是勾選的，也不再有方框。 |
| 另一位成員也在等時，卡片只回答它自己的成員，另一個問題繼續等 | Claude Code、Grok | 平行模式中，Claude 給步驟、Grok 提問（`e2e:ask@grok`）；卡片寫著 **Also waiting for you: @Grok. An answer here goes to @Claude alone; they keep waiting.**（也在等你的：@Grok。在這裡回覆只會交給 @Claude，其他的仍會等你。）**送出（完成 0 / 3）**：Claude 帶著回答再回覆一次；Grok 沒有，它的問題仍在等（它的卡片、橫幅 **@Grok 在等你回答**（Waiting for your answer: @Grok）、輸入框 **回答 @Grok 的問題…**（Answer @Grok…））；之後使用者在輸入框的回答交給 Grok，它帶著回答回覆。 |
| 在手機上卡片不超出螢幕，用觸控勾選並回覆 | Claude Code、Grok | 在 Pixel 7 的螢幕上，卡片與頁面都不比螢幕寬，每個方框至少 40 px 可以點，三個都點成勾選，**完成**（全部完成）送出「I did all 3 steps @Claude gave me.」。 |

## 用 / 挑技能

[`skills.spec.ts`](specs/skills.spec.ts)：輸入框與新對話、新自動任務、新專案的 `/` 選單，將 Harness Relay 內建的 harness-relay-doctor 只列一次給設定的首席成員（對話還沒有團隊時，只列在首席 CLI 下），後面才是訊息可能交給的成員的技能；挑一個技能就只交給該成員（內建技能直接交給首席成員），不組隊；挑多個則交給首席成員組隊，自己設定的團隊也一樣。測試會在工具庫加入兩個技能 `alpha` 與 `beta`（檢查選單寬度時再加一個名稱 97 個字、只用 `_` 連接的技能），假的首席 agent 會把組隊提示詞列出的技能依序分給團隊的成員（`e2e/fake-cli/lib/plan.cjs`）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| doctor 只列一次給首席成員（即使團隊不含首席 CLI）；`@mention` 只列該成員技能；doctor 與後續追問都只交給首席成員 | Claude Code / Codex | 在 Alice 與 Bob（兩位都是 Codex，首席成員是 Claude Code）的圓桌中，`/` 開啟 **Skills**：`/harness-relay-doctor` 只出現一列，排第一、**Built-in**、**Lead member**；說明以「…」結尾、不超過 90 個字，該列的 title 是完整說明；選單裡沒有東西比選單寬，選單無法左右捲動，97 個字的名稱在自己那一列內完整換行，只在 `_` 之後斷開，類別與對象都在選單內，doctor 的名稱則維持一行、旁邊顯示說明；**Escape** 會關閉它。`@Bob /har` 不開啟選單（Bob 沒有內建技能），`@Bob /al` 只列 Bob 的 `/alpha`。挑 `/har` 把 `/harness-relay-doctor ` 放進輸入框，上方那一行寫著 **/harness-relay-doctor goes straight to Lead member, with no team designed**。送出後訊息帶有標籤 **/harness-relay-doctor · Lead member**，由 Lead member 單獨回答（Alice 與 Bob 不回答），主輸入框的下一則預設顯示 **Lead member answers next** 並直接追問 Lead member；點該回覆下方的追問按鈕則會打開與 Lead member 的側邊私下追問面板，並在按鈕上顯示歷史次數 `1`。再挑一次技能並按 **Cancel the skill**，輸入框就清空。 |
| 自己設定的團隊挑多個技能也經首席成員組隊；拒絕後每個技能交給選取時對應的成員 | Claude Code | Alice、Bob、Carol 的圓桌，工具庫有 `alpha` 與 `beta`，挑 Alice 的 `/alpha`；`/` 再開選單，不再列 `/alpha`；挑 Bob 的 `/beta` 後，輸入框是 `/alpha /beta `，那一行寫著 **/alpha, /beta go to the lead member, who designs the team and gives each to a member**。送出後訊息的標籤是 **/alpha · @Alice** 與 **/beta · @Bob**；首席 agent 的提示詞寫明 `alpha` 是從 @Alice 的技能挑的、`beta` 是從 @Bob 的，它的設計等待確認，卡片上它提議的成員旁列出 **/alpha** 與 **/beta**。按 **No, keep the current team**：卡片寫著由目前的團隊回答，團隊仍是 Alice、Bob、Carol，標籤不變，三位都回答，Alice 與 Bob 各只在自己的一個回合被告知自己的技能一次。 |
| 新對話的問題挑多個技能，交給首席成員組隊 | Claude Code | 在新對話（立刻開始回答），`/` 只在 **Claude Code**（首席 CLI）下列出一次 `/harness-relay-doctor`，排第一，選單在輸入框下方的頁面裡；挑 `/alpha` 寫著 **直接交給 Claude Code，不經首席成員組隊**，再挑 `/beta` 寫著 **交給首席成員組隊，由它分配給成員**。帶著 `e2e:team=claude,claude` 送出後，訊息的標籤是 **/alpha · @Claude** 與 **/beta · @Claude2**，設計的 `skills` 指定的就是這兩位，每位被告知自己的技能一次。 |
| 既有對話的自動任務存了多個技能，由首席成員為它組隊，之後每次執行都沿用 | Claude Code | Alice 與 Bob 的接力中，**Automation** 視窗的訊息挑 Alice 的 `/alpha` 與 Bob 的 `/beta`，寫著 **/alpha, /beta: once you save, the lead member designs the team for them and gives each to a member**。以「沒有固定時間」建立後，首席 agent 的設計在對話裡等待確認，它被告知這些技能是從誰的技能挑的，卡片列出 **/alpha** 與 **/beta**，此時還沒送出任何訊息。按 **Confirm team**：團隊換成它提議的成員，自動任務為那位成員保存兩個技能。按 **Run once now**：訊息的標籤指名那位成員，它回答，沒有再組一次隊，每個技能各被告知一次。之後視窗寫明 **/alpha, /beta** 每次執行都交給對話的團隊。表單有修改時 **Design the team again** 停用，改回原樣後恢復，按下會出現新的設計卡片。 |
| 新自動任務記住一個技能，它的成員就是團隊；新專案挑一個就開始一個任務 | Claude Code | 新自動任務的訊息挑 `/alpha`，寫著直接交給 Claude Code；以「沒有固定時間」建立後，對話的團隊是一位 Claude Code 成員、沒有組隊，自動任務為它保存 `alpha`。新專案的目標裡打 `/` 會開選單，**Escape** 只關選單、不關對話框；挑了 `/alpha` 後，**怎麼開始** 換成一段說明，說專案會從一個用這些技能的任務開始；按 **建立專案** 會打開那個任務的對話，訊息有 **/alpha · @…** 標籤，專案的目標存成 `ship the site`，它的成員被告知技能一次。 |
| 在手機上、繁體中文，選單在螢幕內、只能上下捲動，每列有 44 px 可以點 | Claude Code | 在 Pixel 7 的螢幕上，選單（**技能**）與頁面都不比螢幕寬，選單裡沒有東西比選單寬，選單無法左右捲動，97 個字的名稱在自己那一列內完整換行，只在 `_` 之後斷開，doctor 的名稱維持一行；第一列的類別是 **內建**、對象是 **首席成員**，說明（比選單的長度短）完整顯示在名稱下方自己那一行；該列至少 44 px 高，點一下就把 `/harness-relay-doctor ` 放進輸入框，上方那一行寫著 **直接交給 首席成員**。新對話的問題輸入框把選單放在它下方的頁面裡，不超出螢幕，頁面與選單都不會左右捲動，長名稱在那裡也換行；點一下選取 doctor，下方那一行寫著 **直接交給 Claude Code**，它的 **取消技能** 至少 44 px 高，點了會清空輸入框。 |

## agent 回答前做了什麼

[`activity.spec.ts`](specs/activity.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 思考、工具呼叫與待辦清單和回答一起顯示 | 各一 | 這些步驟收合成列；展開後可看到思考、CLI 自己列出工作目錄的工具已完成與它的輸出（Claude 的 `Bash`、Codex 的 `Shell`、Grok 的 `list_dir`、Antigravity 與 Copilot 的 `Read`、Muse Code 的 `Search`、OpenCode 的 `glob`、Goose 的 `tree`、Cline 的 `read_files`、OpenHands 的 `file_editor`、Pi 的 `List`，完全存取時是 `Bash`），以及三項中完成一項、進行中一項的待辦清單（Pi 的來自 Harness Relay 的 gate 給它的計畫工具；Cline 沒有待辦清單可顯示）。 |
| 進行中的步驟在它的列中顯示 app 的載入標示（旋轉的標誌），完成後換回步驟的圖示 | Codex | Codex 在詢問之前就先回報它的指令，所以批准卡片等待時，它的步驟（`Shell`）正在執行：列中顯示標誌的三個圓點（`.logo-spinner`），14px，只有一個動畫：團隊設計卡片的旋轉（`logo-turn`，1.9 秒，一次又一次），從一開始就在軌道上轉，圓點本身沒有動畫（沒有旋入，否則步驟開始、結束時會閃動）。允許後，步驟在回覆仍在串流時完成（`e2e:slow=4`）：載入標示消失，原處換成 ⚙（載入標示代表步驟正在做事，不代表回覆），列中的文字沒有移動；回覆完成後仍是 ⚙。 |
| subagent 的呼叫摺進啟動它的那次呼叫，subagent 裡再有 subagent，執行中顯示它正在做的步驟 | Claude Code | `e2e:subagent=4`：假 CLI 把四處看看的工作交給在 haiku 上的 `Explore` subagent，它的呼叫帶著 `Agent` 呼叫的 id（`parent_tool_use_id`），和 Claude Code 2.1.330 送出的一樣。讀檔時（四秒），摺疊列顯示 **Explore › Read** 與 README 的路徑。完成後，區塊把 subagent 算成 **1 個動作**，只列出它一項，附上名稱、模型（**haiku**）與 **3 個動作**；展開後是它自己的步驟（**Bash**、**Read**，以及它自己的 `general-purpose` subagent，其中的 **Grep** 再往內一層），左側以一條線連到它，最後是它回報的結果，去掉 Claude Code 為呼叫它的 agent 加上的那一行；Claude Code 的壓縮（`compact_boundary`）在回覆中顯示為 Harness Relay 的附註。 |
| Markdown 回答會轉成格式 | Claude Code | 標題、清單、表格與上色的程式碼。 |
| Codex 與 ACP agent 原生生成的圖片、音訊與影片即使在唯讀模式也會內嵌顯示與播放 | Codex、Grok | 在唯讀對話送出 `e2e:imagegen`、`e2e:audiogen` 與 `e2e:videogen`：Codex 送出 `imageGeneration` 項目（工具列顯示為 `ImageGeneration`），Grok 送出 ACP `agent_message_chunk` 的 `image`、`audio` 與 `video/webm` `resource` 區塊；圖片透過 `/media` 載入為內嵌 `<img>`（`naturalWidth > 0`），音訊顯示成 `<audio class="chat-audio">`（`200` `audio/wav`），影片顯示成已載入的 `<video class="chat-media">`（`videoWidth > 0`、`200` `video/webm`、`Accept-Ranges: bytes`），皆自對話的 `attachmentsDir()` 提供而不寫入工作目錄。 |

## 太複雜而無法排版的回答

[`markdown-limits.spec.ts`](specs/markdown-limits.spec.ts)：較長的文字由 worker 在時間上限內讀，頁面再畫出 worker 送回的語法樹（`src/web/markdownGate.ts`）；超過上限就以純文字顯示。`e2e:heavymarkdown` 讓回答以三萬個 `**_` 結尾，解析器要花上幾分鐘（worker 的堆疊用完）；`=strike` 改用一萬五千個 `~~_`，要花幾秒（worker 到了上限就被停下、換一個新的）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 讀成 Markdown 太慢的回答以純文字顯示並加上說明，頁面一直有反應，較長的一般回答仍會轉成格式 | Claude Code | 兩則回答都照原樣顯示文字，不畫粗體、斜體或刪除線，下方是 **This text is too complex to format, so it is shown as plain text.**。這段期間頁面的計時器從未等上 2 秒以上，在輸入框打字立刻出現。接著一則 80 段加上 `e2e:markdown` 的 Markdown 和 `e2e:links` 的連結的回答（超過直接讀取的 2,000 字，所以由取代被停下那個的 worker 讀，並從它的語法樹畫出）有標題、表格、連結（在新分頁開啟）和上色的程式碼（`.hljs-keyword`），沒有說明。重新載入後也一樣。 |
| 在窄手機上，純文字與說明在回答裡換行 | Claude Code | 320px、觸控、中文：說明 **這段文字的格式太複雜，無法排版，因此以純文字顯示。** 在回答之內，頁面與文字都不左右捲動（長串字每 20 個字有一個可斷行處）。 |

## 捲動對話

[`scroll.spec.ts`](specs/scroll.spec.ts)：訊息會跟著新的輸出，直到讀者往上捲；這時訊息框上方中間有個圓形箭頭，按下去就回到最後，並再次跟著新的輸出。多了四十段的回覆（`e2e:long`）比視窗還高。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 往上捲之後，訊息框上方中間的箭頭把對話帶回最後，用鍵盤也可以 | Claude Code | 在最後時沒有箭頭。訊息打了一半時用滑鼠滾輪往上 600px，出現**捲到最新的訊息**（Scroll to the latest message，title 也一樣）：與訊息框置中對齊，誤差在一個像素內，在訊息框上方、離訊息區底部不超過 24px，圖示在正中央，沒有東西蓋住它。按一下對話就回到最後，箭頭消失，訊息框保有焦點與打到一半的文字。在它上面按 Enter 也一樣，焦點接著移到訊息框。自己捲回最後也會讓它消失。減少動態效果時，按一下對話立刻就在最後，原本沒有焦點的訊息框也不會取得焦點。 |
| 箭頭在等待送出的訊息上方，@ 成員清單打開時隱藏 | Claude Code | 慢慢串流的長回覆進行中，送出的訊息停在等待區；往上捲後，箭頭在等待區上方，仍與訊息框置中對齊。輸入 `@` 打開成員清單時箭頭隱藏，清單關閉後再出現。 |
| 回覆串流時，往上捲的讀者停在原處並看到箭頭，按下去就跟著回覆直到最後 | Claude Code | 一則慢慢串流的長回覆（`e2e:long e2e:slow=15`，一段接一段出現）：跟著它時沒有箭頭。往上 300px 後出現箭頭，下方又多了超過 100px 時，對話仍停在讀者的位置（誤差一個像素內）。回覆還在串流時按一下，對話回到最後，並一直停在最後、沒有箭頭，直到回覆結束。 |

## 核准

[`approvals.spec.ts`](specs/approvals.spec.ts)：在會詢問使用者的對話中，agent 想執行指令（`env echo e2e-approval`，因完全存取以下 Harness Relay 會直接放行 `echo` 這類純讀檔指令）。除了 Pi 與 Copilot 之外都是唯讀對話：Pi 在唯讀時沒有執行指令的工具，Copilot 則在編輯模式下針對 `npm publish e2e-approval`（`e2e:approve=publish`）詢問；`e2e:approve=readonly` 執行 `echo e2e-approval` 以驗證純讀檔指令免問執行。回答會交給各 CLI 自己的請求：Claude Code 的 `can_use_tool`、Codex 的核准請求、ACP agent 的 `session/request_permission`（Grok、Antigravity、Copilot、Muse Code、OpenCode、Goose、Cline、OpenHands），以及 Pi 的 gate 擴充功能的對話框。選 **替我核准** 時，假的首席 agent 會核准它審查的每個請求，除非使用者最新的訊息寫了 `e2e:flag`（`e2e:slowapprove=<秒數>` 讓它審查那麼久）。加上 `e2e:withdraw=<秒數>` 時，假的 Claude Code 在那段時間後就不再等回答（`control_cancel_request`），照樣執行指令，就像它自己的規則或 hook 先做了決定；加上 `e2e:bgask` 時，它的背景子代理會在這一輪回答時要求執行 `env echo e2e-approval`，再用它自己的一輪說明有沒有執行（輸入先結束的話，請求會被拒絕，和 Claude Code 一樣）。`e2e:approve=long` 要求執行一段六行、179 個字元的 Python heredoc，回答之後會摺起來。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 使用者允許的指令會執行 | 各一 | 卡片顯示指令，側邊欄顯示**需要你決定**（Needs your decision）；按**允許**（Allow）後指令執行，卡片顯示已允許。CLI 只能以完全存取執行的地方跳過。 |
| 使用者拒絕的指令不會執行，附註會一起交給它 | 各一 | 卡片顯示「Declined: Not now」。Claude Code、Grok、OpenCode、Goose 與 Pi 拒絕時會收到附註；Codex 的回答沒有附註的位置，Muse Code、Cline 與 OpenHands 則丟掉附註（回答只說指令被拒絕）；Antigravity 與 Copilot 一被拒絕就結束它們的回合，回答只說明這一點，不再多說。CLI 只能以完全存取執行的地方跳過。 |
| 「本對話都允許」讓下一次同樣的請求自動通過 | Claude Code | 第二次請求自動允許，沒有卡片。 |
| 指令上方用白話說明，CLI 沒給說明（Antigravity）也一樣 | Antigravity | Antigravity 不給說明：`npm publish e2e-approval`（`e2e:approve=publish`）上方那一行（Harness Relay 對指令的讀法）寫 *This command will publish a package for other people to download.*；按**拒絕**（Decline）就拒絕它。 |
| 請求等待時停止團隊，指令不會執行 | Claude Code | 回答以「(stopped)」結束，請求被拒絕或沒有回答。 |
| 完全存取時，指令直接執行，也能不詢問就寫到任何地方 | 各一 | 標題列警告**完全存取**（Full access）；指令執行，檔案寫到另一個資料夾，沒有卡片（在每個系統上都一樣：完全存取的 CLI 外面沒有沙箱）。 |
| 很長的指令回答後只顯示第一行、後面還有幾行與回答，點開可看完整指令 | Claude Code | 等待時卡片顯示完整指令（`e2e:approve=long`），上方寫 *This command will run Python code.*，下方是 Claude Code 對它的說明（*Print a line (an e2e check)*）。附上很長的說明拒絕之後，那一行顯示 `python3 - <<'EOF'`、**+5 lines** 和含說明的「Declined: …」；指令本身在點那一行之前是隱藏的，點開後保留換行，在那一行按 Enter 會再收起來。 |
| 自動拒絕的對話不詢問就拒絕 | Claude Code | 指令被拒絕，沒有卡片。 |
| 在團隊設定選「替我核准」：首席 agent 放行一個指令，把它標記的那個留給使用者 | Claude Code | 在可編輯的對話中，於團隊設定選 **替我核准**：顯示它的說明，權限範圍以外的動作那個選項消失，標頭的標籤顯示 **替我核准**，對話存成可編輯加上 `approvals: "auto"`。假的首席 agent 核准第一個指令：它直接執行，沒有等待的卡片，那一行顯示 **首席成員已替你核准** 與理由。被要求標記第二個（`e2e:flag`）時，它把指令留給使用者：卡片附上首席 agent 的理由等待，不提供 **本對話都允許**，並說明只能允許這一次，側邊欄顯示 **需要你決定**，按 **允許** 後執行。 |
| 「替我核准」：首席 agent 審查時不等任何人，使用者可以先回答；推送一律不送審 | Claude Code | 假的首席 agent 慢慢審查時（`e2e:slowapprove`），卡片顯示 **首席成員審查中…**，說明接下來會怎樣、也可以現在就決定，而且看起來不像等使用者的卡片（logo 轉動、按鈕是次要樣式、沒有留言欄），輸入框上方沒有提醒，也沒有 **需要你決定**；按 **不等審查，直接允許** 後指令執行，那一行顯示 **已允許**（使用者的回答）。`npm publish`（`e2e:approve=publish`）立即等使用者決定，卡片說明推送與發佈一律由使用者決定，輸入框上方的提醒（*1 thing needs your decision*）會帶回這張卡片並聚焦；按 **拒絕** 後被拒絕。 |
| 背景子代理在這一輪回答時提出的請求，回覆出來之後仍然可以回答 | Claude Code | 在唯讀對話中，假的 Claude Code 開了一個背景子代理，它在這一輪回答時要求執行 `env echo e2e-approval`（`e2e:bgask`）。回覆出來、又過了一下之後，卡片仍顯示 **需要你決定**；按 **允許** 後回答送到子代理，它執行了指令，Claude Code 之後自己的一輪（「The background job's command ran: e2e-approval.」）也接在同一則回覆裡，那一行顯示 **已允許**。 |
| 首席 agent 審查期間 CLI 就不再等待的請求會立即標明，回覆照樣繼續 | Claude Code | 在 **替我核准** 的對話中，假的首席 agent 還在審查（`e2e:slowapprove`）時，假的 Claude Code 撤回了它的請求（`e2e:withdraw=2`）：卡片立即消失，那一行顯示 **已撤回**（它的 CLI 不再等使用者回答）和它自己的標記，絕不顯示 **首席成員已替你核准**，對話也不會顯示 **需要你決定**，回覆照樣繼續（指令執行了）。 |
| 在唯讀、允許修改檔案與替我核准模式下，純讀檔 shell 指令不詢問直接執行 | Claude Code | 在唯讀、允許修改檔案與 **替我核准** 對話中，`echo e2e-approval`（`e2e:approve=readonly`）直接完成執行，沒有核准卡片，回覆裡也沒有核准列。Windows 上略過（該平台停用 POSIX 純讀檔指令自動放行）。 |
| 沙盒外指令顯示白話影響標籤、按需首席白話解說、一鍵留在保護範圍內處理，且不提供「本對話都允許」 | Claude Code | 沙盒外指令（`e2e:approve=outside`）顯示白話保護範圍提醒與影響膠囊（超出保護範圍、網路、系統或套件）、不提供**本對話都允許**、寫明僅允許這一次並附「替我核准」提示；按**幫我白話解說**可由唯讀首席成員產出結構化白話說明且不自動核准；在 1280、820、390、320px 皆無水平捲動；按**改在保護範圍內處理**即送出引導式拒絕。 |
| 沙盒外多行腳本預設收合預覽並可展開；安全被擋資料夾可一鍵加入保護資料夾而不離開沙箱 | Claude Code | 6 行沙盒外腳本（`e2e:approve=outside-long`）預設預覽 2 行，點**查看完整指令**可展開核對，按**允許**照常執行；被擋在安全外部資料夾的指令（`e2e:approve=blocked`）顯示該資料夾標籤與**開放「other」並留在保護範圍內**按鈕，點選後將該資料夾加入 `extraCwds`（下一輪生效）並拒絕沙盒外執行。 |

## 使用者自己執行的指令

[`interactive.spec.ts`](specs/interactive.spec.ts)：agent 請使用者從卡片自己執行的指令（假 CLI 回覆結尾的 `<interactive>` 區塊，`e2e:interactive`）。在 macOS 與 Linux 上會真的執行（`/bin/sh`）：假 CLI 的指令會印出一個連結和一組代碼、要求輸入密碼，再印出它讀到的內容；用 `e2e:interactive=askpass` 時，改為透過密碼小幫手詢問（`$SUDO_ASKPASS`，和 `sudo -A` 執行它的方式一樣）。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 使用者啟動 agent 請他執行的指令，隱藏輸入內容，再把遮蔽後的輸出送給團隊 | Claude Code | 回覆的文字裡沒有 `<interactive>` 標籤；卡片說明原因，也說明它在所有 agent 的沙箱之外執行，預設在它自己的空資料夾裡。按**啟動**後執行：從它的輸出挑出連結和代碼（`ABCD-1234`），到了要密碼的提示時，「隱藏我輸入的內容」會自動勾選（欄位是密碼欄位）。輸入的那一行由程式印出，但已遮蔽（`Got ••••`）；卡片顯示它以結束碼 0 結束，從不顯示那個值。**把輸出送給團隊**會把它當成使用者的回答貼出，假 CLI 接著道謝；對話裡保存的是遮蔽後的輸出，從不含那個值。Windows 上略過。 |
| 它的密碼小幫手像 `sudo -A` 的那樣，在卡片上要一行隱藏的內容 | Claude Code | 小幫手的問題連同一個隱藏欄位出現在卡片上；**回答**把那一行交給程式，程式印出時已遮蔽（`helper got ••••`）。**再執行一次**會重新啟動，**取消執行**會停止它（卡片會說明）；沒有送出時，agent 拿不到任何內容，對話裡也從不含那個值。Windows 上略過。 |
| 在原生 Windows 上，卡片說明那裡不能執行 | Claude Code | 卡片說明原生 Windows 上還不能從卡片執行指令，也沒有**啟動**。只在 Windows 上執行。 |

## 背景工作

[`jobs.spec.ts`](specs/jobs.spec.ts)：成員用 Harness Relay 的 `job_start` 工具啟動背景工作（`e2e:mcp=job_start`，參數是訊息裡的 JSON），回覆裡的工作卡片一路跟著它，直到它結束時叫醒成員。背景工作預設開啟；測試用的伺服器啟動時把它關掉（`RELAY_BACKGROUND_JOBS=off`，`support/relay.ts`），讓其他測試的成員不會因此拿到 Harness Relay 的工具，最後一個測試讓伺服器照新安裝的樣子開著它。前兩個測試在原生 Windows 上略過，因為背景工作需要 `/bin/sh` 和 Harness Relay 自己的沙箱：在 Windows 上它們只在 WSL2 裡執行，和在 Linux 上一樣。最後一個在那裡也會執行，檢查這一列在那裡怎麼說。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 在工具庫開啟後，工作卡片跟著工作，結束時叫醒啟動它的成員 | Claude Code | `#/settings/tools/jobs` 打開「設定 → 工具 → 工具庫 → **背景工作**」，上面說明環境變數讓它保持關閉；勾選**讓成員啟動背景工作**，用這一列自己的**儲存**（在那之前停用）存下後，這一列顯示**已儲存**，`GET /api/jobs/settings` 回報已開啟、來源是儲存；完全存取時不必問就啟動，卡片說明它不經沙箱執行，之後顯示**成功**和它的 `metrics.json`（`score`，0.9）；標著**Harness Relay 送出**的訊息叫醒 Claude，它的第二則回覆回應這則訊息，卡片顯示**已叫醒 Claude**。 |
| 低於完全存取時先問使用者，工作在沙箱裡、沒有網路地執行，只寫入自己的結果 | Claude Code | 編輯模式的對話：核准卡片問要不要啟動背景工作；允許後，卡片說明它在 Harness Relay 的沙箱裡執行；它寫得進結果資料夾（`written`），但寫不進工作目錄，所以以**失敗**結束；因為要求不叫醒成員，卡片顯示**沒有叫醒成員**，也沒有第二則回覆。只在 Harness Relay 自己的沙箱能運作的地方執行。 |
| 新的伺服器預設開啟，在工具庫關掉後就維持關閉 | — | 環境沒有設定 `RELAY_BACKGROUND_JOBS` 的伺服器（測試的伺服器都設成 `off`）：實驗室不提背景工作；它那一列寫著**預設開啟。**，**讓成員啟動背景工作**已勾選，沒有提到環境變數，`GET /api/jobs/settings` 回報預設開啟；取消勾選並儲存後，回報已關閉、來源是儲存，重新載入仍是未勾選。在原生 Windows 上，這一列改為說明這台電腦不能使用、要在 WSL2 裡執行 Harness Relay，勾選框未勾選且停用，**儲存**也停用；API 仍回報預設開啟，並附上不能執行的原因。 |

## 檔案與修改

[`files.spec.ts`](specs/files.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 編輯模式下 agent 修改檔案，聊天中顯示改了什麼 | Claude Code | 檔案在工作目錄裡，工作目錄也變成 git repository；變更卡片列出它，並能打開這一回合的 diff：檔案一個區塊，預設收合（顯示狀態、路徑與 `+1`，看不到它的行；只有一個檔案時沒有「Expand all」），點一下展開顯示新增的那一行，再點一下收合。在**檔案**裡，麵包屑只寫資料夾名稱（工作目錄自己的名稱，再來是 `notes`），不顯示完整路徑；`notes` 寫著 Claude 剛剛修改了裡面的檔案，`README.md` 寫著尚未修改，`plan.md` 寫著剛剛由 Claude 修改，前面一顆 Claude 顏色的點；**⋯ → 複製路徑**（Copy path）複製資料夾的完整路徑，按 Escape 先關掉選單（焦點回到 ⋯），再關掉「檔案」。 |
| 回覆做出的文件有成果卡，程式碼沒有 | Claude Code | `e2e:write=notes/summary.md`：在修改清單上方，一張名為 *summary.md* 的卡片，寫著 *MD · 33 B* 與開頭一行（*Written by Claude (Claude Code).*；比卡片長得多的一行留在卡片內、以 … 截斷，1280 與 390px 都一樣），有**下載**（Download，「檔案」對 `notes/summary.md` 的下載）和**開啟**（Open），按了在「檔案」面板打開它。之後只寫了 `src/fix.ts` 的回合，修改清單列出它，但沒有卡片。 |
| PDF 在「檔案」裡逐頁顯示，回覆做出的 PDF 在成果卡上顯示開頭幾行 | Claude Code | `e2e:pdf=notes/report.pdf`（假 CLI 寫的兩頁 PDF，`e2e/fake-cli/lib/pdf.cjs`）：成果卡預覽第一頁的三行，由 pdf.js 讀出，寫著 *PDF ·*；按**開啟**（Open）顯示 *2 pages*，兩頁都是 canvas，第一頁畫上了文字，沒有**編輯**（Edit）。不是 PDF 的 `broken.pdf` 說明無法在這裡看，附**下載**（Download）。 |
| 回覆連結的影片或音檔在連結下方播放，「檔案」也能播放音檔 | Claude Code | 回覆連到一個 WAV 檔（測試寫的二十秒音調，`e2e/support/media.ts`）、一個不是影片的 `.mp4`，以及不存在的 `gone.wav`：每個連結仍然下載它的檔案，旁邊的**播放**（Play，讀屏名稱 *Play voice.wav*，之前什麼都不載入）一按就在連結下方播放（正在播放、時間往前走；WebKit 只在使用者的手勢中才播放聲音，也一樣），按鈕改寫**收合**（Hide player，讀屏名稱 *Hide player for voice.wav*，控制那個播放器）。團隊下一輪回答時，那個播放器仍然開著、繼續播放，是同一個元素（回覆的連結不會重新建立）；下一則回覆的連結排成表格（`e2e:links=table`），在儲存格裡打開的播放器寬 240，不會被擠到只剩播放鍵。**收合**把播放器收起來。壞掉的影片在播放器的位置寫 *⚠ Can't play clip.mp4*。在「檔案是否存在」的檢查回來之前（測試把它擋住）按 `gone.wav` 的**播放**，打開的播放器會在檢查回答*不存在*時，連同**播放**一起收掉。在**檔案**裡，WAV 用瀏覽器自己的控制列播放（長二十秒），附**在新分頁開啟**（Open in a new tab）與**下載**（Download）；不是聲音的 `.mp3` 寫 *This file can't be played here.*，附**下載**。 |
| 唯讀對話中不會寫入任何檔案 | 各一 | Claude Code、Muse Code 與 Pi 執行時沒有檔案工具，Copilot 的寫入被它的沙箱拒絕（唯讀對話中每個工作目錄在那裡都是唯讀），都沒有卡片；其他的會詢問，然後被拒絕（Antigravity 接著結束它的回合）；沒有寫入檔案，也沒有變更卡片。CLI 只能以完全存取執行的地方跳過。（使用者允許的寫入仍然寫不進資料夾：見 [Harness Relay 自己的沙箱](#harness-relay-自己的沙箱)。） |
| 自動拒絕的唯讀對話中，Grok 說明原因 | Grok | 工具的錯誤寫著唯讀模式下不允許。 |
| 每個 CLI 都能在編輯模式寫檔，每一回合各自記下變更 | 兩個團隊 | 每位成員寫自己的檔案（`<cli>.txt`），每則回答的變更卡片都列出它。在這裡只能以完全存取執行的 CLI，在自己的對話中以完全存取執行。 |
| 平行模式中每位成員在自己的 worktree 工作，可以套用其中一份結果 | Claude Code、Codex | 兩張變更卡片都寫著「in worktree」，工作目錄裡什麼都沒有，直到按**套用到資料夾**（Apply to folder）帶進 Codex 的檔案。 |
| 這段期間在同一個資料夾寫入的第二個對話在自己的 worktree 裡工作，按「套用」帶進它的修改 | Claude Code、Codex | Claude Code 的對話正在資料夾裡寫入時（很慢的回覆，`e2e:slow`），送到那裡的 Codex 對話不會被拒絕：一則說明指出是哪個對話正在修改資料夾，它的卡片寫著「in this chat's worktree」，資料夾裡什麼都沒有，**檔案**（Files）列出 **This chat's worktree**，裡面的 `second.txt` 寫著剛剛由 Codex 修改，打開後說這份檔案在那裡不能改（只能讀），沒有**編輯**。第一個對話寫入期間**套用**會被拒絕並說明原因；停止它之後，套用就帶進 Codex 的檔案，有一則說明，卡片上也不再有套用。 |
| 檔案瀏覽器顯示工作目錄並預覽檔案 | Claude Code | **檔案**（Files）列出專案，**上一層**（Up one level）是畫成圖示的彎箭頭（不是容易看成上傳的 ↑），在工作目錄本身停用、進入 `src` 後可按；`src/hello.ts` 打開後顯示程式碼，並以 TypeScript 上色（關鍵字與型別各有自己的 class）。**複製內容**（Copy contents，提示為 *Copy everything in hello.ts*）照磁碟上的原樣複製檔案，並短暫顯示 *Copied*；CSV 的 CRLF 換行照原樣複製。不是文字的檔案說無法在這裡看，原處放著**下載**（Download）；它、PNG 圖片、空檔案與 Latin-1 檔案（*é* 顯示成 �）都沒有**複製內容**；檔案重新載入失敗後（刪掉後按**重新整理**）也沒有，也沒有**編輯**。開啟存成單行的 Jupyter 筆記本會顯示排版後的 Markdown、上色的程式碼及已儲存的輸出，也檢查內嵌圖片、展開最後幾格（在這個寬螢幕上，列表留在檔案旁、標題照舊，沒有**返回列表**，筆記本在自己的框裡捲動，預覽區本身不捲），以及檔案過大時改顯示部分原始內容。在 800px 寬、用滑鼠的視窗裡，列表和檔案輪流顯示，120 行的程式碼檔和手機上一樣整頁捲：預覽區捲動，程式碼框上下左右都不捲（長行換行），動作看得到。「原始內容」與「編輯」顯示原本的 JSON；筆記本顯示預覽時，**複製內容**複製的也是這份 JSON，編輯時與筆記本大到無法完整顯示時則沒有這個按鈕。重新整理時若筆記本不完整，會改顯示原始內容。按 Escape 關閉。 |
| 檔案裡沒有東西會左右捲動，任何寬度都一樣：程式碼在行號旁換行，太寬的表格一列一張卡片 | Claude Code | 在 320、390、768 與 1280px，一個長行的程式碼檔、以 CRLF 行尾存的十六欄 CSV（兩行，中間沒有空白列）、一個 Markdown 檔（十六欄的表格、兩欄的表格、只有十六欄標題列的表格（標題一格接一格顯示）和很長的程式碼區塊），以及筆記本裡很長的程式碼格（和 40 個儲存格之後的十六欄表格）：「檔案」與頁面都沒有東西左右捲動，也沒有比能捲的範圍還寬的東西。程式碼第一行換成好幾列，行號（頁面畫的）只在第一列，程式碼的文字就是檔案的文字，不含行號；十六欄的表格一列一張卡片，每格以欄名標示（`data-label`），標題列藏起來，兩欄的表格仍是表格。在 390px，切到原始碼再回到預覽、字型載入完成時（以加寬的標題代替）、表格的格子自己改變時（加上欄位，如稍後才排好的數學式），以及按「再顯示 1 個儲存格」顯示筆記本裡的表格時，表格都會重新量過。回到 1280px，編輯時長行也換行。 |
| 檔案的「複製內容」在任何寬度都讓動作排成一行：寫出名稱、只留圖示，或收進 ⋯（2 個情境，英文與中文） | Claude Code | 在「檔案」打開 Markdown 檔（編輯、預覽／原始內容、複製內容、下載、重新整理與 ⋯），寬度從 1280 縮到 561px，經過面板在對話旁最窄的寬度（821–940px），再回到單欄：每個寬度的動作都在這一行裡排成一行，預覽與原始內容完整，檔名與它下面那行說明至少 12rem 寬（旁邊放不下時動作排到它下方）；**複製內容**在這一行（1280px 寫出名稱；只留圖示時螢幕閱讀器與提示仍有名稱）或在 ⋯ 裡，不會兩邊都有，⋯ 的選單在畫面內；而且在這些寬度之間它會移動，而不是一直寫出名稱把這一行擠成兩行。接著把頂列設成剛好容納寫出名稱的動作：寫出名稱、一行；少四分之一個像素（頁面縮放時的寬度）：只留圖示或收進 ⋯，仍是一行。顯示 *Copied*（勾比較大）時面板重新繪製（在篩選框打字），它仍寫出名稱。只留圖示時，它和旁邊的**編輯**一樣高。 |
| 資料夾可下載成 ZIP 檔，裡面沒有 .git | Claude Code | 工作目錄的 ZIP（`work.zip`）剛好包含它的檔案與內容，沒有 `.git`；某個資料夾自己的 ZIP（`src.zip`）只有那個資料夾。 |
| 太大而無法整個壓縮的資料夾，改為提供不含 git 忽略的檔案 | Claude Code | 一個長度設為超過 1 GiB、但沒有真的寫入的被忽略檔案（Windows 上仍會佔用磁碟空間）讓資料夾太大：拒絕時不下載任何東西，接受時得到不含被忽略資料夾的 ZIP。 |
| 在「檔案」中編輯並儲存文字檔，儲存時檔案已有較新版本會提議重新載入 | Claude Code | 在唯讀對話中，`queue.csv`（CRLF 換行）用**編輯**（Edit）打開，文字框取得焦點，有修改之前**儲存**（Save）不能按，修改後顯示**尚未儲存**（Not saved）；存檔後檔案多了新的一列且保留 CRLF 換行，預覽也顯示出來。編輯期間磁碟上的檔案被改過時，Ctrl+S（⌘S）會被拒絕並說明檔案已改變，檔案維持另一方寫入的內容；**重新載入**（Reload）把新版本放進文字框，再存一次就會保留。有未儲存的修改時按 Escape 會先用對話框共用的問題詢問（**要放棄剛輸入的內容嗎？**，焦點在**繼續編輯**）；在那裡按 Escape 會保留修改，「檔案」也還開著；按**取消**（Cancel）再按**放棄**（Discard），檔案維持原樣。 |
| 新檔案與上傳的檔案放進目前所在的資料夾，同名檔案確認後才取代 | Claude Code | 在 `src` 裡：**新增檔案**（New file）拒絕 `a/b.md` 並說明原因，接著建立 `notes.md` 並在編輯器中打開，存入它的內容。選了兩個檔案，其中一個是 `hello.ts`：拒絕取代時只上傳 `photo.png`（**Uploaded 1 file.**），`hello.ts` 維持原樣；再選一次並同意，就會取代它。拖放到列表上的檔案（`dragenter` 顯示放置區域）會放進 `src`。 |
| 從選單或拖放上傳資料夾到「檔案」，保留子資料夾與空資料夾、略過 .git 並確認取代 | Claude Code | 上傳按鈕打開包含**檔案…**（Files…）與**資料夾…**（Folder…）的選單（方向鍵移動焦點，按 Escape 只關閉選單並把焦點放回按鈕，「檔案」保持開啟）。選取空資料夾會說明沒有檔案可上傳（WebKit 除外）。選取 `site/` 會上傳巢狀檔案（`index.html`、`css/style.css`）並略過 `.git`；再次上傳含修改檔案與新檔案的 `site/` 時，拒絕會略過衝突檔並上傳新檔，同意則取代。拖放含巢狀檔案、空子資料夾與 `.git` 的資料夾會寫入檔案、建立空子資料夾並略過 `.git`。 |
| 有任務在資料夾寫入時，儲存要等它結束 | Claude Code | 在可編輯模式的對話中，緩慢的回覆（`e2e:slow`）執行期間儲存會被拒絕，說明有任務正在改動資料夾裡的檔案，文字留在文字框裡；停止任務後，同樣的儲存就會成功。 |
| 在「檔案」中確認後刪除檔案與資料夾，預覽中的檔案跟著關閉 | Claude Code | **刪除 scratch.txt** 會先詢問（「刪除後無法復原」）：拒絕時檔案留著；同意後它從列表和磁碟上消失，並有狀態訊息說明。預覽中開著 `drafts/b.md` 時，**刪除 drafts** 會詢問是否刪除資料夾和裡面的所有東西，整個刪除，預覽回到 **選一個檔案，就能預覽。** |
| 附加到訊息的資料夾以路徑交給 agent，不含 .git 與 node_modules，並可下載成 ZIP 檔 | Claude Code | 迴紋針的選單提供 **檔案…** 和 **資料夾…**（焦點在第一個，方向鍵在兩者間移動，Escape 關閉選單並把焦點放回迴紋針；在迴紋針上按向下鍵會打開選單，點選單外面會關閉）。透過 **資料夾…** 選取空資料夾時，會說明裡面沒有可以附加的檔案（WebKit 除外，Playwright 在那裡無法給資料夾選擇器空資料夾）。透過 **資料夾…** 選取一個含有 `.git` 與 `node_modules` 的資料夾，會顯示成一個寫著 2 個檔案的標籤，它的提示文字列出略過的項目；agent 的提示詞把它列成 `site/`（2 個檔案的資料夾）並附上路徑，檔案都在那裡，`.git` 不在；送出的訊息標籤寫著 2 個檔案，下載的 `site.zip` 裡有資料夾的兩個檔案。 |
| CSV 與 TSV 檔以表格預覽，支援預覽／原始內容切換、複製原始內容、分批載入、截斷處理與無法解析回退 | Claude Code | 在「檔案」打開 `.csv`（含引號逗號、換行、跳脫引號與 CRLF）與 `.tsv`（含 Unix 未跳脫引號退回），驗證預設顯示表格與列數／欄數、預覽表格時按**複製內容**會複製原始檔、可切換**預覽**／**原始內容**、超過 100 列分批顯示並可按「再顯示」載入、超過 512 KB 的截斷 CSV 顯示警告與表格且隱藏複製與編輯、引號未閉合的損毀 CSV 回退原始內容並顯示提示。 |
| Office、OpenDocument、RTF 與 Apple iWork 檔案可本地預覽並明確說明與原生 Office 的差異，成果卡亦顯示開頭摘要 | Claude Code | 在「檔案」開啟 `.docx`、`.xlsx`、`.pptx`、`.odt`、`.ods`、`.odp`、`.rtf` 與 `.pages`：確認每個預覽頂端皆顯示 `role="note"` 的 `.office-notice` 說明與原生 Office 差異、隱藏**編輯**／**複製內容**／**原始內容**（含 `.rtf`）、切換多工作表分頁、呈現投影片卡片與備忘稿、顯示 iWork 內嵌封面預覽圖、驗證加密與損毀檔案的回退說明與**下載**鈕，並確認成員回覆產生的 `.docx` 在成果卡顯示開頭 3 行且點擊後於「檔案」開啟。 |

## 應用程式預覽

| 情境 | CLI | 驗證內容 |
| --- | --- | --- |
| 從「檔案」試用靜態網站 | Claude Code | 資料夾會直接開啟並載入 JavaScript 模組，全程不需設定 Docker。網頁出現後，工具列有**重新整理**、**在新視窗開啟**與**發布**，步驟（準備 → 建置 → 啟動）也不見了。修改原始檔後重建可以看見新頁面。錯誤與原本的草稿一起保留，手機上可以回到仍在執行的預覽。停止後 frame 移除。 |
| 「預覽已開啟。」在它那一行的正中間，介於摘要列的線和頁面之間（2 個情境，英文與中文） | Claude Code | 從「檔案」預覽一個靜態網站，頁面的時鐘停住讓那一行留著：它從摘要列的線一直延伸到頁面，沒有外距，字（從截圖的像素量）離上緣和離下緣一樣遠，差距在 `inLineTolerance()` 以內。 |
| 桌面 app 視窗裡的「在新視窗開啟」 | Claude Code | user agent 帶著 Electron 的名稱，`window.open()` 也像 app 的視窗那樣回傳 null（它的防護會拒絕空白頁，並把不是伺服器的網頁交給預設瀏覽器開啟）：**在新視窗開啟**（Open in new window）的提示說明會在預設瀏覽器開啟，頁面不先開空白分頁，而是直接開啟預覽的一次性網址（`_blank`、`noopener,noreferrer`），也不說彈出式視窗被擋下；另一個沒有登入 Relay 的瀏覽器，用這個網址就能打開網頁。 |
| 大到無法整個複製的工作目錄最上層的網頁 | Claude Code | 旁邊的資料夾有 4,097 個檔案時，在工作目錄最上層按 **Preview this folder**，會開啟它的 `index.html` 並帶著它引用的樣式表（標題是紅色），面板說明只帶了網頁和它引用的檔案。 |
| 平行成員回覆中的同名檔案 | Claude Code、Codex | 手機上，團隊寫出的網頁不會自動打開，改由卡片提供。每個連結可繼續下載，預覽則開啟該成員自己的版本。在 320 CSS 像素寬的手機上，內嵌網頁能使用整個面板寬度，標題列按鈕也都在畫面內。 |
| 團隊做出的應用程式自動打開 | Claude Code | 還沒有應用程式時，頂端的 **預覽** 停用並說明原因。假 CLI 在編輯模式寫出 `site/index.html`：這一輪結束後面板自動打開並開始預覽，訊息框保留焦點，**預覽** 呈按下狀態。來源與按鈕收成一列，顯示資料夾與 agent，可展開與收起。回覆後的卡片提供這個應用程式。**在新視窗開啟**（提示說明是瀏覽器的，不是桌面 app 的）在按下的當下、伺服器給出網址之前先開一個空白分頁，再在裡面開啟網頁，與 Relay 的頁面切斷關係，可以自己重新整理。**預覽** 會隱藏面板，再按一次顯示同一次執行；關閉後可從卡片重新開始。重新載入後不會自動打開，按 **預覽** 才開啟；下一個問題送出後卡片收起。點預覽 iframe 裡的頁面會收起已展開的 ⋯ 選單。 |
| 應用程式只自動打開一次，也不會蓋過其他預覽 | Claude Code | 從「檔案」開著預覽時，團隊寫出的網頁只出現在卡片裡，面板保留使用者的網頁。另一個應用程式會自動打開；關閉後，下一輪修改同一個資料夾時不會再打開，改由卡片提供。 |
| 團隊做出的 Dockerfile 在完全存取以外會等待 | Claude Code | 假 CLI 在編輯模式寫出 `api/Dockerfile`：面板打開並顯示資料夾與 **開始預覽**，說明建置可以連上網路，不會詢問 Docker 也不會開始預覽。 |
| 團隊做出的應用程式無法在預覽中執行 | Claude Code | 假 CLI 寫出 `snake/main.py`，沒有能執行它的東西：面板不會打開，頂端的 **預覽** 維持停用；卡片寫著「The app in snake cannot be previewed yet」和原因，按 **Ask @Claude to fix it** 會把請求放進訊息框。送出後卡片就消失。 |
| 聊天與面板之間的分隔線 | Claude Code | 在網頁的 frame 上拖曳時，面板縮小相同的寬度，聊天跟著調整；向左方向鍵會加寬；聊天至少保留 360 像素，此時有每日自動任務的對話仍可點開 ⋯ 選單；寬度在重新載入後保留，按兩下恢復預設寬度。 |
| 在對話旁展開的互動畫面和預覽面板一樣寬，窄螢幕上是對話框 | Claude Code | 回覆裡的畫布（`e2e:canvas`）按 **Expand to panel**：在 1600px，面板（region）以預覽的預設寬度打開，畫面已畫出，和聊天之間沒有空隙；把它的分隔線拖過聊天的 360 像素，其餘寬度全給面板（超過 55vw；以前停在 55vw，聊天卻照樣讓出空間，兩者之間留下一塊空白），分隔線留在面板邊上；再往右拖，面板縮小相同寬度，向左方向鍵會加寬，聊天每次都跟著調整；寬度在重新載入後保留（對話旁的面板共用同一個寬度），按兩下恢復預設寬度。在 800px 它是占滿整個視窗的對話框，沒有分隔線，**Close** 在畫面內，按 Escape 關閉。拖曳都沿著輸入框那一行，不經過任何 frame。 |
| 互動畫面側邊面板支援預覽／程式碼切換、版本歷史自動跟進、SVG 切換、頂列重開與執行錯誤回報 | Claude Code | 新回覆的 `e2e:canvas` 在寬螢幕自動開啟側邊面板，可切換 **Preview**／**View code**（語法上色）與 **Mobile**／**Fit** 寬度；第二版（`e2e:canvas=v2`）自動跟進至 v2 並以前後版本按鈕在 v1／v2 間切換；獨立的 `e2e:svg` 安全渲染為圖片並加入側邊面板切換選單；關閉後可由標題列 **Views** 重新開啟；拋出執行錯誤的畫布（`e2e:canvas=err`）顯示錯誤列，按 **Ask @Claude to fix** 將錯誤填入輸入框而不自動送出。 |
| 使用者可直接手動編輯互動畫面並框選內部區域標記團隊成員處理 | Claude Code、Codex | 切到側邊面板 **Edit** 直接編輯 HTML，顯示 **Edited** 並即時套用到 **Preview**，可將修改（`<artifact_edit>`）填入輸入框交給標記成員並用 **Reset** 還原原版；按 **Point & ask** 點選沙盒畫布內的元件（不顯示填入輸入框按鈕），於標記列預覽圈選截圖縮圖與語音麥克風按鈕，按 **Reselect** 會清除畫面內所有選取框，重新選取並標記 `@Codex` 送出 `<artifact_annotation>` 後在對話泡泡以 `.msg-annotation` 呈現提問與圈選截圖且不重複列於 `.msg-attachments`，由 `@Codex` 回覆 v2 且側邊面板同步切至 `v2 / 2`。 |
| 使用者可在應用程式預覽直接編輯檔案並用圈選提問標記團隊成員處理 | Claude Code、Codex | 在應用程式預覽切到 **Edit** 直接編輯 `index.html`，透過版本檢核寫檔 API 儲存並自動重新建立快照更新預覽；按 **Point & ask** 點選 `p-*.localhost` 預覽 iframe 內元件（不顯示填入輸入框按鈕），於標記列預覽圈選截圖縮圖與語音麥克風按鈕，按 **Reselect** 清除畫面內所有選取框，標記 `@Codex` 送出 `<preview_annotation>` 後於 `.msg-annotation` 呈現提問與圈選截圖且不重複列於 `.msg-attachments`，由 `@Codex` 寫入更新後的網頁，已開啟的應用程式預覽會自動重新整理顯示最新結果。 |
| 繁體中文應用程式預覽顯示「圈選提問」並支援在桌機與 320px 手機單純提問 | Claude Code、Codex | 在繁體中文介面開啟應用程式預覽，確認顯示 **圈選提問** 按鈕、圈選截圖縮圖、語音麥克風按鈕與提問／調整提示、320px 窄螢幕無橫向溢位，並透過 `<preview_annotation>` 標記 `@Claude` 單純提問（於 `.msg-annotation` 呈現提問與截圖）而不要求改檔。 |
| 圈選提問支援語音輸入（錄音中按 Escape 只取消錄音不退出）並於對話畫面直接呈現提問與圈選截圖 UI | Claude Code、Codex | 同時於 `HtmlWidgetPanel` 與 `AppPreview` 測試圈選提問語音輸入流程：驗證錄音中按 `Escape` 只取消錄音而保留圈選模式與選取範圍、語音轉文字後帶入提問欄並送出，確認對話泡泡以 `.msg-annotation` 直接呈現語音提問文字與可載入的圈選區域截圖 `<img>`（不於 `.msg-attachments` 重複顯示）。 |
| 應用程式預覽工具列在桌機、平板與手機寬度的中英文介面皆維持四顆按鈕同一列對齊 | Claude Code | 在繁體中文與英文介面開啟靜態預覽，逐一量測 1280px、1024px、768px、412px、390px、360px 與 320px 寬度，確認 **圈選提問**、**重新整理**、**在新視窗開啟** 與 **發布** 嚴格排在標題下方的同一列、等高且垂直置中、彼此不重疊，頁面與面板零橫向溢位；繁體中文自 360px 起（英文自 768px 與 1280px 桌機分割面板起）四顆完整顯示不需捲動，更窄手機或將桌機分割面板拉窄至 320px 時會套用容器查詢並在原處橫向捲動，讓 **發布** 可順利捲入畫面。 |
| 從回覆開啟 npm 專案 | Claude Code | 自動啟動後端。Relay 在檢查 Docker 前就會指出缺少的 lockfile：準備沒有完成，在步驟上標出，附上**重試**，原因收在**詳細資訊**；可將錯誤放入草稿並標註該成員。關閉正在啟動的預覽會清除遲到的結果。 |
| 建置時缺少 Docker | Claude Code | 取消設定後預覽仍為停止狀態，原處說這個預覽需要 Docker，旁邊有**設定 Docker**。選擇安裝 Docker 才會啟動安裝。模擬的引擎就緒後，預覽只會啟動一次建置。 |
| 團隊做出的 npm 專案，缺少 Docker | Claude Code | 假 CLI 在有建置指令的專案底下寫出 `web/public/index.html`：面板開啟這個專案（`web`），提供 **設定 Docker**，在使用者要求前不打開它的對話框，也不開始任何東西。 |
| 已安裝的引擎尚未就緒 | Claude Code | 可重新檢查已停止的引擎。引擎就緒後，同時有兩種 npm 指令的專案只會啟動後端一次。 |
| 從登入後的面板建置前端與執行 SQLite 後端 | Claude Code | 啟用 `E2E_PREVIEW_DOCKER=1` 且本機有能執行 Linux 容器的 Docker 時，從兩個專案連結直接預覽，先檢查前端建置的 HTML，再用另一個專案的後端 API 儲存資料。重新整理後資料仍在，重建後變回空白，停止後關閉 frame。 |
| Dockerfile 的容器預覽（模擬） | Claude Code | 用模擬的引擎與終端機串流：面板說明應用程式沒有網路，應用程式提供網頁時開啟網頁，且不會傳訊息給還沒載入網頁的 frame（透過 CDP 讀取 Chromium 自己的記錄），終端機顯示建置與應用程式的輸出，提供正在執行的指令，送出按鍵（手機上面板是對話框時，Escape 與 Tab 也一樣），並能原樣、用修改後的指令列，以及以 shell 再執行一次。 |
| 容器建置失敗（模擬） | Claude Code | 從「檔案」開啟 compose 檔：建置失敗時說明，不提供再執行一次，終端機最後幾行（去掉顏色）連同原本的草稿放進回報。 |
| 終端機重新連線時預覽已不在（模擬） | Claude Code | 串流結束，重新連線找不到預覽：面板不再提供再執行一次，也不再顯示重新連線。 |
| 「預覽這個資料夾」只對符合條件的資料夾顯示，無啟動腳本的 package.json 仍提供 Dockerfile 提示 | Claude Code | 不含 `index.html`、`package.json`、`Dockerfile` 或 compose 檔的資料夾（僅有 `README.md` 的根目錄、純 Go 資料夾、名為 `Dockerfile` 的子資料夾、僅含 `about.html` 的資料夾）皆不顯示 **預覽這個資料夾**，但點開 `about.html` 仍可按單檔 **預覽應用程式**；含空 `package.json` 的資料夾會顯示 **預覽這個資料夾**，點擊後顯示提示與 **請成員加上 Dockerfile** 草稿，補上 `index.html` 後按 **重試** 即可開啟預覽。 |
| 透過 Docker 執行的 WebSocket 應用程式 | Claude Code | 啟用 `E2E_PREVIEW_DOCKER=1`：沒有任何函式庫的 Node WebSocket 伺服器，它的網頁經由預覽自己的 origin 連到 `/live`，送出 ping 後顯示伺服器的回答，瀏覽器的 Cookie 不會到達應用程式。 |
| 透過 Docker 執行 Python 的 Dockerfile 應用程式 | Claude Code | 啟用 `E2E_PREVIEW_DOCKER=1`：面板先顯示終端機，再顯示網頁；網頁沒有網路，由映像檔 `EXPOSE` 的 port 提供；終端機有伺服器的輸出。 |
| 透過 Docker 執行終端機程式 | Claude Code | 啟用 `E2E_PREVIEW_DOCKER=1`，從「檔案」開啟：出現提示，輸入得到回應，顯示結束代碼；修改後的指令會帶參數再執行，以錯誤結束時放進回報，**開啟 shell** 得到設有 `PORT` 的 shell。 |
| 透過 Docker 執行有 Redis 的 compose 應用程式 | Claude Code | 啟用 `E2E_PREVIEW_DOCKER=1`：從專案建置的網頁服務在 Redis 健康後用服務名稱連到它，讀到掛載進來的專案檔案，套用變數的預設值，且連不到外部，也沒有通往這台電腦的閘道。停止後，帶它標籤的東西都不會留下：容器、網路、映像檔，以及 Redis 的匿名 volume。 |
| 專案頁「檔案」面板可直接預覽靜態 HTML，且不顯示綁定對話的控制項 | Claude Code | 在專案首頁開啟「檔案」，確認含 `index.html` 的根目錄顯示 **預覽這個資料夾**、進入不含符合條件檔案的 `notes` 子資料夾時隱藏該按鈕且不留空白 `.file-actions` 列，接著預覽 CSV 表格、點開 `index.html` 後按 **預覽**：關閉「檔案」並在專案頁旁開啟應用程式預覽，工具列僅顯示 **重新整理** 與 **在新視窗開啟**（不顯示圈選提問、發布或編輯頁籤），在 390px 手機上以全螢幕對話框開啟且零橫向溢位。 |
| 遠端預覽網域錯誤直接引導至「設定 → 進階」與網站文件，於 320px／768px／1280px 儲存與清除網域 | Claude Code | 模擬 `POST /api/conversations/:id/preview` 回傳結構化 `preview-remote-domain` 錯誤：確認預覽面板隱藏紅色失敗步驟列與「將錯誤加入訊息」底部列，改以淺顯的 `.app-preview-remote` 卡片附上英文網站文件連結（`https://harnessrelay.app/docs/phone/#app-previews`），點擊 **Open Advanced settings** 後關閉預覽並直達 `#/settings/remote-preview`，即時拒絕含 `https://` 的無效格式、透過真實 `PUT /api/settings/preview-domain` 儲存並正規化專用網域且出現**重新載入頁面**提示、展開步驟清單於 320px／768px／1280px 皆零橫向溢位，最後可清除還原。 |
| 繁體中文觸控裝置的遠端預覽引導與進階設定卡片連結至繁體中文網站文件，具備 44px 觸控目標且於 320px／390px 零橫向溢位 | Claude Code | 在 `zh-TW` 觸控環境（`hasTouch: true`）下驗證 `.app-preview-remote` 與 `#settings-remote-preview` 呈現淺顯繁體中文說明與 `https://harnessrelay.app/zh-TW/docs/phone/#app-previews` 連結、所有按鈕／連結與展開列皆達 ≥ 44px 觸控高度、可一鍵跳轉至**設定 → 進階**，且在 320px 與 390px 皆零橫向溢位。 |
| 遠端預覽 DuckDNS／Cloudflare 一鍵自動設定與三步自動驗證於 320px／768px／1280px 運作順暢 | Claude Code | 在偵測到 Tailscale（`100.101.20.30`）時開啟 `#/settings/remote-preview`，確認預設顯示**一鍵自動設定**與私有 IP 提示、可於 DuckDNS 與 Cloudflare 間流暢切換、執行一鍵自動設定後顯示生效的自動 HTTPS 網址（`https://*.my-relay.duckdns.org:8444`）與**重新載入頁面**按鈕、點擊**自動檢查三步驟**顯示 DNS／憑證／回連全數綠燈、展開檢查清單確認推薦網域申請連結（DuckDNS、Cloudflare Registrar、Porkbun）且於 320px／768px／1280px 零橫向溢位，最後可一鍵停用並清除。 |

## 發布應用程式

對這台電腦上 Render 與 Neon API 的替身（`support/cloud.ts`，伺服器透過 `RELAY_RENDER_API_URL` 與 `RELAY_NEON_API_URL` 連到它）和假的 `gh` 測試；假的 `gh` 會在伺服器的 git 推送的資料夾裡（`RELAY_PUBLISH_GIT_DIR`）把每個私人儲存庫建成 bare 儲存庫。用的是靜態網站，所以不需要 Docker。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 設定、一鍵發布、更新與取消發布 | Claude Code | 在 **設定 → 進階 → 發布到雲端** 裡，錯的 Render 金鑰被拒絕，對的金鑰保存後只顯示遮蔽的結尾與它的工作區，選了區域，Neon 的金鑰保存後顯示組織，任何金鑰都不顯示；每一區都連到網站上它的設定說明（網址正確、在新分頁開啟）。從「檔案」預覽靜態網站：**發布** 顯示計畫（私人儲存庫 `relay-test/site`、免費靜態網站、名稱），確認公開後才能按 **發布**，接著顯示各個步驟直到上線（進行中的步驟會轉動 app 的標誌，上線後沒有步驟再轉），附上網址與儲存庫的連結。Render 從只含預覽頁面的儲存庫建立靜態網站，沒有建立 Neon 專案。**發布更新** 推送第二個 commit，並在同一個網站上部署。設定列出這個應用程式與它的網址，**取消發布** 會移除它的服務並保留儲存庫。 |
| 缺少設定與改變的檔案 | Claude Code | 沒有設定時，對話框列出 Render 的金鑰並連到設定，即使確認了公開，**發布** 仍無法按。預覽的頁面改變後，對話框說明預覽之後檔案已改變、要重建預覽；Render 與 Neon 都沒有收到任何請求。 |

## 工作目錄與其他資料夾

[`folders.spec.ts`](specs/folders.spec.ts)：假 CLI 只會寫在真正的 CLI 能寫的地方，所以這些測試能看出對話的資料夾有沒有傳到各 CLI。開源 agent 的假 CLI 會真的寫檔，不屬於它們的地方由 Harness Relay 自己的沙箱拒絕。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 編輯模式下，對話沒有的資料夾碰不到 | 各一（Grok 不在 Windows 上） | 自動拒絕時，隔壁的資料夾不會寫入任何東西：Copilot 與 Muse Code 以外有登入的 CLI 會詢問，然後被拒絕（Antigravity 接著結束它的回合）；Copilot 的寫入由它自己的沙箱不詢問就拒絕，它的回合繼續；Muse Code 的檔案工具不詢問就拒絕，接著試的寫入指令在編輯模式下由轉接器允許，再被它的沙箱拒絕；開源 agent 不詢問就寫，由 Harness Relay 自己的沙箱拒絕。CLI 只能以完全存取執行的地方跳過；Grok 在原生 Windows 上沒有沙箱，所以那裡也跳過。 |
| 寫到對話沒有的資料夾前先詢問，使用者允許後才寫 | Claude Code、Codex、Antigravity | 在「想修改檔案」卡片按**允許**，檔案就寫在那裡。Grok 不在其中，因為它的沙箱照樣會拒絕；Copilot 也不在其中，因為它的沙箱不詢問就拒絕；Muse Code 也不在其中，因為它在那裡什麼都不詢問（它的檔案工具拒絕，它的沙箱拒絕它接著試的指令）；開源 agent 也不在其中，因為沒有任何回答能放寬它們的沙箱。 |
| 在輸入框加入與移除資料夾，對話在所有資料夾中工作 | Claude Code | 在**資料夾**（Folders）輸入的資料夾變成標籤，也能移除；對話存下留下的資料夾，agent 在第一個與第二個寫檔，被移除的沒有。 |
| 各 CLI 在每個資料夾寫檔，變更卡片依資料夾列出 | 各一 | 兩個資料夾各一個檔案：卡片寫著「Changed 2 files」，每個資料夾一組，diff 每個檔案一個收合的區塊，前面是資料夾名稱，「Expand all」全部展開（各自新增的那一行），「Collapse all」全部收合。 |
| 檔案瀏覽器列出每個工作目錄 | Claude Code | **檔案**有**資料夾**（Folder）選單，列出兩個資料夾；第二個顯示它自己的檔案。 |
| 平行模式中每位成員在每個資料夾都有 worktree，套用時全部一起套用 | Claude Code、Codex | 兩則回答在每個資料夾都有 worktree 的變更；**套用**會把 Codex 的檔案寫進兩個資料夾。 |
| 新對話從設定中的預設工作目錄開始 | — | 在**設定 → 進階 → 預設資料夾**存下的資料夾，出現在下一個新對話的輸入框裡。 |
| 桌面版預設 `chats` 資料夾開箱即允許「替我核准」 | — | 以 `harnessrelay/chats` 作為 `RELAY_DEFAULT_CWD` 啟動時，**設定 → 進階 → 預設資料夾**與**新對話**摘要及資料夾標籤都顯示完整路徑、預選**替我核准**不退回唯讀，且在 320px、390px、768px 與 1280px 皆無水平溢出。 |
| 選擇資料夾視窗加入在其中選的資料夾，對話在所有資料夾中開始 | 只在 Linux | **選擇資料夾…**（Choose folders…，假的 `zenity`）加入兩個資料夾；視窗開在最後一個資料夾裡，允許多選，標題是英文；新對話有這三個資料夾。 |
| 在沒有 UTF-8 locale 的伺服器上，以中文開啟選擇資料夾視窗 | 只在 Linux | 視窗標題是中文，並帶 `LC_CTYPE=C.UTF-8`；按取消不會加入任何資料夾。 |

## Harness Relay 自己的沙箱

[`sandbox.spec.ts`](specs/sandbox.spec.ts)：開源 agent 在完全存取以外執行時所在的沙箱（[各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md#harness-relay-自己的沙箱)），以及沒有沙箱、或 CLI 會自己執行專案設定的地方 Harness Relay 怎麼做。開源 agent 的假 CLI 會真的寫檔、真的連到主機，所以它們不能做的事是由真正的沙箱拒絕，而不是假 CLI 自己。需要沙箱的測試只在沙箱能運作的地方執行（macOS，以及裝了 bubblewrap、socat 與 ripgrep 的 Linux），其他地方會跳過並說明原因；設定 `E2E_REQUIRE_RELAY_SANDBOX=1` 要求沙箱一定要能運作時（CI），則改為失敗。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 唯讀對話中，使用者允許的寫入仍然寫不進工作目錄 | Pi 以外的開源 agent 各一 | 在「想修改檔案」卡片按**允許**：假 CLI 寫檔，沙箱拒絕（資料夾在那裡是唯讀的），回答寫著「I may not write out.txt here.」；沒有檔案，也沒有變更卡片。Pi 在唯讀對話中沒有寫檔的工具。 |
| 這次執行不能連的主機會先詢問，拒絕後就不連 | 開源 agent 各一 | `e2e:fetch=http://e2e.example.invalid/`：沙箱的 proxy 在連線前先詢問（所以不需要能解析任何名稱），「想讀取網頁」卡片寫出主機，按**拒絕**後就不連。OpenHands 與 Pi 在編輯模式下詢問，那是它們有工具能連到網址的最低權限。 |
| 在這裡只能以完全存取執行的開源 agent，在完全存取以外不會執行，並說明原因 | 開源 agent 各一 | 在 Windows 上（五個都是）與 Linux 上（OpenCode）：回答的錯誤說它只能以完全存取執行，它的 CLI 也從沒收到 prompt。能在完全存取以外執行的地方跳過。 |
| OpenHands 在完全存取以外需要它的終端機開關 | OpenHands | 開關關掉時（`sandboxTerminal: false`），回答的錯誤說 OpenHands 在完全存取以外只能在沙箱裡有終端機時執行。只在 macOS：Linux 會給沙箱自己的終端機，Windows 則只以完全存取執行它。 |
| agy 啟動前會先詢問專案自己的設定，拒絕後就不會啟動 | Antigravity | 工作目錄裡有 `.agents/mcp_config.json` 時，「想使用工具」卡片寫出它；拒絕後回合不會開始（錯誤說明原因），agy 也從沒收到 prompt。在每個系統上都執行：agy 在沙箱外執行專案的 MCP 伺服器與 hook。 |
| Copilot 啟動前會先詢問專案的 hook，拒絕後就不會啟動，允許後這一輪就會執行 | Copilot | 工作目錄裡有 `.github/hooks/audit.json` 時，「想使用工具」卡片寫出它；拒絕後回合不會開始（錯誤說明原因），Copilot 也從沒收到 prompt；下一則訊息按**允許**後這一輪就會執行，假 CLI 也找到了它開啟 session 時會執行的 hook。在每個系統上都執行：不管沙箱（以及它的 `disableAllHooks`）如何，Copilot 都會自己執行專案的 hook。 |
| Claude Code 啟動前會先詢問專案自己的設定；拒絕後這一輪照樣進行並說明，允許後則載入它 | Claude Code | 工作目錄的 `.claude/settings.json` 裡有 hook 時，「想使用工具」卡片寫出這個檔案和它的 hook；拒絕後這一輪仍會進行，它的回覆說明沒有載入專案自己的設定，替身也是以 `--setting-sources user` 啟動的；下一則訊息按 **允許** 後，這一輪不帶這個旗標執行。在每個系統上都執行：Claude Code 在它的沙箱外執行專案的 hook。 |

## 除了 prompt 之外交給各 CLI 的東西

[`inputs.spec.ts`](specs/inputs.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 工具庫的 MCP 伺服器，其秘密不會出現在命令列上 | 各一 | 成員說出它拿到的伺服器，而秘密的值不在 CLI 啟動的任何參數裡。 |
| 工具庫的 HTTP MCP 伺服器，其秘密標頭不會出現在命令列上 | 各一 | CLI 以 HTTP 伺服器的形式拿到它的網址、`Authorization` 標頭與它的值，而值不在 CLI 啟動的任何參數裡。 |
| 附加的圖片 | Cline 以外各一 | 圖片附加在輸入框中，回答說收到一張圖片，prompt 也寫出檔案名稱，讓 agent 能用自己的工具讀取。Cline 透過 ACP 不接受圖片（它的模型只在 prompt 的文字裡拿到圖片的路徑）。 |

## 工具庫

[`tools.spec.ts`](specs/tools.spec.ts)：**設定 → 工具 → 工具庫**。工具庫是空的時候成員的「工具」怎麼說，只檢查一次；其他每個測試都跑兩次：一次在有登入的六個 CLI 各一位成員的對話中，一次在五個開源 agent 各一位成員的對話中（`open agents: …`）。對某個 CLI 關掉項目、或對某位成員打開或關掉項目的測試，用的是團隊的第二與第三位成員（Codex 與 Grok；Goose 與 Cline）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 工具庫是空的、或沒有給它的 CLI 的項目時，每位成員的「工具」說明它自己的 CLI 會自己載入什麼 | Claude Code、Goose | 在**團隊設定**中，工具庫還在載入時，卡片對它什麼都不說（只有**工具**）；之後 Claude Code 的卡片說它也會載入自己的設定，Goose 的說它用的是 Harness Relay 自己的設定資料夾，各是自己 CLI 的文字（`emptyLibraryText()`），並附上前往工具庫的連結。工具庫只有給 Codex 的記憶時，兩張卡片都不說工具庫是空的，而是說還沒有給這個 CLI 的項目（`noneForCliText()`）。 |
| 在頁面上新增的 MCP 伺服器會交給每個 CLI，其秘密遮蔽顯示，也不在命令列上 | 兩個團隊 | 列上顯示給所有成員；編輯時值是空的，提示文字是遮蔽後的值；頁面與 `GET /api/tools` 都沒有秘密；每位成員都說出這個伺服器並拿到它的值，而值不在任何參數裡；回合結束後 Claude Code 的 `--mcp-config` 檔已經刪除。 |
| 對某個 CLI 或在成員的工具中關掉的 MCP 伺服器不會給出去 | 兩個團隊 | 在「預設提供給」中關掉第二個 CLI（Codex；Goose），它就拿不到；在它的成員的**工具**中勾選、在第三位（Grok；Cline）的取消勾選後，第二位拿到它（保留存下的值），第三位則沒有。第二位成員的**工具**在項目上方說明它自己的 CLI 會自己載入什麼（`toolsHintText()`）。 |
| 從資料夾挑選的 skill 出現在每個 CLI 的簡報中，每個 CLI 都讀了它的 SKILL.md | 兩個團隊 | 有兩個 skill 的資料夾中，加入的那個列在每份簡報中，每個 CLI 都讀出它的第一行；另一個從沒出現。Claude Code 只能透過轉接器加上的 `Read(…)` 規則讀取它（沒有這條規則時假 CLI 會拒絕）。 |
| 對某個 CLI 或在成員的工具中關掉的 skill 不會給出去 | 兩個團隊 | 對第三個 CLI（Grok；Cline）關掉、在第一位（Claude；OpenCode）的**工具**中取消勾選後，兩者都拿不到，Claude Code 的參數裡也沒有它。 |
| 給所有成員與給某個 CLI 的記憶會進入各自的簡報，成員的工具可以不帶 | 兩個團隊 | 第二個 CLI（Codex；Goose）依序拿到共享記憶與它自己的筆記，其他人只有共享記憶；在第三位（Grok；Cline）的**工具**中取消勾選**共享記憶**後，它一則都沒有。 |
| 在頁面上給 MCP 伺服器新的值，下一回合就拿到它；移除後不再給出去 | 兩個團隊 | 修改後頁面顯示新的遮蔽值，每個 CLI 的下一回合只拿到新的值，而且不在任何參數裡；移除後下一回合既沒有它的名稱也沒有它的值。另一個伺服器全程保留，所以「什麼都沒給」不會因為某個回合完全沒拿到工具庫而通過。 |
| 在頁面上移除的 skill 與記憶筆記不再給出去 | 兩個團隊 | 移除兩個 skill 之一與共享記憶後，下一份簡報與回答都沒有它們，另一個 skill 與每個 CLI 自己的筆記仍然送到。 |
| 成員透過 MCP gateway 使用 Harness Relay 自己的工具，它寄出的郵件會在待送出匣等到使用者按確認寄出 | Claude Code | 用 API 設定一個郵件帳號（SMTP 是這台電腦上的替身，因為是本機伺服器所以可以不加密），並把 **郵件** 給 Claude Code；假 CLI 啟動它拿到的 `relay` MCP server（伺服器寫出的真程式），呼叫 `mail_send`（`e2e:mcp`）：回覆說郵件還沒寄出，正在待送出匣等待；回覆中的卡片顯示收件人與內文、**需要你決定**（Needs your decision），對話標為 **需要你決定**（Needs your decision）；SMTP 伺服器沒有收到任何東西。按 **確認寄出**（Confirm and send）只寄一次（卡片顯示 **已送出**（Sent），對話中有說明，替身收到寄給收件人、帶著主旨的郵件）。第二封郵件按 **先不要**（Not now）：卡片顯示 **已留在這台電腦**（Kept on this computer），不再有確認寄出按鈕，對話中有說明，伺服器沒有再收到任何東西。 |
| 在設定中指定要啟動的瀏覽器：沒有檔案的路徑會被拒絕並說明原因，是檔案的會保存並使用，清空後重新自己找 | — | 工具庫的六列一開始都收合，MCP 伺服器那一列有螢幕閱讀器可讀的說明。在**常用 App** 用 Enter 展開**瀏覽器**。**選擇成員以啟用工具**正在儲存選擇時，會暫停其他助理的按鈕。只開放給 Codex 的設定在重新整理後保留。**要啟動的瀏覽器**會拒絕不存在的路徑，允許使用測試自己的 Node.js 執行檔，重新整理仍顯示儲存的路徑。清空後，標題就不再顯示路徑。 |
| 完全存取時，開源 agent（OpenCode）也能使用 Harness Relay 自己的工具，它的郵件在待送出匣等待 | OpenCode | 完全存取時，透過 API 設定一個郵件帳號（這裡不會真的連線），並把**郵件**給 OpenCode：假 OpenCode 照它 session 拿到的 MCP server（ACP 的 `mcpServers`）連到 gateway 的本機 HTTP 端點，header 中帶著這一回合的權杖，並呼叫 `mail_send`，回覆說郵件在待送出匣等待，卡片寫出收件人並等使用者處理。完全存取以下 Goose、Cline、OpenHands 與 Pi 拿不到這些工具（單元測試 `test/orchestrator-gateway.test.ts`）。 |
| 完全存取以下，在 Harness Relay 自己的沙箱中，OpenCode 連到 gateway 的本機連接埠（只對它開放），它對工具的詢問由 Harness Relay 代為回答，它的郵件在待送出匣等待 | OpenCode | 在唯讀模式下做同樣的事，經過 Harness Relay 自己的沙箱，沙箱只對 OpenCode 開放 gateway 的連接埠（`connectPorts`）；OpenCode 會用它的名稱（`relay_mail_send`）詢問這次 MCP 呼叫，由 Harness Relay 代為回答：沒有卡片。只在 OpenCode 能在完全存取以下執行的地方：macOS。 |
| 完全存取以下，Codex 透過本機 HTTP 使用 Harness Relay 自己的工具，不啟動任何程式，它的郵件在待送出匣等待 | Codex | 在「允許修改檔案」模式下，把**郵件**給 Codex：假 Codex 在 thread 設定中拿到 gateway，是 `127.0.0.1` 上的 HTTP server，這一回合的權杖放在 `http_headers`；它像 Codex 一樣詢問 `relay:mail_send`（由 Harness Relay 代為回答：沒有卡片），再連過去呼叫，回覆說郵件在待送出匣等待，並有它的卡片。權杖不在 Codex 啟動時的任何參數中。 |
| 完全存取以下，Copilot 透過本機 HTTP 使用 Harness Relay 自己的工具，權杖只在 header 裡，它的郵件在待送出匣等待 | Copilot | 在「允許修改檔案」模式下，把**郵件**給 Copilot：假 Copilot（和真的一樣只接受 HTTP 與 SSE 的 MCP server）在 `session/new` 拿到 gateway，是 `127.0.0.1` 上的 HTTP server，這一回合的權杖放在 `Authorization` header；它在那裡呼叫 `mail_send`，沒有卡片：回覆說郵件在待送出匣等待，並附上它的卡片。啟動 Copilot 的參數中都沒有這個權杖。 |
| 完全存取以下，CLI 自己對 Harness Relay 工具的詢問由 Harness Relay 代為回答，gateway 則對 act 呼叫說明它會做什麼並詢問 | Claude Code | 在「允許修改檔案」模式下，這台電腦上有一個行事曆（收下放進來的活動的替身），並把 **行事曆** 給 Claude Code，假 CLI 呼叫 `calendar_create`：它自己對 `mcp__relay__calendar_create` 的詢問沒有卡片；gateway 的卡片（"wants to use a tool relay:calendar_create"）寫出要加的活動、時間與加進哪個行事曆，按 **允許**（Allow）之前什麼都不會加入；允許後替身收到活動，回覆說已經加入。 |

## 推薦情境工具包

[`recommendations.spec.ts`](specs/recommendations.spec.ts)：**設定 → 工具 → 推薦情境工具包**（`#recommended-tools`）、`SKILL.md` 預覽／內嵌編輯／還原預設（`SkillPreviewDialog.tsx`），以及自動組隊的動態工具推薦與按需自動掛載（`fake-cli/lib/plan.cjs` 的 `e2e:recommend=…`、`e2e:attachtools=…`）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 未套用項目時自動展開、記住手動收合、下拉選單切換十二組情境、預覽／內嵌編輯／還原 `SKILL.md`，並支援一鍵切換常駐／按需與一鍵取消套用 | — | 尚無已套用項目時進入 `#/settings/apps` 自動展開 `#recommended-tools`，手動收合後重新整理仍保持收合；從新手導覽與設定搜尋開啟會自動展開並切換下拉選單至對應情境（包含 `Engineering & Shipping` 的原生 App MCP `Expo`／`BrowserStack`、右側單排對齊的 OAuth 登入／移出按鈕，以及 `Expo EAS CLI` 等官方 CLI 的一鍵安裝／移除、`Data Engineering, BI & AI` / `Dagster+` / `dbt CLI` / `Metabase CLI` / `Astral uv`、`Game Dev & 3D Modeling` / `Meshy`、`Marketing, Copy & Video` / `manim-math-animation` / `hyperframes-video` / `Manim Community CLI` / `HyperFrames CLI`、`Deep Research & Learning` / `manim-math-animation` / `Manim Community CLI`、`Product Specs & Prototyping` / `hyperframes-video` / `HyperFrames CLI`、`Hardware Design & Embedded` / `Microchip` / `KiCad CLI`、`Cybersecurity & AppSec` / `llm-agent-security` / `vuln-triage-remediation` / `security-compliance-evidence` / `Socket` / `Semgrep CLI` / `Trivy CLI` / `Promptfoo CLI` 與 `Investing & Market Research` / `Quartr`）；未套用前預覽 `contract-redline` 僅供檢視排版與原始檔，並可於 `ledger-reconciliation` 切換 **Sandboxed script** 分頁按下與資料夾輸入框垂直置中對齊的 **Save as fixed command** 寫出並鎖定 `.relay-scripts/reconcile-csv.mjs` 至 `/api/handoffs`；按 **Apply kit (on-demand)** 將項目設為 `On-demand`，按 **Set all to always-on** 全部切換為 `Always on`，按 **Set all to on-demand** 全部切回按需，混合模式後按 **Remove all** 一鍵取消全部套用；單項套用／切換／停用／恢復／移出會寫入工具庫（`onDemand: true, providers: []`）；套用後於工具庫 → 技能按 **Preview** 可切換 **Edit**、即時驗證 `SKILL.md` 格式（格式異常時停用 **Save**）、即時預覽草稿、**Save**（顯示 `Edited locally`）與二段確認 **Reset to default**（隱藏放棄／儲存列並以 `ghost danger` 樣式呈現 **Confirm reset**）。 |
| 已有已套用推薦項目時預設收合 | — | 透過 API 預先套用一項推薦工具後，進入 `#/settings/apps` 時 `#recommended-tools` 顯示 `1 applied` 並預設收合。 |
| 各裝置尺寸下對齊常用 App 卡片排版、懸停圓角貼齊外框且手機觸控目標達標 | — | 在 `320px`、`360px`、`768px`、`1024px` 與 `1280px` 的展開與收合狀態下，`#recommended-tools` 的卡片位置、標題左右／上方對齊、`h3` 字型層級、400 字重摘要文字與展開內容內距（左右 `20px`、底部 `18px`）皆對齊 `#settings-apps`，`<summary>` 圓角貼齊外框內緣（收合 `13px`、展開上方 `13px`），全尺寸零橫向溢位，且在 `360×780` 下拉選單與按鈕高度皆 ≥ 44px。 |
| 新對話、新自動任務與新專案在未套用且未關閉前顯示推薦情境工具包捷徑 | — | 尚無已套用項目時，`#/new`、`#/schedule`、`#/new-project` 皆顯示推薦情境工具包捷徑，點擊直達展開的 `#recommended-tools` 並保留「返回草稿」連結；點擊關閉後三頁皆隱藏，套用任一工具後亦自動隱藏。 |
| 等待確認團隊時自動展開團隊設計卡並在卡內顯示推薦工具、發出通知並列入專案「待我處理」，確認時僅套用勾選項目 | Claude Code | 以 `e2e:recommend=skill:contract-redline,mcp:context7` 與 `autoConfirm: false` 啟動對話，`.plan-card.awaiting` 自動保持展開並於卡內顯示 `.plan-recommendations`（預設勾選兩個零設定工具），`/api/notifications` 寫入 `confirm` 通知、側邊欄顯示 **Confirm the team** 且專案看板「待我處理」顯示 **Review team**；驗證 320/390/768/1280px 零溢位與觸控高度 ≥ 44px、預覽技能、取消勾選 Context7 並按 **Confirm team** 後，工具庫只以按需模式加入 `contract-redline`（未加入 Context7），`.plan-card` 收合（展開 **View team** 仍可在卡內看到已套用標記），且 Claude 第一回合即讀取到該離線 `SKILL.md`。 |
| `autoConfirm` 直接套用全部建議工具並立即開始回答（不暫停、不發通知、不列入「待我處理」），並正確處理按需掛載 | Claude Code | 預先以按需模式套用 `skill:root-cause-debug` 後，以 `autoConfirm: true` 提議 `skill:incident-triage,mcp:context7` 時，系統不暫停並直接以按需模式套用兩項建議工具、立即啟動團隊且第一回合就把 `incident-triage` 交給 Claude（不外洩 `root-cause-debug`），不產生 `confirm` 通知也不列入專案看板「待我處理」，回覆後 `.plan-card` 收合（展開 **View team** 可在卡內看到兩項皆標記為已套用），且符合的任務透過 `e2e:attachtools=skill:root-cause-debug` 正常掛載既有按需技能。 |
| 建議工具或情境會直接打開「告訴我們哪裡不順」並切換到「建議」分頁 | — | 在 `#recommended-tools` 點擊 **Suggest a tool or kit**，直接打開回報對話框（`Tell us what's not working`）並預選聚焦 **Idea** 分頁，且內容欄顯示建議提示字。 |
| 首次使用直接引導使用者從已就緒成員進入提問（二步驟、移除挑選情境工具包步驟），同時保留對話等頁捷徑與預設開啟瀏覽器 | — | 在 `tour: true` 下，首頁顯示二步驟進度（加入成員 → 試問一題，不再顯示挑選情境工具包步驟或按鈕）並提供標準 **Try a question** 分離按鈕與 **Take the tour**；**設定 → 成員**直接顯示 **Start asking** 導向 `#/new`；**設定 → 工具**維持自動展開 `#recommended-tools`（不含引導橫幅）且**常用 App → 瀏覽器**預設開放給所有成員使用；`#/new`、`#/schedule`、`#/new-project` 仍保留可關閉的情境工具包捷徑；建立第一筆對話後，首頁不再顯示引導步驟。 |

## 密鑰與固定指令

[`handoffs.spec.ts`](specs/handoffs.spec.ts)：只有使用者能交給 agent 的東西，以及 Harness Relay 帶著它執行的腳本。Claude Code 的 fake 在回覆最後加上 `<secret>` 區塊（`e2e:secret`）、提議 `e2e-check` 的 `<command>` 區塊，它會印出自己的密鑰檔和讀到的輸入（`e2e:command`），或是帶一行輸入、執行它一次的 `<command-run>` 區塊（`e2e:commandrun`）；`e2e:publishes` 把指令標成執行時會發布東西，`e2e:propose=command` 在回覆最後加上每小時只執行 `e2e-check` 的 `<schedule>` 區塊。`e2e:secretscript` 讓 fake 寫出讀取 `$RELAY_SECRETS_FILE` 的 `fetch.sh`，回覆裡只用文字提到它的卡片、不寫區塊；同一則回覆被再問一次時（`handoffRepairPrompt()`），每個 fake 都回一個 `<secret>` 區塊，以及為每個被點名的腳本各回一個執行它的 `<command>` 區塊。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 回覆要的密鑰在卡片上提供，之後不再顯示，並在設定頁依名稱列出 | Claude Code | 回覆裡沒有 `<secret` 標籤，而是一張 **Secrets @Claude asks for** 卡片，列出 `E2E_TOKEN` 和 agent 的理由，以及 agent 指出的網頁（`e2e:secreturl`），在 **Where to get it (open it in your own browser):** 之下以連結顯示，會在新分頁開啟；按 **Show** 之前輸入框都是密碼欄位；**Save** 後標成 **Saved**，並把「I gave E2E_TOKEN…」當作使用者的回答送出；值不在頁面上，也不在伺服器送出的對話裡，`GET /api/handoffs` 只列出名稱，**設定 → 進階 → 密鑰與固定指令**也列出它，按 **Remove** 就刪除。 |
| 提議的固定指令儲存、帶著輸入試跑且密鑰已遮蔽、分享結果，並從待送出匣執行一次 | Claude Code | 提供密鑰後，**Fixed command "e2e-check"** 卡片顯示 **No network**；按 **Show the code it runs** 一個檔案一列地列出程式碼（資料夾的 `helper.py` 以目前的內容、預設打開）；程式碼打開時 `helper.py` 改了，**Save** 被拒絕（*Its code changed after it was read*），內容換成現在的樣子；再按 **Hide the code**，然後在程式碼收起時按 **Save**（鎖定當時的程式碼；卡片接著提供 **Tell the team it is saved**），**Input for this run** 一開始是 agent 建議的內容（`hello from the agent`），改打一行後再按 **Try it**：在 Harness Relay 自己的沙箱裡執行，結束時是 **Done**，輸出顯示 `E2E_TOKEN=••••` 而不是值，也顯示它從標準輸入讀到的那一行；卡片這時只提供 **Send the result to the team**，按下就把那段輸出送出；之後回覆裡的待送出匣卡片 **Run the fixed command "e2e-check" once** 顯示它的輸入，按 **Confirm and send** 就執行（*done (exit code 0)*），聊天裡的說明是 *Ran the fixed command "e2e-check" once: done (exit code 0).*，附上輸出，密鑰已遮蔽；`helper.py` 再改一次，裡面有一行 `### other.py (as it is now)`，**Try it** 顯示 *Its code changed*，**Show the changes** 一個檔案一列地列出 `helper.py`，那一行在它裡面（沒有 `other.py` 這一列），按 **Approve the changes** 不會執行（卡片不再顯示 *Its code changed*），再按 **Try it** 結束時是 **Done**；`helper.py` 又改一次，再把一次執行放進待送出匣（*Post again*）：它的卡片說程式碼在儲存或核准之後改過了，並列出 `helper.py`，按 **Confirm and send** 被拒絕（*look at the changes on this card and approve them*），項目仍是 **Needs your decision**，**Show the changes** 顯示新的那一行，**Approve the changes** 之後警告消失，再按 **Confirm and send** 就執行（*done (exit code 0)*）。Harness Relay 自己的沙箱不能執行的地方（Windows）會略過。 |
| 執行時會發布東西的指令試跑前先確認，和它一起提議的自動任務在它儲存後只執行它、不必按送出 | Claude Code | 同一則回覆提議指令（`e2e:command e2e:publishes`）和只執行它的 **Proposed automation**（`e2e:propose=command`）：自動任務卡片指名 `e2e-check`，*runs alone each time, never the team*，並說它還沒儲存；指令卡片說它會發布、貼文或寄出東西，按 **Save** 後自動任務卡片會再讀一次指令（不再顯示還沒儲存），並提醒建立後到時間就會直接執行、不再詢問，而且會發布；按 **Try it** 會先詢問（*Trying it really publishes, posts or sends*），**Cancel** 不執行，**Yes, try it once** 才執行（**Done**）；按 **Create automation** 後顯示 **Automation created**，對話的排程保存指令的 id 和 `commandOnly`；之後資料夾裡多了一個腳本，**Run now** 不會執行它，聊天的說明會這樣寫，並列出檔案、**Show the changes** 和 **Approve the changes**，核准後顯示 *Approved: it runs at its next time*。Harness Relay 自己的沙箱不能執行的地方（Windows）會略過。 |
| 執行中的指令顯示何時會停止和目前為止的輸出（收起來，點開才展開），卡片上的 Stop 能結束它，以 0 結束的執行被擋下的主機會寫出來 | Claude Code | 指令儲存後，在 **Added for this run** 填 `&& sleep 120`，讓它印完之後繼續執行；按 **Try it**：卡片的結果顯示 **Running** 和 *If it is still running at …*，**Try it** 不見了，收起來的 **Output so far (N lines, secrets masked)** 點開前什麼都不顯示，點開後是 `E2E_TOKEN=••••` 和它讀到的那一行，從不顯示值；這段期間聊天也提供自己的 **Stop**，而且什麼都不送（placeholder 寫著 *Send once the fixed command ends, or Stop it*，**Send** 停用，按 Enter 草稿還在，這時輸入框下面那一行會說明原因，沒有錯誤），卡片也不提供 **Tell the team it is saved**；卡片上的 **Stop** 結束它（**Stopped**，不是 *Could not run*，保留輸出，不再有收起來的輸出），**Try it** 回來了，聊天的 **Stop** 也不見了，草稿還在，可以送出；再試跑一次，聊天的 **Stop** 一出現就按（可能在沙箱啟動指令之前），結果一樣是 **Stopped**，不會是沙箱的失敗；再用 `; curl … https://refused.example.com/ ; true` 試跑一次，結果是 **Done**（結束碼 0），卡片寫著 *The sandbox refused the hosts it tried to reach: refused.example.com*（沙箱的 proxy 擋下它：沒有任何東西離開這台電腦）。Harness Relay 自己的沙箱不能執行的地方（Windows）會略過。 |
| 寫了固定指令用的腳本、回覆卻漏掉卡片時，同一則回覆會補上卡片 | 每個（完整權限） | `e2e:secretscript`：回覆保留原本的文字（*I wrote fetch.sh: give the token on its card…*），並多一則提示 *This reply left out a card it needs, so Harness Relay asked @… for it.*，以及同一個 session 補問那次執行給的 **Secrets @… asks for** 卡片（列出 `E2E_TOKEN`）和執行 `sh fetch.sh` 的 **Fixed command "e2e-fetch"** 卡片；看不到 `<command` 標籤，對話只有一則回覆，並等待使用者。在 Windows 上略過：那裡不執行固定指令，Harness Relay 也就不會要卡片。 |
| 設定 → 進階 → 密鑰與固定指令在桌機、平板與 320px 維持固定高度上限並直向捲動，且無橫向溢位 | — | 無項目時不呈現 `.handoff-folders-scroll`；填入 6 個資料夾的密鑰與固定指令（含長路徑與長名稱）後，`.handoff-folders-scroll` 高度維持上限（1280px、768px `<= 360px`；320×568 `<= 284px`，受 `50dvh` 約束），套用 `overflow-y: auto` 與 `overflow-x: hidden`，直向捲動時標題與說明固定於上方不動，頁面與捲動框均零橫向捲動。 |
| 設定 → 進階 → 密鑰與固定指令於繁中觸控手機維持 ≥ 44px 觸控目標、固定高度捲動與零橫向溢位 | — | 在 390×844 與 320×568 繁中觸控視窗下，`.handoff-folders-scroll` 維持固定高度上限（`<= 300px`／`<= 284px`）並可直向捲動、零橫向捲動（含在 320px 展開首筆與捲動後末筆資料夾的**取代**輸入列），且**取代**、**刪除**與展開後的密碼輸入框及**儲存**按鈕高度皆 ≥ 44px。 |

## 長期記憶

[`memory.spec.ts`](specs/memory.spec.ts)：成員跨對話保留的記憶，屬於首席成員（**設定 → 成員 → 首席成員 → 長期記憶**，收合的一列，測試會先展開它，每次重新載入後再展開一次：`support/app.ts` 的 `openLeadPart()`；開關變動後不需按儲存按鈕即自動儲存，並由 `saveLead()` 確認），預設開啟。測試用的伺服器啟動時把它關掉（`RELAY_LONG_TERM_MEMORY=off`，`support/relay.ts`），所以用到它的測試會先透過 API 開啟；測它預設值的測試則讓伺服器照新安裝的樣子開著它。假 CLI 用 `e2e:remember` 把使用者說的話記成一則記憶（回覆最後的 `<remember>` 區塊），用 `e2e:recall` 說出這個回合拿到哪些記憶（簡報 `<memory_notes>` 裡的與 prompt `<recalled_memory>` 裡的）。假首席 agent 整理時，會釘選第一則還沒釘選、由 agent 寫的記憶（`fake-cli/lib/plan.cjs` 的 `tidyReply`）。

| 情境 | CLI | 檢查內容 |
| --- | --- | --- |
| 每個 CLI 記下的記憶從回覆文字中取出成卡片，之後對話的成員會拿到它 | 兩組團隊 | 每位成員的回覆有使用者說的話、沒有 `<remember>` 標籤，並有一張顯示這則記憶與**等你決定**的**長期記憶**卡片（agent 寫下的全域記憶一律等待核准）；這則記憶只保留一則，記為使用者說的（`basis: user`），由 agent 寫下、`state: pending`；在卡片上按**保留**後轉為**使用中**（`state: active`）；在新對話中，相關的問題（`Which script do I deploy with?`）讓每位成員在它的回合拿到這則記憶。 |
| 從卡片擱置再還原一則記憶、在設定中釘選，並由首席 agent 整理 | Claude Code | 先透過 API 加入一則使用者的記憶；agent 寫下的全域記憶卡片顯示**等你決定**，按**保留**轉為**使用中**後，卡片的**擱置**與**還原**會改變它顯示的狀態；**設定 → 成員 → 首席成員 → 長期記憶**顯示每則記憶怎麼知道的與作者；在使用者的記憶按**釘選**後變成**取消釘選**；**立即整理**顯示假首席 agent 的摘要，以及它釘選了 agent 的記憶（檢視中：一則由使用者釘選、一則由首席 agent 釘選、一項變更）；之後新對話的回合不論問什麼，都拿到這兩則釘選的記憶。 |
| 環境變數關掉時就是關閉的：不記下記憶、沒有卡片，首席成員卡片只顯示開關 | Claude Code | 記憶維持測試伺服器一開始的關閉狀態，假 CLI 沒有拿到任何記憶，回覆沒有卡片；寫了一則記憶的回覆（`e2e:remember`）也沒有卡片，什麼都沒保留。工具庫沒有**長期記憶**類別，實驗室也沒有**長期記憶**（只有**成員怎麼使用 Harness Relay 的工具**）；在**設定 → 成員 → 首席成員**中，**長期記憶**顯示關閉的開關，沒有**新增記憶**和**立即整理**；開啟後不需儲存按鈕即立即自動儲存並啟用選項，重新載入後仍是開啟。 |
| 新安裝時就是開啟的，選項和以前一樣；在首席成員卡片關掉後保持關閉 | Claude Code | 在沒有 `RELAY_LONG_TERM_MEMORY=off` 的伺服器上，什麼都沒開，回覆記下的全域記憶（`e2e:remember`）就顯示卡片與**等你決定**；首席成員卡片各列收合時看不到任何開關；展開後**長期記憶**的開關是開的，**成員新記下或修正的記憶，要我保留後才使用**是關的，**讓首席成員定期整理記憶**是開的，並列出這則記憶。關掉後立即自動儲存，重新載入仍是關閉，記憶仍列著、選項變灰；之後寫了記憶的回覆沒有卡片，只保留第一則。 |
| 上方新增記憶與下方搜尋瀏覽獨立分區，並支援篩選與關鍵字搜尋適用範圍與類型 | — | 驗證**新增記憶**卡片位於**搜尋與管理記憶**上方且桌機控制項垂直置中差 ≤ 1px；切換新增記憶的**適用範圍**與**類型**不影響下方清單；**篩選適用範圍**、**篩選類型**、組合篩選、中英文適用範圍／類型關鍵字搜尋、無符合時的**重設篩選**與清除搜尋 `×` 鍵皆運作正確且不改動新增表單草稿。 |
| 在 320px、390px、768px 觸控裝置（繁中）無橫向捲動且所有按鈕 ≥ 44px | — | 在 320px、390px 與 768px 觸控模擬環境下以長資料夾路徑展開**長期記憶**，驗證 `.settings-page` 與 `#settings-lead` 無橫向捲動，且新增與搜尋區的下拉選單、按鈕、搜尋列、清除鍵與重設鍵高度皆 ≥ 44px。 |

## 主動提議探索

[`suggestions.spec.ts`](specs/suggestions.spec.ts)：首席 agent 從使用者的對話（以及在使用者勾選開啟 `outside` 時，從他在 Harness Relay 以外自己用各 CLI 的對話，在測試伺服器自己的家目錄裡：只有測試寫進去的）找出值得探索的主題，屬於首席成員（**設定 → 成員 → 首席成員 → 主動提議探索**），預設開啟。測試用的伺服器啟動時把它關掉（`RELAY_SUGGESTIONS=off`，`support/relay.ts`），讓測試的對話不會自己被查看；第一個測試讓伺服器照新安裝的樣子開著它。假首席 agent 對拿到的每個對話或外部對話，用使用者在其中的第一則訊息提議一個主題（*More on “…”*、*Outside: “…”*），已經告訴它使用者回覆過、或還在等回覆的主題則不提（`fake-cli/lib/plan.cjs` 的 `suggestReply`）。

| 情境 | CLI | 檢查內容 |
| --- | --- | --- |
| 在首席成員卡片預設開啟；提議在收件匣等你，「沒興趣」和原因會告訴之後的查看，關掉後保持關閉 | Claude Code | 在沒有 `RELAY_SUGGESTIONS=off` 的伺服器上，使用者在一個對話問過問題後，實驗室沒有**主動提議探索**（只有**成員怎麼使用 Harness Relay 的工具**），**設定 → 成員 → 首席成員 → 主動提議探索**什麼都沒開就是開啟的，「不先問我，直接探索」是關閉的，「也讀取我在 Harness Relay 以外…的對話」預設也是關閉的；**立即找**顯示 *1 chat, 1 suggestion*並列出卡片（原因、*From:* 對話現在的標題、**Explore**）；鈴鐺把它算進三分頁加總徽章（未看過時為藍色，切換檢視**探索建議**分頁後轉為低干擾中性膠囊，直到標為沒興趣或探索）；**Not interested** 會問 *Why not? (optional)*，按 **Mark not interested** 後卡片消失；首席成員卡片的 **Not interested 1** 分頁顯示原因，下一次**立即找**會把這個回覆告訴假首席 agent（`<answer … choice="not interested" reason="…"/>`），也不再提新主題。關掉後立即自動儲存，重新載入仍是關閉，**立即找**變灰，回覆仍列著。 |
| 「探索」開一個自己的對話，唯讀，由首席成員為它組隊 | Claude Code | 在收件匣按 **Explore** 會關掉收件匣，開一個以主題為名的新對話，裡面有說明為什麼提議的提示，並以提議的 prompt 作為使用者的訊息；它是唯讀、自動組隊並自動確認，團隊會回覆；首席成員卡片的 **Explored 1** 分頁有連到它的 **Open chat**。 |
| 允許讀外部對話並開啟「不先問我，直接探索」時，使用者自己的對話會立刻被探索 | Claude Code | 伺服器的 `~/.claude/projects` 裡有一段使用者自己的 Claude Code 對話（`entrypoint: cli`）和一段程式執行的（`sdk-cli`），在首席成員卡片打開這項功能、「也讀取我在 Harness Relay 以外…的對話」與「不先問我，直接探索」（每項開關皆立即自動儲存，無需手動按儲存按鈕）並列出資料夾後，**立即找**顯示 *1 outside session, 1 suggestion*：只讀了使用者自己的那段，它的提議沒有自己的資料夾，所以立刻在一個唯讀、拒絕核准的對話中探索，側邊欄列出這個對話；收件匣顯示 **Explored for you**、*From: Claude Code (site)*，按 **Open chat** 打開它。 |
| 在手機上，收件匣的卡片放得下，按鈕有手指的高度 | Claude Code | 在縮成 360px 寬的 Pixel 7 螢幕上，`#/inbox` 連結在首頁上打開收件匣（網址回到 `#/`）；**Explore** 和 **Not interested** 至少 44px 高，頁面和卡片都不會左右捲動。 |

### 實驗室主動助理

[`labs-proactive.spec.ts`](specs/labs-proactive.spec.ts)：設定 → 進階 → 實驗室 → 主動助理：預設關閉、展開收合列、驗證選擇雲端視覺模型未勾選同意時鎖住儲存、本機 Ollama 視覺模型顯示本機隱私徽章並可跨重新整理保留，以及在 1280px、768px、390px、320px 與中英文雙語下確認無橫向溢位且窄螢幕按鈕高度 ≥ 44px。

## 草稿中可用的 App

[`draft-apps.spec.ts`](specs/draft-apps.spec.ts)

| 情境 | 檢查的內容 |
| --- | --- |
| 登入後在背景檢查 | 首頁先以新對話與新自動任務一開始的權限（「替我核准」的允許修改檔案）檢查四組狀態，新對話與新自動任務共用結果。慢速的 Teams 請求只送一次，且不會讀取 Slack 個人檔案。 |
| 切換至曾經無法使用的權限（兩種情境） | 分別經過 1 秒和 61 秒後切換權限。重新檢查期間會保留草稿的選擇，新結果確認授權後即可使用。 |
| 在新對話選取可用的 App | 確認可用前無法勾選。遠端檢查較慢或失敗時，已確認的本機項目仍可選取。重新檢查、重開選單、返回視窗或更改檔案權限會更新可用狀態。 |
| 建立自動任務前再次檢查 | 從設定返回會移除已失去權限的選項。若剩下的 App 在最後一步按**建立**前也失去連線，訊息和附件仍保留在草稿中（回到第一步可以看到），系統不會建立任務。 |
| 主動確認 Slack 連線 | 展開或返回草稿不會查詢個人檔案。按下確認後可選擇 Slack。送出前若失去連線，系統會保留草稿。 |
| 保留已選取但驗證已過期的 Slack | 返回新自動任務時會保留已選的 Slack，送出時再次確認；僅在確認成功後才建立自動任務。 |
| Obsidian 實際可用狀態 | 新增測試 Vault 並授權已登入的測試助理後可以勾選。移除 Vault 後，選項再次停用並取消勾選。 |

## App 設定與確認

[`app-confirmation.spec.ts`](specs/app-confirmation.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 在完全存取對話中於所選的 Obsidian 筆記庫建立或編輯筆記 | Claude Code | 兩個筆記庫有同名筆記時，預覽會顯示所選筆記庫的完整路徑，只有所選的筆記會變更。若在確認前解除該筆記庫的連結，就無法儲存待確認的修改。每項提案都會在聊天中等候確認。**先不要**會取消提案，**建立筆記**與**儲存變更**會將預覽的 Markdown 寫入筆記庫。預覽後在磁碟上變動過的筆記會保留較新的內容。 |
| 編輯舊的 Gmail 密碼信箱 | — | 改用 OAuth 登入前已儲存的信箱仍能編輯，不需重新輸入已儲存的密碼。 |
| 暫停與恢復 Google 存取 | Claude Code | Drive 已連結時，停用 Google 前會列出受影響服務並要求確認。取消後連線仍有效。確認並重新整理後，Google 維持停用、Outlook 仍可使用，再啟用 Google 會沿用原用戶端與帳號授權。 |
| 連結 Google Drive 並開啟文件編輯 | Claude Code | Drive 預設為唯讀。卡片說明如何授權該帳號編輯，以及每次變更前都會預覽並確認。「新增另一個 Google 帳號」獨立顯示。授權編輯後會更新原帳號。在共用 OAuth 設定解除整個帳號的連結後，兩項授權一併移除。 |
| 從兩個已連結的帳號移除其中一個帳號的 Drive | Claude Code | 取消會保留存取權。確認後，該帳號的檔案存取與文件編輯會移除，Gmail、行事曆及另一個帳號的 Drive 仍可使用。重新連結只會恢復這次要求的權限。 |
| 移除最後一個只有編輯權限的 Drive 帳號 | — | Drive 回到預設唯讀的設定畫面。OAuth 設定保留 Google 登入，並顯示未連結任何服務。在該處解除整個帳號的連結後，才會撤銷儲存的憑證。 |
| 在完全存取對話中建立及編輯 Google 文件 | Claude Code | 使用本機 Google OAuth 與 Docs 替身，驗證另外授予的文件編輯權限。建立文件或替換唯一符合的原文前，都要核對帳號、目標與文字並確認。按**先不要**（Not now）不會寫入，重新整理後仍可檢閱待建立的文件；即使標題含另一份文件的網址，儲存結果仍連到實際建立的文件。文件版本變更後則無法套用舊提案。 |
| 在完全存取對話中傳送 Slack 訊息 | Claude Code | 工作區權杖啟用發文後，才會在**從 Relay 傳送訊息**中顯示助理選擇。開放 Claude Code 使用這項工具後，它的代管 Slack 連線仍可維持未設定。預覽顯示傳送者、目的地與純文字訊息。**先不要**會取消提案，第二則草稿在重新整理後仍保留，按**送出**才會依預覽內容發送一次。 |
| 桌面與手機上的常用 App 與設定表單 | — | 檢查 Google Drive、郵件與行事曆控制項的字型及間距、服務按鈕在桌面與手機寬度下是否貼合單行標籤、**其他（CalDAV）**表單中 iCloud 預設的密碼說明，以及 OpenHands 執行檔標籤在 1280、390 與 320 像素寬度下的位置。 |
| 選擇行事曆服務並連結 Apple 行事曆 | — | 檢查四個服務選項、Google 設定按鈕及 CalDAV 表單。選 Apple 後只會開啟 Apple 的設定。表單要求 Apple 帳號電子郵件和 App 專用密碼，並提供 Apple 帳號網站連結。尋找行事曆時會使用 iCloud 伺服器，變更憑證後會捨棄舊的查詢結果。已加入的行事曆無法重複選擇；同名的其他行事曆以帳號電子郵件和必要的編號區分。選取行事曆後才能按**儲存**，只儲存選取的行事曆，回應中也不會出現密碼。再次開啟時會清空表單，儲存或取消後鍵盤焦點會回到 **iCloud 行事曆**。 |
| 區分 Gmail 登入與手動信箱，並儲存 iCloud 郵件 | — | 選取 Gmail 後會顯示 Google OAuth 登入按鈕與相關說明。手動新增信箱使用其他服務的預設值。iCloud 郵件接受地址與 App 專用密碼，儲存時使用預設的 IMAP 與 SMTP 主機，回應中不含密碼。鍵盤焦點回到服務按鈕。Fastmail 和 Yahoo Mail 的預設值互相切換時會清空之前的密碼。 |
| 從常用 App 登出 GitHub | — | 確認視窗顯示共用的 GitHub CLI 帳號，並說明登出會影響哪些其他應用程式。取消會保留登入；確認後會登出，重新整理後仍能再次登入。 |

## 聊天中的 App 存取權

[`app-lifecycle.spec.ts`](specs/app-lifecycle.spec.ts) 以 Claude Code 假 CLI 透過 Relay 呼叫實際工具。每個案例都在設定中連結服務、開放給助理，再核對工具回傳的資料。關閉存取後，在同一聊天再詢問一次，確認助理已無法使用工具。

| 服務 | 助理讀取的內容 |
| --- | --- |
| 郵件 | 在**其他信箱**設定的本機 IMAP 信箱中的郵件內文。 |
| 行事曆 | 在**其他（CalDAV）**設定的行事曆中的一場會議。 |
| 瀏覽器 | 使用在設定中選取的 Chromium，讀取本機網頁的文字。 |
| GitHub | 完成本機 GitHub CLI 登入後，讀取測試 repository 的一筆 pull request。 |
| Obsidian | 在設定中選取的筆記庫中的 Markdown 筆記。 |
| Notion | 在瀏覽器同意 OAuth 授權後，從本機 MCP 伺服器讀取搜尋結果。在伺服器預設名單移除 Claude 後，無法再次呼叫已授權的工具。 |
| Heptabase | 在瀏覽器同意 OAuth 授權後，從本機 MCP 伺服器搜尋卡片。在伺服器預設名單移除 Claude 後，無法再次呼叫已授權的工具。 |

[Google 文件與 Slack 的確認案例](#app-設定與確認)也會在確認寫入後關閉工具，再讓助理嘗試一次，並核對文件內容或已送出的訊息筆數仍維持原值。

## 接手瀏覽器

[`handover.spec.ts`](specs/handover.spec.ts) 讓 Claude Code 的假 CLI 用 `browser_hand_over`（`e2e:mcp`）把對話的瀏覽器（系統的 Chromium，否則是 Playwright 的；在 Windows 上用 Playwright 的，和[聊天中的 App 存取權](#聊天中的-app-存取權)的瀏覽器測試一樣，因為系統的 Chrome 或 Edge 在測試伺服器自己的家目錄下啟動不了，那裡沒有 AppData 資料夾）交給使用者，網頁是測試自己的登入頁：上半部是一個欄位、下半部是一個按鈕，它會記下送出的內容。在完全存取中執行，所以不會詢問主機。

| 情境 | 檢查的內容 |
| --- | --- |
| 用滑鼠與按鍵透過畫面串流登入，附上給助理的話交回 | 卡片（agent 的原因、網頁、使用者登入的帳號會留在對話的瀏覽器中）、側邊欄的**需要你**；**在這裡顯示** 開啟面板，網址就是那個網頁；在畫面上點一下讓欄位取得焦點，在打字框打的按鍵和輸入法的文字會送到欄位，點按鈕送出（網頁的伺服器收到 `someone注音`），網址也跟著變；**關閉**（瀏覽器仍在使用者手上）、在卡片上寫給助理的話、**完成，交回給成員**；回覆只說使用者交回了，附上那句話，絕不包含打的字；卡片顯示**已交回（在聊天中）**。 |
| 婉拒 | 附上一句話按**不用了**：agent 會聽到，卡片顯示**已婉拒**，沒有送出任何東西。 |
| 從視窗交回 | 設定 `RELAY_HEADLESS_WINDOWS=on`（代替能顯示視窗的電腦，視窗以無頭模式開啟）時，卡片說明視窗會開在哪裡，按 **Open in a window** 不會開面板：卡片說明瀏覽器開在那裡的視窗中；按 **Done: hand it back** 後，agent 拿回在沒有視窗的瀏覽器中重新開啟的網頁，卡片顯示 **Handed back (in a window)**。 |
| 在手機上，中文介面 | 390 像素寬、繁體中文的觸控螢幕：面板佔滿螢幕，在畫面上點一下就是點擊，在打字框打的字會送到網頁，**完成，交回給成員** 交回。 |

交接的視窗在這裡只以無頭模式開啟（`RELAY_HEADLESS_WINDOWS`），所以沒有人在裡面點擊：它的啟動、環境變數與交接的票在 `test/handover.test.ts`，用真的 Chromium 測試畫面串流與視窗（無頭模式）則在 `test/browser.test.ts`。

## 對話的電腦

[`computer.spec.ts`](specs/computer.spec.ts) 用假的 Cua CLI（[`fake-cli/fake-cua.cjs`](fake-cli/fake-cua.cjs)）測試對話的電腦，它代替 `cua` 與它的電腦，從不啟動容器。它和假 CLI 一起建置，但不在 PATH 上，所以只有測試把它連結到伺服器自己的 Cua 資料夾（`<data>/clis/cua/`，和設定的安裝放的位置一樣）時才算安裝了 Cua；Harness Relay 除了 Cua 的家目錄之外，不會把測試的變數交給 `cua`，所以假的 cua 把沙箱放在 `$CUA_HOME/fake-cua`，並把紀錄（每次啟動、每個 MCP 工具呼叫）寫進測試的紀錄。它說自己是 `cua 0.36.39`，旁邊有 `fake-version` 檔案時則是檔案寫的版本（保留下來可以退回的那一份）。它的截圖是一張真正的 1200×750 PNG；移除 Cua 的 `cache prune` 它回答沒有東西可移除（測試的 Cua 家目錄裡沒有 Cua 自己的執行環境）；它的 `image pull` 在被要求時照 cua 記錄的方式寫出引擎的下載串流（三層，約三秒；`$CUA_HOME/fake-cua-pull.json` 要它慢時會變慢），那個檔案要它失敗時就失敗；它的 `cache ls` 在下載或建立過後列出映像檔。在 Linux 上，移除 Cua 的最後一步會請 Docker 刪掉 Cua 的映像檔，所以這些伺服器的 PATH 最前面是假的 Docker CLI（[`fake-cli/fake-docker.cjs`](fake-cli/fake-docker.cjs)，`test.use({ fakeDocker: true })`）：絕不會碰到執行測試的那台電腦的 Docker。它在 `cua mcp` 旁邊提供電腦檢視器的替身，和 cua-spacesd 提供 Cua 的一樣（同樣政策下的頁面，會把連結的票證存進自己的儲存空間、gRPC-web 呼叫、OpenMedia 的回應、`rcdp.v2` 串流，頁面不管票證是哪種都會送出每個按下的鍵），並記下每個呼叫帶的票證種類，以及每個按鍵所在串流的票證種類。Harness Relay 旁邊的電腦（`direct:<主機>:<連接埠>`）在假的 cua 拿到權杖（`CUA_ENV_TOKEN`）時才算在執行，它把拿到的權杖寫進紀錄（`directToken`），讓測試確認權杖是經由環境變數來的；它絕不是假 cua 自己的沙箱，也沒有檢視器。Claude Code 的假 CLI 用 `e2e:mcp` 呼叫電腦工具，在完全存取下。

| 情境 | 檢查的內容 |
| --- | --- |
| agent 查看電腦，使用者旁觀、接手、點擊與打字、交還；在設定刪除它，再移除 Cua | 設定的**電腦（Cua）**那一列顯示 **Cua 0.36.39 (installed by Harness Relay)**；`computer_screenshot` 在第一次使用時建立電腦（`sb create linux --name relay-…`），並說明截圖的大小；**⋯ → Computer** 開啟面板，**On**、agent 在操作、畫面是 PNG；旁觀時點擊畫面不會送出；**Take control**：點畫面中央會送到 Cua 上大約對應的像素，打的按鍵送成文字，Enter 送成按鍵；這段期間 agent 的呼叫會被拒絕並說明原因；**Hand back to the members**，**Lately** 列出使用者接手；面板上沒有刪除按鈕；在設定的**電腦（Cua）**列出它的工作目錄與 **used by 1 chat**，確認後在那裡刪除它（`sb rm`），清單變空；確認 **Remove Cua** 後顯示 **Removed Cua.**，等電腦刪除後向假的 cua 要求 `--json cache prune`，絕不要求 `host`（那會取消使用者自己設定的 Cua 主機）；在 Linux 上沒有 Cua 沙箱留下時，會要求假 Docker 刪掉 Cua 的輔助容器與它的兩個映像檔，而且只有這些（絕不刪 `node:22`）；在 macOS 與 Windows 上不會要求 Docker 刪任何東西；那一列又提供 **Install Cua**。 |
| agent 請使用者接手 | `computer_hand_over`：卡片 **@Claude asks you to take over the computer** 附上原因；**Take control of the computer** 開啟面板，由使用者操作並顯示 agent 的原因；在面板留言並按 **Hand back to the members** 結束：agent 只知道這件事與留言，卡片顯示 **Handed back (computer): Signed in**。 |
| 設定頁下載桌面映像檔 | 設定的那一列說映像檔 **Not downloaded yet**；假 cua 的下載失敗時，**Download the desktop image** 失敗並用 cua 的話說明（**Could not download the desktop image: cua: provider not configured: …**）；放慢的 **Download again** 顯示進度條，按 **Cancel** 停止，設定列回到原樣；接著 **Download the desktop image** 下載它，顯示 **Downloading the desktop image…**、324 MB 中已下載多少與進度條，接著 **The desktop image is downloaded**，重新載入後也一樣，不再有按鈕；三次都要求假 cua 下載 `ghcr.io/trycua/linux:24.04`，並帶 `CUA_LOG=info,bollard::read=debug`。 |
| 設定頁把 Cua 退回上次更新保留的那一份 | 假 cua 連結到 `<data>/clis/cua`（0.36.39）與 `<data>/clis/cua.previous`（`fake-version` 寫 0.31.2），有一台電腦開機：那一列寫 **Cua 0.31.2, the version before the update, is kept beside it: if this version gives trouble, you can go back to it.**；**Roll back to Cua 0.31.2** 先問（會先關閉開機中的那台電腦、刪除 Cua 0.36.39，按 **Update** 會再裝回來），關閉電腦（`sb suspend`），接著顯示 **Rolled back to Cua 0.31.2.**；那一列寫 **Cua 0.31.2 (installed by Harness Relay)** 並提供 **Update Cua to 0.36.39**，不再提供退回，`cua.previous` 也不在了。 |
| Cua 的檢視器經過 Harness Relay 的代理開啟，只有使用者接手時才能輸入 | **Open in Cua's viewer** 在 `127.0.0.1` 上、不是伺服器的 port 開啟分頁，網址與儲存空間裡都沒有 Cua 的票證；它以觀看串流、剪貼簿關閉，按鍵只會送到票證只能看的串流；在面板按 **Take control**：分頁自己重新載入，以能輸入的串流與剪貼簿串流，按鍵送到能輸入的串流；**Hand back to the members**：它重新載入回到觀看，下一個按鍵送到只能看的串流；每個呼叫都帶著 Cua 的票證到達檢視器，頁面也沒有帶瀏覽器的 cookie（127.0.0.1 上其他應用程式的 cookie，瀏覽器會送給代理）；**Turn off**：分頁的網址不再回應。 |
| 沒有 Cua | 設定的那一列提供 **Install Cua** 並說明會安裝什麼；面板說明沒有安裝 Cua，它的 **Install it in Settings** 開啟 `#/settings/apps/computer`：**Computer (Cua)** 那一列已展開，它的 **Install Cua** 在畫面上。 |
| Harness Relay 旁邊的電腦（`RELAY_COMPUTER`） | 伺服器設了 `RELAY_COMPUTER=direct:computer:3211` 和一個權杖檔：設定的那一列寫著 **The computer beside Harness Relay** 和它的位址，沒有 **Download the desktop image**，也沒有 **Folders' computers**；**Check the connection** 說 **Answers: computer:3211**，旁邊不會出現 **Not connected**；`computer_screenshot` 經由 `mcp --sandbox direct:computer:3211` 拍下它；面板寫著 **Connected** 和所有對話共用它，沒有 **Open in Cua's viewer**；**Disconnect** 和 **Connect** 改變狀態，之後設定那一列寫著 **Connected**；假的 cua 從沒被要求建立、暫停、恢復、重新啟動或刪除沙箱，也沒下載映像檔；每次都從環境變數拿到權杖，絕不在命令列上。 |

安裝 Cua 會從 GitHub 下載它的發行版，這些測試從不這麼做：`test/computer.test.ts` 用替身壓縮檔安裝它，並回報下載進度；`test/computer-routes.test.ts` 則確認安裝成功後會自動開始下載桌面映像檔。

## 用 OAuth 登入的帳號

[`oauth.spec.ts`](specs/oauth.spec.ts)：在**設定 → 工具** 選**郵件 → Outlook** 或**行事曆 → Outlook**，對這台電腦上 Microsoft 登入頁面與 Graph 的替身，以及只接受替身給的 Exchange Online 權杖、以 XOAUTH2 登入的 Exchange Online IMAP 與 SMTP 替身測試，測試的伺服器指向它們（`RELAY_MICROSOFT_LOGIN_URL`、`RELAY_MICROSOFT_GRAPH_URL`、`RELAY_MICROSOFT_IMAP`、`RELAY_MICROSOFT_SMTP`）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 帳號在新分頁用 Microsoft 登入，回到 web app 自己的回呼頁面，它的行事曆加入行事曆工具 | — | 選 **Outlook** 可查看該服務的設定。還沒有註冊 app 時，按**設定 Microsoft 登入**會開啟共用的**登入設定（OAuth 2.0）**，顯示要允許的重新導向網址（`http://127.0.0.1/oauth/callback`），並填入用戶端 ID。**用 … 登入**（Sign in with …）在新分頁打開替身的頁面，「設定」顯示正在等待；它的 **Allow** 把那個分頁帶到 `/oauth/callback`，頁面顯示 **已登入 …**（Signed in as …），並把授權碼與 state 從網址拿掉；替身只看到一次用 PKCE 驗證碼交換授權碼。接著「設定」顯示帳號 **已連線**（Connected），它自己的行事曆出現在行事曆清單中，沒有 **編輯**（Edit）；**管理行事曆**會將預設行事曆標為**已加入**。加入另一個後再全部移除，仍可在同一帳號按**選擇行事曆**重新加入。然後替身拒絕這個帳號的權杖與它的更新（`invalid_grant`，就像在 Microsoft 撤銷了登入）：它的行事曆的 **測試**（Test）說登入已經失效，帳號接著顯示 **需要重新登入**（Needs a new sign-in）與原因，以及 **重新登入**（Sign in again）。**重新登入** 再次打開替身的頁面，它的 **Allow** 讓帳號重新連線（第二次交換）；再被拒絕一次後，重新打開的**管理行事曆**說登入已經失效，帳號不用 **測試** 就又顯示 **需要重新登入**。在**登入設定（OAuth 2.0）**的 **Microsoft** 區塊按**解除帳號連結**，會先列出受影響的服務。同一註冊的另一個帳號與手動行事曆會保留。確認後會說明要到 Microsoft 哪裡移除 app 的存取權，並移除帳號與它的行事曆。 |
| 相同電子郵件地址的 Google 與 Microsoft 帳號可各自解除連結 | — | 兩個服務提供者分別列出該地址及其授權用途。在 Microsoft 下按「解除帳號連結」只會列出 Outlook 行事曆與舊版 Teams 存取權。取消會保留帳號，確認後 Google 的 Gmail、Drive 和文件授權仍可使用。 |
| 為郵件用 Microsoft 登入的帳號加入它的郵件帳號，它的「測試」以 XOAUTH2 登入它的 IMAP 與 SMTP 伺服器 | — | 在**郵件 → Outlook** 按**用 … 登入** 與替身的 **Allow** 只為郵件登入帳號（交換一次授權碼）。**郵件**會列出這個帳號。它的郵件帳號 `Outlook · ming@contoso.com` 加入郵件帳號，用替身伺服器（`127.0.0.1`），沒有 **編輯**，也沒有加入行事曆。它的 **測試** 顯示 **Connected: the sign-in works.**，替身看到 IMAP 與 SMTP 以這個帳號進行的 XOAUTH2 登入，各用一個 Exchange Online 的權杖（不是 Graph 的）。只從郵件帳號移除它（確認）後，帳號的 **加入信箱**（Add mailbox）不必重新登入就再加入它，之後這個按鈕就不見了。從行事曆登入並選取相同的 Microsoft 帳號後，原有的郵件帳號會新增行事曆用途，Teams 權限維持關閉。等候授權時無法從郵件再開始登入。回呼頁面連回常用 App，同一帳號具有兩種用途。移除信箱後，如果共用的登入失效，收合的郵件列會顯示**需要重新登入**。從郵件重新登入可恢復兩項授權，再按**加入信箱**即可加回信箱。在共用 OAuth 設定的 **Microsoft** 區塊解除該帳號連結前會列出兩種用途，確認後才移除信箱與行事曆。 |
| 較早的回應延遲時依舊正確移除資源 | — | 同帳號第一個行事曆的刪除回應延遲，不會讓已刪除的第二個行事曆重現。來自行事曆的較早清單回應也不會讓已移除的信箱重現。兩個服務中都仍可從該帳號加回資源。 |
| 找到常用 App 的連線方式 | — | 十一列中，郵件與行事曆排在最前面。Teams 可直接登入 Microsoft，Slack 提供可用鍵盤操作的 Claude、Codex 連線。Drive 提供 Google OAuth 與獨立的 Google 文件編輯授權。 |
| 三個服務共用 Google 桌面用戶端 | — | Gmail、行事曆與 Drive 會開啟同一份用戶端表單。儲存後三者皆可登入，各服務向 Google 要求授權時都使用已儲存的用戶端 ID 與該服務的權限範圍。已設定的 Gmail 與 Google Calendar 各只顯示一個登入按鈕。 |
| 重試失敗的儲存並保留較新的草稿 | — | 儲存失敗可重試，較舊的請求完成時也不會覆寫另一個服務提供者較新的草稿。 |
| 從登入設定開啟教學（英文、繁體中文） | — | 兩家服務的連結會在新分頁開啟 Relay 隨附的本機圖解。步驟和圖片可以讀取，手機與桌面上的圖片都保持原比例，並可點開原圖。編輯註冊資料時會顯示該服務的指南。 |
| OAuth 設定的桌面與手機版面 | — | 不同螢幕寬度下，說明、按鈕和表單控制項之間都有足夠間距。 |
| Google 用戶端缺少密碼時 | — | Google 登入、Drive 讀取與文件編輯按鈕停用，原因、設定捷徑和圖解仍可開啟。完成設定後即可授權。已設定的 Outlook 與手動信箱仍可使用。 |
| OAuth 設定無法載入時仍可手動設定帳號 | — | OAuth 設定請求失敗時，仍可在郵件的**其他信箱**表單儲存手動設定的 IMAP/SMTP 信箱，也可從行事曆的**其他（CalDAV）**開啟表單，儲存使用密碼的 CalDAV 網址。重新整理後，兩者仍在各自的服務列。 |
| 從常用 App 連結多個本機 Obsidian 筆記庫 | — | 若選取的資料夾中含有一般資料夾，整批都不會加入。兩個同名筆記庫會分別顯示完整路徑，重新整理後仍在。解除其中一個筆記庫的連結後，另一個筆記庫仍保持連結，磁碟上的筆記也會保留。 |

## 簡化的常用 App 快速連結

[`simplified-auth.spec.ts`](specs/simplified-auth.spec.ts)：**設定 → 工具 → 常用 App** 內的免 OAuth 快速連結與簡化版 Google OAuth 用戶端匯入。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| Gmail 應用程式密碼快速連結與託管連接器 | — | 選取 **Gmail** 時，應用程式密碼表單與 Claude／Codex 託管連接器顯示於直接 OAuth 上方；免設定 OAuth 即可儲存 Gmail TLS IMAP／SMTP 信箱。 |
| Google Calendar 唯讀私密 `.ics` 訂閱連結 | — | 儲存私密 HTTPS `.ics` 網址後顯示唯讀徽章與遮罩網址（原始私密權杖與查詢參數絕不出現於 DOM 或 `/api/connectors`）；**其他（CalDAV）**也可切換新增 `.ics`。 |
| Outlook 與 Google Drive 快速連結層級 | — | Outlook 在直接 OAuth 上方呈現託管連接器與 Microsoft Graph PowerShell 裝置登入；Google Drive 在直接 OAuth 上方呈現託管連接器。 |
| Google Personal Mode 捷徑與 `client_secret.json` 匯入 | — | **登入設定（OAuth 2.0）→ Google** 提供 Google Cloud Personal Mode 連結，拒絕 `web` 類型 JSON 並顯示警示，匯入桌面版 `installed` JSON 時於本機自動填入並完成儲存。 |
| 多尺寸響應式版面 | — | 在淺色與深色主題下，`1280×800`、`768×1024`、`390×844` 與 `320×568` 皆無水平捲動溢位。 |

## 直接連結 Microsoft Teams

[`teams.spec.ts`](specs/teams.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 從 Teams 列安裝 PowerShell 7 | — | 缺少 PowerShell 時會出現安裝按鈕，準備期間重新整理仍可查看進度。本機測試套件雜湊值不符時會出現錯誤，重試後會驗證替換後的套件、解壓縮，確認 PowerShell 可啟動，再安裝 Graph 模組並開放登入。 |
| 修復無法載入的 Graph 模組 | — | Relay 沿用可正常載入的既有模組。系統模組無法載入時，Relay 在私有資料夾驗證替代模組並保留原檔。該私有副本日後損壞也可再修復。 |
| 透過 Graph 直接連線讀取、擬稿與送出 | Claude Code | 以本機 PowerShell 替身測試安裝 Graph 模組、用裝置代碼取得唯讀權限、選擇助理及查詢 Teams。經第二次裝置登入取得發送權限後，按**先不要**（Not now）不會發文，按**確認送出**（Confirm and send）才會傳送預覽的完整文字。解除連結後助理無法存取。這個測試有 150 秒，因為在忙碌的 Windows 執行器上，它的三個回合可能各要等快照的 git 程序好幾秒。 |

## 需要登入的 MCP 伺服器

[`mcp-oauth.spec.ts`](specs/mcp-oauth.spec.ts)：**設定 → 工具 → 工具庫 → MCP 伺服器**，HTTP 伺服器自己的登入（MCP 的授權），對這台電腦上的替身測試：一台回 401 並指出它受保護資源中繼資料的 MCP 伺服器，以及它的授權伺服器，發行者帶有路徑（RFC 8414 的中繼資料、註冊、有「Allow」連結的授權頁面（測試要求時放在它自己的另一個位址）、檢查 PKCE、重新導向網址與 `resource` 的權杖端點、只能用一秒的存取權杖、撤銷）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 從整列連結 Notion 或 Heptabase | — | 按服務名稱或列內留白都會開啟授權頁。淺色與深色模式中，游標移到服務列上都會醒目顯示整列。等候登入時，仍可貼上網址、重開登入頁或取消。Notion 會讀出登入與登出結果，若使用者已移至其他 App，鍵盤焦點會留在該處。 |
| 工具庫的 MCP 伺服器在新分頁登入，回到 web app 的回呼頁面，成員這一回合在伺服器的標頭拿到它的權杖 | Claude Code | 伺服器透過 API 加入。它那一列的 **登入**（Sign in）在按下時就開一個新分頁，在授權伺服器註冊一個用戶端，用頁面自己的重新導向網址（`<origin>/oauth/callback`），再把分頁送到授權頁面，那一列則顯示在等它；按 **Allow** 把分頁送到 /oauth/callback，頁面說已登入這台 MCP 伺服器，並把授權碼與 state 從網址拿掉，返回的連結開到工具庫的 MCP 伺服器（`/#/settings/tools/mcp`）。那一列接著顯示 **已登入**（Signed in）與時間；交換授權碼時以伺服器的網址為資源。Claude Code 成員的一回合：假的 Claude Code 拿到的伺服器帶著 `Authorization: Bearer <最新的存取權杖>`（每個權杖請求都指名資源）。在授權伺服器撤銷登入後（更新被拒，`invalid_grant`），過一秒、它的權杖剩不到一半時：下一則回覆有這一回合沒給這台伺服器的說明（它的登入已經失效），假的 CLI 也沒拿到它。設定頁那一列顯示 **需要重新登入**（Needs a new sign-in）與原因；**重新登入**（Sign in again）用保留的用戶端再登入一次（不再註冊），被它取代的更新權杖也被撤銷。**登出**（Sign out，確認後）：那一列說已登出、標籤消失、**登入** 又出現，授權伺服器也收到這次撤銷。即使發行版缺少註冊設定，已連結的服務仍可從卡片登出。 |
| 登入頁面在另一台主機的工具庫 MCP 伺服器，會先說明在哪裡，按 **繼續** 才打開 | — | 授權伺服器的中繼資料把登入頁面放在和發行者不同的位址（另一個埠）。**登入** 不打開頁面（按下時開的分頁又關掉）：那一列顯示「你會在 <那台主機> 登入，它不是 <發行者的主機>。」以及 **取消** 和 **繼續**，還不等任何頁面。**取消** 讓它消失，什麼都沒登入。再按 **登入**，然後 **繼續**：頁面在那台主機的新分頁打開，按 **Allow** 讓伺服器登入（那一列顯示 **已登入**）；每次登入都註冊自己的用戶端，取消的那個不會保留。 |
| 連結及解除連結代管的 Slack 帳號 | Claude Code、Codex | Slack 的 Claude 與 Codex 連線各自有狀態。Codex 一開始回報可呼叫的 App。從供應商頁回來或按**重新檢查連線**，Codex 會透過 Slack 的唯讀個人資料工具驗證所選帳號，狀態回應不包含個人資料。只開啟頁面後取消不會授權。在供應商管理頁移除連線後，另一個供應商與 Relay 的授權仍保留。 |
| 管理既有的 Slack 共用連線 | — | 按 Slack 這一列的**管理**，可重新登入或登出既有連線。登出後，MCP 伺服器仍有返回常用 App 的連結，開到 Slack 那一列（`#/settings/apps/slack`）。 |

## 修改對話的歷史

[`history.spec.ts`](specs/history.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 編輯訊息後重新送出：取代它之後的內容 | Claude Code | 編輯框警告重新送出會刪掉之後的內容；之後對話裡是修改過的訊息與一則新的回答。 |
| 對已完成的回答重試，成員再回答一次 | Grok | CLI 再次收到 prompt，對話裡仍然只有一則回答。 |
| 從回覆建立的子分支獨立繼續 | Codex | 在回覆下方打開的對話框預設選著**帶著紀錄，換個問法**；選**從這裡分出去**只是選取，按**建立新對話**才建立。新對話保留帶底線與右側斜箭頭的來源連結，下一則訊息只出現在子分支。 |
| 開新議題帶入指定紀錄 | Codex | 側欄對話列的 ⋯ → **從這裡另開一個對話** 預覽最近可用回覆，訊息操作預覽指定回覆；找到回覆後焦點移到選著的選項，畫面很矮時**建立新對話**仍在畫面中；Escape 把焦點還給對話列的 ⋯。兩個新議題各自在頂層，建立後聚焦輸入框。把新議題單獨移到業務群組（它的 ⋯ → **移到…**），再刪除訪談來源（它的 ⋯ → **刪除對話**），仍可用複製的紀錄繼續對話。 |

## 複製與分享

[`share.spec.ts`](specs/share.spec.ts)：分享透過使用者自己的 `gh`，這裡是假的那個。分享的連結（`share.harnessrelay.app`）由分享連結自己的程式回應（`share-link/link.ts` 的 `handle()`，由測試攔截，讀假的 gist），它把讀者送到 Harness Relay 的分享頁（`site/share/`），分享頁以儲存庫裡的樣子放在網站的網址打開，GitHub 的原始檔與 API 由測試代替（`e2e/support/share.ts`）；分享頁自己的測試打開它們自己寫的 gist，不需要伺服器。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 複製以網址開頭、下方有中文段落的使用者訊息 | Codex | 模擬 iPhone 的瀏覽器識別字串，確認按鈕讓瀏覽器複製選取的文字，貼回輸入框時保留網址、空行與段落。 |
| 回答的複製按鈕複製的是 Markdown，而不是畫面上的文字 | Codex | 剪貼簿裡是原始內容（標題、表格的直線、程式碼區塊的圍欄），按鈕顯示已複製。只在 Chromium。 |
| 分享對話框把整個對話，或到某則回答為止的部分，複製成 Markdown | Claude Code | 標題列的對話框（**把這段對話分享出去**，沒有分享範圍可選，焦點在**建立分享連結**）用**複製成 Markdown** 複製整段對話；某則回答自己的**分享**預設選著並聚焦**到 @Claude 這則回覆為止**，只複製到它為止，選**整段對話**後則複製整段；**取消**會關掉它。只在 Chromium。 |
| 分享有應用程式預覽卡的對話 | Claude Code | 分享整段對話時可選擇回覆連結的 HTML 檔，分享頁包含兩個問題。從第一則回覆分享時，內容到該則為止。預覽卡只出現在聊天畫面。 |
| 分享的對話是瀏覽器產生的頁面做成的 secret gist，在 Harness Relay 的網站上打開，在設定中列出直到移除 | Claude Code | `gh gist create --filename index.html …` 存下一個 secret gist，頁面有問題與回答，但沒有中間的步驟（思考、工具）；對話框裡直接寫著**連結已建立。**，不再有**建立分享連結**；連結是它的分享連結（`https://share.harnessrelay.app/relay-e2e/<id>`），旁邊是 gist 本身的連結；頁面的 head 寫出誰回答、對話怎麼開頭（`<meta name="description">`），並在樣式之前放著瀏覽器畫的卡片。打開時（分享連結由 `share-link/link.ts` 回應，儲存庫的 `site/` 放在網站的網址、假 `gh` 的 gist 放在 GitHub 原始檔的網址，都由測試攔截，離線進行），連結只讀一次 gist 的原始 `index.html` 就前往分享頁（`https://harnessrelay.app/share/#relay-e2e/<id>`），分享頁再讀一次，完全不呼叫 GitHub 的 API，說明這是誰的 gist 並附上它在 GitHub 上的連結，使用頁面的標題，並把回覆顯示在只允許彈出視窗的 sandbox 框架裡。**設定 → 分享**列出它（標題附底線與右側外連圖示），按**移除**會刪掉 gist（`gist delete <id> --yes`）；之後它的連結會在問過一次 GitHub 的 API 它是否在別處（這裡被拒絕）後，說這個分享已經不在了，並附上**回到首頁**（Back to the home page）。 |
| 分享連結的預覽有對話的標題、誰回答、對話怎麼開頭，以及瀏覽器畫的卡片 | Claude Code、Codex | Claude Code 與 Codex 的團隊，對話標題 *Pelican facts*。它的分享連結以 Apple 連結預覽的方式（`facebookexternalhit`）讀取：`og:title` 是 *Pelican facts*，`og:description` 與 `description` 是 *Claude Code and Codex answered: What do pelicans eat?*，`og:url` 是連結本身，`og:image` 是它的 `/card.png`（1200×630，`summary_large_image`），英文，沒有腳本。它提供的卡片是 1200×630 的 PNG，標誌、標題與底部三個區塊都有字，底部邊界以下沒有。Chromium 與 WebKit。 |
| 分享頁上的音檔改成一句說明，從連結打開的播放器不放進去，連結保留 | Claude Code | 回覆嵌入一個 WAV 檔（`![Voice](voice.wav)`）也連到它（`[Take two](voice.wav)`），並按**播放**打開了播放器：分享出去的頁面（沒有附上檔案）在嵌入播放器的位置寫 *(Audio not included: Voice)*，保留 *Take two*，沒有 `<audio>`、播放器，也沒有**播放**。 |
| LaTeX 數學式在聊天室裡排版、金額不動，分享頁上改用 MathML，不帶 KaTeX 的字型 | Claude Code | 回覆裡有數學式（`e2e:math`）：`$r$`、`\(n\)` 與一個平均值在行內排版，一行 `$$…$$` 與一個 `\[ … \]` 區塊各自獨立成一行顯示，*it costs $5 and $10.* and *Prices written 100$ or 80$ stay, and so does array[0].* 照原樣顯示（寫在數字前或後的金額，以及跳脫的方括號），沒有顯示原始碼，KaTeX 的字型已載入，行內數學式的每一段都裁在自己的位置（`clip-path`）；在 320px 寬時頁面與聊天室都不會左右捲動，獨立一行的數學式在自己的框裡捲動，沒有地方可斷行的平均值獨立成一行、在自己的框裡捲動，回到 1280px 時又回到行內。分享頁上五個數學式都是 MathML（兩個獨立一行，各附它的 LaTeX），沒有 KaTeX 的 HTML、樣式或字型；行內的在那裡同樣裁在自己的位置；平均值在那裡標為長的，在 320px 寬的檢視頁上換到下一行並在自己的框裡捲動，頁面與框架都不會左右捲動。 |
| 收合成一行的團隊設計，在分享頁上仍能從那一行展開，不需要腳本 | Claude Code | 確認並回答後，設計在聊天中是一行；在檢視器上是一個 `<details>`（*Answered: @Claude · View team*），按那一行展開整份設計（成員與角色；那一行改寫 *Hide*），再按一次收合，裡面沒有 app 的按鈕或勾選框。 |
| 分享時還在等待決定的卡片，在副本裡是灰色的，按鈕停用，也不含卡片裡的內容，上方有副本的資訊列 | Claude Code | 在完全存取下提議的 Obsidian 筆記成為待送出匣卡片；分享出去的頁面最上方是資訊列（標題、*Shared on* 與日期、*This is a shared copy*，沒有連結），卡片是 `share-decision`：卡片的種類、*Was waiting for a decision*（當時等待決定），**Create note** 與 **Not now** 都停用，旁邊是 *This is a shared copy*；頁面內文沒有 *Needs your decision*（需要你決定）也沒有 `decision-card`，卡片裡沒有筆記的內容與路徑。在分享頁的**免費下載**（Download free）下方，框架顯示資訊列（沒有連結）與卡片，按鈕停用。 |
| gh 未登入時，分享會說明如何登入，什麼都不分享 | Grok | `E2E_FAKE_SIGNED_OUT=gh`：說明中寫著 `gh auth login`，可以再按一次**建立分享連結**，也沒有存下任何東西。 |
| gh 未登入時，對話框用 GitHub 的代碼登入它，再建立連結 | Grok | **登入 GitHub** 在伺服器上執行 `gh auth login --web --hostname github.com`；對話框顯示 GitHub 的代碼和它的裝置頁面（終端機的指令仍保留，作為另一種方法）；測試核准之後（假 `gh` 的 `fake-github/approve`），gh 就登入了，對話框會自己建立連結。 |
| 從對話框開始的登入可以取消，也能再開始 | Grok | **取消**會停止 gh 的登入（對話框顯示已取消，代碼消失），什麼都沒分享，**登入 GitHub** 會開始新的登入並顯示它的代碼。 |
| 被 GitHub 拒絕的登入會說明，附上 gh 的訊息，也能再試 | Grok | 被拒絕（假 `gh` 的 `fake-github/deny`）：顯示登入失敗與 gh 自己的錯誤，什麼都沒分享，**登入 GitHub** 又出現。 |
| 對話框再次打開時接手仍在等待的登入，一次失敗的詢問也保留它的代碼 | Grok | 在 gh 等待時關掉再打開對話框、再按**建立分享連結**：顯示同一組代碼，不會開始新的登入（只有一次 `auth login`）；中斷一次詢問，代碼仍留在畫面上；核准後，接手的登入只建立一個連結。 |
| gh 未登入時，在設定移除分享會在那裡登入，再移除 | Grok | 先透過對話框的登入建立一個分享，再讓 gh 登出（刪掉假 gh 的 `signed-in`）：在設定按**移除**會顯示同樣的說明，在那裡登入（說明接著只寫已登入 GitHub。與接下來怎麼做，卡片上也不再說 gh 沒有登入），下一次就移除成功（移除會先詢問，所以不會自己重做）。 |
| 網路很慢時，登入後仍只建立一個連結，而且只建立一次 | Grok | 每次詢問登入狀態都要 2.5 秒（比兩次詢問的間隔一秒還久）：核准後對話框只建立一個連結，還在路上的回應不會再建立第二個。 |
| 沒有 gh 時，分享會直接引導到「設定 → 工具 → 常用 App → GitHub」安裝 gh | Claude Code | 無法啟動的 `gh` 會提示先安裝 GitHub CLI，直接連到 `#/settings/apps/github`（**Install GitHub CLI in Settings**），不再顯示終端機安裝／登入指令，在 320、390、768、1280px 皆無橫向捲動，點下去會打開設定頁已展開的 GitHub 列並顯示 **Install GitHub CLI**。Windows 上跳過，因為那裡不能用 `#!` 行代替不存在的程式。 |
| 沒有 gh 時在繁體中文觸控手機上保持 ≥ 44px 點擊高度、無橫向溢位並點擊直達設定頁 GitHub 列 | Claude Code | 在 390×844 觸控視窗與繁體中文介面下，**前往設定安裝 GitHub CLI** 高度 ≥ 44px、無橫向溢位、無終端機指令，點擊後直達 `#/settings/apps/github` 並顯示 **安裝 GitHub CLI**。Windows 上跳過。 |
| 分享頁：一起附上的檔案在新分頁下載 | — | 一個 gist 頁面（由測試寫入，沒有伺服器）連到第二個 gist 裡不是文字的檔案，GitHub 會以下載提供：在分享頁的框架裡點它會完整下載（框架的 `allow-downloads`）。不在 WebKit 執行，Playwright 下的 WebKit 不會下載連結打開的任何東西。 |
| 分享頁：以前分享的頁面，資訊列不顯示「用 Harness Relay 打開自己的團隊」的連結 | — | 一個中文的 gist 頁面（由測試寫入，沒有伺服器），資訊列照 app 以前的寫法：標題、*分享於* 與日期、*這是分享的副本*，以及 *用 Harness Relay 打開自己的團隊 →*。在分享頁的框架裡，資訊列保留前三樣，沒有連結；回覆裡同樣文字、同樣 class 的連結還在（`site/assets/share.js` 的 `RETIRED` 只拿掉資訊列裡的那個）。 |
| 分享頁：gist 的頁面不執行、不載入任何東西，也不能把頁面導到別處 | — | 一個惡意的 gist 頁面：它的腳本和圖片的 `onerror` 什麼都加不進去，別處的圖片與重新整理都連不到；它指向最上層、帶 `rel="opener"` 與沒有 target 的連結，都在新分頁打開，新分頁的頁面拿不到 `opener`（所以不能把分享頁的分頁導走），表單也送不出去；分享頁的網址保持不變。 |
| 分享頁用頁面或瀏覽器的語言說明它不能顯示的情況 | — | 中文頁面的上方列也是中文，並使用它的標題，網站的頂列也是（標誌連到 `../zh-TW/`，**免費下載**連到 `../zh-TW/`）；`#` 後面換成另一個 gist（不重新載入）、而它沒說是 Harness Relay 做的，就不顯示，也不用它的標題；沒有指向 gist 的網址不會問 GitHub，並說這個分享已經不在了，附上**回到首頁**，沒有**重試**；GitHub 回 503 時說「現在無法載入這份分享。」，HTTP 503 收在**詳細資訊**（Details），也不問它的 API，GitHub 有回應後按**重試**（Retry）就會顯示頁面；離線時有一行說明這頁的文字還在，恢復連線後消失。 |
| 擁有者改了名稱或連結沒寫擁有者時，分享頁透過 GitHub 的 API 找到 gist | — | 原始檔在舊名稱底下回 404：問一次（替身）API，它指出新名稱底下的原始檔，上方列寫出新的擁有者；只有 id 的連結先問 API；在現在的擁有者底下則完全不問 API。 |
| 設定 → 進階 → 分享的對話維持固定高度上限、直向捲動並固定批次操作列、不影響同層清單，於 1280px、768px 與 320px 無橫向溢位 | — | 無項目時不呈現 `.share-list-scroll`；填入 12 筆已分享對話與專案後，`.share-list.share-list-scroll` 高度維持上限（1280px、768px `<= 360px`；320×568 `<= 284px`，受 `50dvh` 約束），套用 `overflow-y: auto` 與 `overflow-x: hidden`，直向捲動時 `.share-list-bar` 固定於上方且勾選列會即時更新**移除已選取的（1）**，`#settings-browsers` 清單不受影響，頁面與清單均零橫向捲動。 |
| 設定 → 進階 → 分享的對話於繁中觸控手機維持 ≥ 44px 觸控目標、固定高度捲動與零橫向溢位 | — | 在 390×844 與 320×568 繁中觸控視窗下，`.share-list.share-list-scroll` 維持固定高度上限（`<= 300px`／`<= 284px`）並可直向捲動、零橫向捲動，全選列、批次移除按鈕、各列 44×44 勾選點擊區、標題連結與各列移除按鈕皆達 ≥ 44px，且全選列與批次移除按鈕垂直置中（差 ≤ 1.5px）。 |

## 側邊欄

[`sidebar.spec.ts`](specs/sidebar.spec.ts)、[`workspace-ask.spec.ts`](specs/workspace-ask.spec.ts)

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 首席 agent 把新對話分進使用者的群組 | Claude Code | 用「新對話」旁 ▾ 的**新群組**（New group）建立的群組，收到第一則訊息提到它名稱的新對話。 |
| 標題列顯示較長的問題 | Claude Code | 開啟以網址開頭、具完全存取權且設有每日排程的對話。桌面和平板會顯示超過簡短標題的文字。手機保留權限標示與選單的空間，點標題可查看較長的文字。 |
| 重新命名與刪除對話 | — | 標題列與側邊欄的標題都改變；對話列的 ⋯（滑過時出現）以對話命名，列出**釘選**（Pin）、**從這裡另開一個對話**（Start a new conversation from here）與**刪除對話**（Delete conversation），還沒有群組時沒有**移到…**；**刪除對話**會把它從側邊欄與伺服器上移除，並改為顯示首頁。 |
| 「新對話」旁的 ▾ 和首頁的 ▾ 都列出新會議筆記、新專案、新自動任務與新群組，各附一行說明用途；下方那一列並排搜尋與問首席成員；新群組覆蓋新對話列，搜尋跳出對話框，新自動任務打開它的頁面 | — | **新對話**（New chat）和它的 ▾（**其他新增**，More to create，選單按鈕）在同一列，▾ 是右邊的窄欄，兩個一樣高；下方為兩欄並排的**搜尋**（Search）與**問首席成員**（Ask lead）。▾ 的選單列出**新會議筆記**（New meeting notes）、**新專案**（New project）、**新自動任務**（New automation）與**新群組**（New group），每項下面一行說明用途；第一項取得焦點，向下鍵移到下一項，Escape 關閉選單並把焦點還給 ▾。側邊欄收合時，首頁主要連結旁自己的 ▾ 列出同樣四項，它的**新群組**會讓側邊欄重新出現，群組名稱欄位取得焦點。從側邊欄 ▾ 選**新群組**，名稱欄位取得焦點並取代整個**新對話**列（同高同位，下方的**搜尋**與**問首席成員**留在原位不動），按 Escape 還原**新對話**並把焦點還給 ▾；**搜尋**會打開**搜尋對話**模態對話框並聚焦搜尋欄（按 Escape 關閉並還原焦點到**搜尋**）；**新自動任務**打開它的頁面（`#/schedule`）。 |
| 依 agent 寫的內容搜尋對話 | Codex | 點**搜尋**打開模態對話框，搜尋回答中的文字找到那一個對話，點了關閉對話框並打開該對話。 |
| 搜尋對話框自動分區列出正在進行中、需要你回覆與新回覆的對話 | Claude Code、Codex | 同時有已讀閒置、等你回答、離開後完成（新回覆）與進行中的對話時，點**搜尋**會依序自動列出三個區塊（**正在進行中**、**需要你回覆**、**新回覆**），不列已讀閒置對話；方向鍵可在搜尋欄與各列間移動；輸入關鍵字切到搜尋結果，按**清除搜尋**回到三個區塊；1280px、1024px、768px 與 320px 皆無橫向捲動；點進行中的對話會關閉對話框並直接切換過去。 |
| 在 UI 開始的對話以第一個問題為名：新對話不必填標題 | Claude Code | 新對話的**更多設定**（More settings）沒有標題欄位；對話與它在側邊欄的那一列都以問題為標題（*Plan the spring offsite*），回覆之後也一樣。 |
| agent 回覆時，對話那一列在狀態圓點的位置顯示 app 的載入標示，回覆完就消失 | Claude Code | 回覆很慢時（`e2e:slow=3`），這一列的「回覆中」狀態是旋轉的標誌（`.logo-spinner`，三個圓點），12px，置中在圓點 8px 的位置上（所以標題留在圓點會讓它在的地方）；回覆完成後就消失。 |
| 拖進群組的對話會留在那裡，拖出來則回到「對話」；空的群組只占一行，拖動對話時可以放的地方會亮起 | — | 空的群組在**群組**（Groups）下只占一行：名稱後面寫著「還沒有對話」（沒有可以拖進去的框）；它的 ⋯ 列出**重新命名群組**、**轉成專案**與**刪除群組**。按住滑鼠拖動對話時，每個區塊都有外框（`drop-target`），游標下的那個再填上底色（`drop-over`），寫著「放開就移到這裡」（Drop to move it here）。放開後伺服器存下群組，重新載入後仍在；群組的數字是 1，**對話**（Chats）區寫著「對話都在專案或群組裡」（Every chat is in a project or a group.）。拖到同樣會亮起的**對話**區後，群組被清除，群組又寫著「還沒有對話」。 |
| 分支對話的家族在群組之間一起移動（從側欄建立：對話列的 ⋯ → **從這裡另開一個對話**、**從這裡分出去**，再按**建立新對話**） | Codex | 拖動分支時，原本的對話跟著移動，分支仍在它底下，**對話**區寫著對話都在專案或群組裡。原本那個對話的 ⋯ → **移到…**（Move to…）註明「同一串分支的 2 個對話會一起移動。」，打開的清單是**返回**（Back，取得焦點）、**Billing**（打勾：「目前在這裡」）與**對話**；選**對話**兩個都回來。 |
| 對話左上角的釘選按鈕在滑過時出現，把對話列在群組上方的「已釘選」，最後釘選的在最上面，也能取消釘選 | — | 還沒有釘選任何對話時，**已釘選**（Pinned）已經在，寫著它的一行（*No pinned chats yet. Choose Pin in a chat’s menu.*）。游標移到對話上之前，釘選按鈕是隱藏的（opacity 0），之後出現，中心落在對話列的左上角，不碰到標題，圖示在圓圈正中央，圖釘是斜的（`rotate(-45…)`）、沒有填色；按下後對話列在群組上方的**已釘選**（Pinned），也仍在**對話**區，游標移開後釘選按鈕仍顯示，圖釘立起來、變成黃色，名稱是**取消釘選**（Unpin）；伺服器回報 `pinnedAt`。第二個用鍵盤釘選的對話（從對話按 Tab 會到它的釘選按鈕，按鈕隨之出現；按 Enter）排在前面，重新載入後也一樣，它的 `pinnedAt` 較晚。已釘選那一列的 ⋯ 第一項是**取消釘選**，它的**移到…**勾著它的群組（在別處移到 Billing），也能把它移回**對話**區。**已釘選**的段名和**對話**段一樣：同樣的小字（字型大小、粗細、顏色）在同一個位置，一樣高，第一列離它一樣遠，沒有按鈕、箭頭或數量，在**專案**上方；重新載入後仍是展開的，以前在這個瀏覽器收合過（`relay:collapsedGroups`）也一樣。桌面右上角的 ⋯ 選單預設收起，按 Enter 顯示十一個操作（包含**刪除對話**），Tab 可移到「釘選」。按 Escape 會把焦點移回 ⋯，點選單外也會收起。選單可釘選與取消釘選，並反映側邊欄的狀態。啟用每日自動任務時，911px 寬的視窗仍容得下標題與預覽按鈕。延遲儲存時，只有這個對話的各處釘選按鈕會暫時停用。伺服器拒絕右上角送出的變更（500）時顯示**無法變更釘選**，什麼都沒改。一個從「已釘選」取消、另一個從它的群組取消後，「已釘選」又寫回它的一行，兩個都仍在**對話**區；從右上角取消釘選、從「已釘選」刪除釘選的對話（它的 ⋯ → **刪除對話**）後也一樣。 |
| 對話右上角 ⋯ 選單可刪除一般、分支、自動任務與會議筆記對話 | — | 驗證**刪除對話**（Delete conversation，置於分隔線下方的危險動作）在 1280px、768px、390px 與 320px 皆正常顯示於 `.chat-head-actions` 底部、窄螢幕觸控目標 ≥ 44px 且零橫向溢位；取消確認保留對話；確認後可依序刪除一般對話、含分支的父對話（顯示分支保留確認並保留分支）、自動任務對話與會議筆記對話，自側邊欄與伺服器移除並返回首頁。 |
| 每個 CLI 的狀態點、加入成員與可用數量排得進一行 | — | 十一個 CLI 都已安裝且可用時（在傳到頁面的途中改掉伺服器的回答，「11/11 ready」），這一行沒有超出邊界，第一個點在設定的 ⚙ 正下方，箭頭的尖端對齊下方回報問題圖示的右緣；顯示名稱、箭頭轉向下時也一樣；**在其他裝置打開**的箭頭和它上下對齊。狀態點後面的虛線 **＋**（**加入成員**）連到設定的成員清單，下面列出還不能用的成員。 |
| 回報問題左邊的星星請使用者到 GitHub 給一顆星星、說明怎麼按，並在新分頁打開 repo | — | 星星在回報問題圖示左邊、同一行；對話框請使用者給星星並說明要按哪裡；示意圖寫出 repo 名稱，按下的動畫播三次，只用 `transform` 與 `opacity`；**到 GitHub 按星星**（Star it on GitHub）連到 repo（`REPO_URL`），在新分頁以 `noopener` 開啟，新分頁確實打開（GitHub 的頁面由測試代替，不會連上網路），對話框接著謝謝使用者；**稍後再說**（Later）關閉對話框；用鍵盤再打開時還沒有道謝，按 Escape 關閉後焦點回到星星；按**關閉**或點對話框外面也會關閉。側邊欄的星星與連結上的星星是黃色的（連結上的是實心；側邊欄的在滑鼠移上去時）。 |
| 減少動態效果時，星星對話框的游標停在 Star 上，不播按下的動畫 | — | 示意圖裡沒有動畫在跑；看得到游標與 **Star**，看不到 **Starred** 與實心的星星。 |
| 什麼都還沒有時，側邊欄顯示已釘選、專案、群組與對話四個區塊，各用一行說明放什麼、怎麼開始 | — | 全新的伺服器上，列表依序是**已釘選**（Pinned）、**專案**（Projects）、**群組**（Groups）與**對話**（Chats），各有一行說明（*No pinned chats yet. Choose Pin in a chat’s menu.*、*No projects yet. Choose New project in the menu beside New chat.*、*No groups yet. Choose New group in the menu beside New chat.*、*No chats yet. Start one with New chat above.*），裡面沒有按鈕或連結（群組的 ⋯ 要有第一個對話後才出現）；上方的**新對話**（New chat）會打開 `#/new`。 |
| [快速問首席成員：右側追問面板保留範例提問、即時串流、過濾無效導向、重整保留紀錄與站內導向](specs/workspace-ask.spec.ts) | Claude Code | 點**搜尋**旁的**問首席成員**開啟右側 `LeadAskPanel`（`.side-follow-up-panel` 與 `PanelDivider`），顯示唯讀標籤、五個範例提問與語音麥克風按鈕；以 `e2e:askbadroute` 提問串流回傳工作區總覽並過濾虛構對話、外部連結與未排程自動任務，絕不喚醒任何對話或任務；追問自動帶入已保存的問答歷史；桌機點擊導向卡可在右側面板旁直達 `#/task/<id>/board`、`#/settings/apps/mail` 與通知收件匣；重新整理後紀錄仍保留；目標對話被刪除後該導向卡會顯示 `.gone`（**No longer available**）；收合側邊欄後仍可從 `.sidebar-tools` 開啟且不遮擋開啟中對話的 `.chat-head` 標題；按**刪除**確認後刪除該問答串並恢復五個範例提問。 |
| [快速問首席成員於關閉面板後在背景執行，按鈕顯示進行中／新回覆指示並推送收件匣通知](specs/workspace-ask.spec.ts) | Claude Code | 送出慢速提問（`e2e:slowask=2`）並立即關閉面板後，首席成員持續在背景回答；進行中側邊欄**問首席成員**按鈕顯示旋轉標誌（`.is-running`），完成後切換為綠色未讀新回覆圓點（`.is-unread`）並同步於收合工具列與通知收件匣鈴鐺顯示；點擊收件匣通知即可打開面板檢視完整回答並清除未讀狀態。 |
| [快速問首席成員支援語音輸入轉錄、停止取消與錯誤處理](specs/workspace-ask.spec.ts) | Claude Code | 以模擬麥克風與 `/api/voice/transcribe` 驗證錄音完成後轉錄文字插入輸入框並送出、於 `e2e:slowask` 按停止鈕乾淨中止並標示 **Stopped**，以及 `e2e:askfail` 失敗時於回覆區塊顯示錯誤訊息。 |
| [尚未加入任何可用成員時，快速問首席成員顯示引導空狀態](specs/workspace-ask.spec.ts) | — | 沒有任何可用成員時，打開**問首席成員**會隱藏範例提問與輸入框，改顯示**加入第一位成員**（直達 `#/settings/overview`）與**瀏覽功能導覽**（直接開啟導覽）。 |
| [快速問首席成員在 320px、390px、768px 與 1280px 中英文深淺色皆零橫向溢位](specs/workspace-ask.spec.ts) | Claude Code | 建立兩則已保存問答串讓 **＋ 新問題**、**刪除** 與 `.lead-ask-history` 歷史膠囊切換列同時顯示，在繁中淺色與英文深色下驗證 1280×800、768×1024、390×844 與 320×568 頁面、標題按鈕等高單列與右側面板皆無橫向溢位。 |
| [快速問首席成員支援檔案、圖片、剪貼簿貼上與資料夾上傳、預覽、下載、編輯保留與刪除清理](specs/workspace-ask.spec.ts) | Claude Code | 透過 `.attach-picker` 上傳文字檔與 PNG 圖片、`webkitdirectory` 上傳多層資料夾、並在輸入框以剪貼簿貼上檔案，驗證 `.attach-tray` 預覽、使用者訊息泡泡內圖片／檔案／ZIP 標籤、`/api/workspace/ask/attachments/:id` 正常回傳 200、純附件無文字送出、重整保留、原地編輯保留原附件並允許清空文字重送且清除被截斷輪次，以及按**刪除**確認後僅清理該串磁碟檔案（404）。 |
| [快速問首席成員於暫時性連線失敗自動重試顯示恢復提示，並於失敗後提供單鍵重試](specs/workspace-ask.spec.ts) | Claude Code | 驗證 `e2e:askconn=once` 發生連線中斷時自動重試並顯示 `.msg-notice` 恢復提示後順利完成，且 `e2e:askfail=once` 失敗時顯示錯誤訊息與**重試**按鈕，點擊後原題重新回答成功並在 320px 維持零橫向溢位。 |
| [快速問首席成員支援多則獨立問答、歷史膠囊切換、並行回答、未讀指示與刪除閒置／串流中問題](specs/workspace-ask.spec.ts) | Claude Code | 送出第 1 題後按 **＋ 新問題** 進入空白起始頁（顯示含 1 顆膠囊的歷史列並隱藏刪除鈕），送出慢速第 2 題（`e2e:slowask=4`），在第 2 題串流中切回第 1 題並並行追問（輪數更新為 `2`），確認第 2 題背景完成時膠囊亮起未讀綠點且點擊後清除；驗證重整保留兩串、刪除確認取消保留而確認後切回第 1 題、串流中直接刪除第 3 題不殘留重現，以及刪除最後一串後回到 5 個範例提問起始頁。 |
| [快速問首席成員於行動裝置維持 ≥ 44px 觸控目標，點擊導向卡自動關閉覆蓋層](specs/workspace-ask.spec.ts) | Claude Code | 於 Pixel 7 模擬裝置驗證側邊欄**問首席成員**按鈕、範例提問、`.lead-ask-history-pill` 歷史切換膠囊、附件按鈕、麥克風按鈕、送出按鈕、**重試**按鈕與導向卡皆達 ≥ 44px 觸控高度（標題列動作按鈕維持視覺 ≤ 30px 與 ≥ 44×44 `::after` 觸控範圍）且無橫向溢位，點擊導向卡會關閉全螢幕覆蓋層並導向目標頁面。 |

## 專案

[`task-groups.spec.ts`](specs/task-groups.spec.ts)：專案（程式裡叫 task group）：新專案、把側邊欄的群組轉成專案、移進移出、成員的任務區塊、看板與專案資料夾。Claude Code 的假 CLI 以 `e2e:taskmsg=<對話標題>`（`<task-message>` 區塊）、`e2e:taskcard`（`<task-card>` 區塊，`=<對話標題>` 時放在那個對話）與 `e2e:share`（`<task-share>` 區塊，把它對話的資料夾分享到專案資料夾）寫出區塊，以 `e2e:tasklong=<對話標題>` 寫一則太長、送不出去的訊息（使用者說的話，加上約 5,600 字；再問時改送一則短的），以 `e2e:taskread` 說出它這回合被告知了什麼；它的首席 agent 規劃專案的對話（兩個，第二個依賴第一個；目標裡有 `e2e:plan3` 時三個，第三個依賴第二個；有 `e2e:planfail` 時沒有規劃），檢討專案時（`e2e:adjustments`）在專案有「Write the summary」時建議一個依賴它的新任務。看板一律預設顯示任務關聯圖：要讀任務那一列（它的動作、等它讀的訊息、分享）的測試先選**列表**（`support/app.ts` 的 `showTaskList()`）。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| [建立跨專案連結、共享帳本、由問首席成員單鍵發起跨專案需求、搜尋／過濾／排序捲動往來紀錄，並於桌機／平板／手機驗證縮放、全覽與全螢幕關聯圖](specs/cross-project.spec.ts) | Claude Code | 建立兩個專案並發布對外共享帳本、於專案看板建立連結與發送通知、於專案看板與全站地圖皆驗證限定高度捲動往來紀錄的搜尋／意圖篩選／排序與重設；於 `ProjectAskPanel` 問首席成員（`e2e:askrelay`）並點擊單鍵按鈕立即送出跨專案需求，確認即使目標專案為 `auto` 自動模式仍會先通知並以待審調整建議出現在目標專案的**待我處理**；另驗證 SVG 關聯連線、放大穩定性、全覽、精簡／詳細密度、桌機全螢幕並排詳情與 Esc 焦點還原、巢狀「開啟專案看板」鍵盤 Enter 導覽，以及 390px／320px 窄手機單欄關聯列與全螢幕互動畫布＋底部抽屜皆零橫向溢位。 |
| [於首次載入首頁即正確套用側邊欄「跨專案關聯地圖」按鈕樣式（桌機中英文、淺深色）](specs/cross-project.spec.ts) | — | 建立專案後直接載入首頁（確認延遲 `crossProject.css` 尚未載入），驗證 `.xp-sidebar-map-btn` 在英文淺色與繁中深色皆具備計算後 `display: flex`、無底線、不換行、精簡字級（≤ 13px）、與 `.sidebar-section-title` 垂直置中（誤差 ≤ 1.5px）且零橫向溢位；點擊進入 `#/projects/map` 後設定 `aria-current="page"` 高亮背景且字級與高度不跳動。 |
| [於繁中觸控手機首次載入首頁即正確套用側邊欄「跨專案關聯地圖」按鈕樣式與 ≥ 44px 觸控高度（390px／320px）](specs/cross-project.spec.ts) | — | 於繁中觸控手機（390×844 與 320×680）直接從首頁開啟側邊欄抽屜（尚未載入延遲 `crossProject.css`），驗證 `.xp-sidebar-map-btn` 立即套用樣式、觸控高度 ≥ 44px、與標題垂直置中（誤差 ≤ 1.5px）、側邊欄與頁面皆零橫向溢位，點按即可開啟 `#/projects/map`。 |
| [太長、送不出去的訊息會在同一則回覆裡再問一次；卡片寫出原因，並把它寫的內容收起來](specs/task-groups.spec.ts) | Claude Code | 在（透過 API 建立的）專案裡，Hooks 給 Compare 寫了一則約 5,600 字的訊息（`e2e:tasklong=Compare`）；看板只知道一則指名傳送的訊息，也就是重送的短訊息。回覆寫出 Harness Relay 已請 @Claude 重寫；它的卡片有兩行：*Not sent to "Compare": 5,6xx characters, over the 4,000 a message holds (a message is never sent cut)*，接著是 *Sent to "Compare"* 和那則短訊息；回覆的文字裡沒有 `<task-message`。它寫的內容收在 *Show what it wrote (5,6xx characters)* 底下：展開後顯示，最高 260、在框內捲動，頁面不會左右捲動。 |
| [將多任務專案分享成單一多檔 secret gist，在檢視器同分頁切換子頁，並於設定頁乾淨移除](specs/project-share.spec.ts) | Claude Code、Codex | 建立包含目標、依賴關聯圖、看板卡片、跨任務訊息與已生效專案工作狀態帳本的多任務專案；開啟**分享這個專案**（`ProjectShareDialog`），驗證複製成 Markdown 與建立多檔 secret gist（`index.html`、`task-1.html`、`task-2.html`，不外洩本機資料夾路徑並帶 `<meta name="share-kind" content="project">`），於真實 `site/share/` 檢視器開啟後驗證靜態 SVG 關聯圖、卡片、訊息與帳本，在同一個分頁內點進 `task-1.html`、前往 `task-2.html` 再返回 `index.html`，最後在**設定 → 已分享的對話**確認顯示**專案**徽章、`2 task chats` 與**開啟專案**，按**移除**即刪除 gist。 |
| [透過側邊欄 ⋯ → 分享專案開啟對話框，且專案頁首於 320px 維持零橫向溢位](specs/project-share.spec.ts) | — | 從側邊欄專案列的 `⋯` 選單點**分享專案**開啟 `ProjectShareDialog` 並取消關閉，並驗證含分享按鈕的專案頁首在 320px 寬度下完全無橫向捲動。 |
| [於繁中觸控手機維持 ≥44×44px 觸控目標，並阻擋惡意 gist 的 SVG xlink:href 與 `<base target="_top">` 繞過](specs/project-share.spec.ts) | — | 於 390×844 繁中觸控裝置驗證 `.task-head-actions .task-share` 達 ≥44×44px、分享圖示置中（誤差 ≤ 1.5px）且零橫向溢位，驗證分享後靜態 SVG 任務依賴地圖中的長中文標題會以「…」截斷、具逐節點 `clip-path` 且絕不超出卡片 `<rect>` 框線，並驗證含 `<base target="_top">` 與 SVG `<a xlink:href="https://evil.example" target="_top">` 的惡意 gist 在檢視器內會移除 `<base>` 並將 SVG 連結改寫為 `target="_blank" rel="noopener noreferrer"`，絕不導走頂層檢視頁。 |
| [檢視與套用專案調整建議](specs/project-adjustments.spec.ts) | — | 在任務區查看每項建議並選擇要採用的變更，涵蓋檢視失敗（重整後保留手動輸入的調整說明以利直接重試）、在空建議或未保留提案上不需先略過即可直接重新請求調整（於 320px／390px／768px／1280px 驗證無橫向捲動）、資料已變動及分頁版本過期時的操作。調整建議也會出現在通知收件匣（琥珀色需要你圓點，點擊會開啟 `#/task/<id>/adjustments` 展開並標為已讀）與 **待我處理**（附 **檢視建議** 按鈕展開並聚焦面板，於 320px 與 1280px 驗證無橫向捲動，略過後即清除）。建議的新任務寫出 *Depends on: Write the summary*，套用後它的那一列也寫出來，伺服器上它依賴那個任務。亦驗證把已有對話、專案資料夾檔案與目標附件的一般群組轉成專案：對話框提醒對話裡的內容可能被其他對話的成員讀到（空群組不提醒），提供先檢視再套用或自行管理（不提供直接開始），確認後打開 `#/task/<id>/adjustments`，首席成員會收到目標、專案資料夾、目標附件與既有對話摘要，並可套用既有任務分工與依賴它的後續新任務；亦驗證空群組與非空群組選擇自行管理時不會觸發規劃／檢視，且初始檢視失敗後按重試會保留 `initial: true`。另驗證套用前原地手動編輯 `add`（標題、重複標題檢查、建議分工、第一則訊息、依賴選擇器與改名同步提及）、`purpose` 與 `message` 建議（`reopen` 不顯示鉛筆、Esc 取消並還原焦點、編輯中停用套用、已勾選狀態在編輯與重整後維持保留、320px／390px／768px／1280px 無橫向捲動且窄螢幕觸控目標 ≥ 44px，套用後確實寫入修改後的內容）。亦驗證在調整任務時一併提出 `goal` 與 `brief` 建議（`e2e:adjustments=scope`）、以排版預覽呈現需求規格（不露出原始 Markdown 語法）、原地編輯目標與規格（含預覽／編輯切換）、一鍵「全選／取消全選」（重整保留勾選狀態、320px／390px／768px／1280px 無橫向捲動且窄螢幕觸控目標 ≥ 44px），以及全部套用後同步更新專案目標、`project-brief.md` 與任務且不重複觸發自動檢視。另驗證含長專案名稱、無空白路徑、網址、寬 Markdown 表格與長程式碼區塊的「目前／建議需求規格」、編輯器預覽與「需求規格」閱讀視窗在 320px、390px、768px、1024px 與 1280px 皆嚴格維持在視窗寬度內，絕不撐寬面板、推擠鉛筆按鈕或造成專案頁橫向捲動。 另驗證在預設的 `auto` 自動往下進行模式下，由活動觸發的自動調整檢視（`e2e:adjustments=scope`）會自動套用可自動執行的任務調整（`add`、`purpose`、`reopen` 與標記為**首席成員**的 `message`），同時保留 `goal` 與 `brief` 待使用者明確確認（於 320px 與 1280px 驗證無橫向捲動）。 |
| [新專案和新對話一樣是一頁，並問任務完成後怎麼往下進行，預設自動往下進行](specs/task-review.spec.ts) | — | **新專案** 打開 `#/new-project`，標題 **新專案**，沒有對話框，也不列群組對話會有什麼改變；**更換首席成員 →** 打開設定的首席成員，設定頁的 **返回新專案草稿** 回到原頁，打過的名稱還在。**檔案權限**、**團隊回答後，請首席成員審閱回覆**（預設不勾選）、**軟預算上限**、**怎麼開始**與**任務人工審核**依序收在預設收合的**更多設定**裡，摘要行顯示權限、首席成員審閱設定、已設的軟預算上限、開始方式與審核選項；「每個任務完成就自動往下進行」排在「每個任務完成先通知我審核」上方且預設勾選並顯示說明（於新專案、轉成專案與專案設定皆驗證順序）；在 390×700 時，按鈕列左端的圓形 ↓ 往下捲動欄位，直到最後一欄露出後消失；「成員可能把自己對話裡的內容寫進專案」的提醒已拿掉；專案以 `leadReview: true`、`review: auto`（`group.task` 省略 `review`）、`start: manual` 與 `budget: { maxCostUsd: 12 }` 建立。 |
| [任務完成後等我審核，訊息先保留，確認後才往下進行](specs/task-review.spec.ts) | Claude Code | 在使用者審核的專案（經 API 建立）裡，Schema 指名傳訊息給 API（`e2e:taskmsg=API`）：回覆的卡片寫 *等你審核後送出*，Relay 的說明寫任務在等審核，旁邊有 **確認，往下進行**；看板的 **待我處理** 列出它（*前往審核*），任務列狀態是 *等你審核*，訊息標示保留，API 沒有待讀訊息。從待我處理確認後清單清空，API 開始一回合（*Relay, for project messages 1/3*）；API 自己完成後也等審核，從它的說明確認，說明改寫成已確認。 |
| [任務的回覆有內容沒傳出去時，在每個能確認的地方，「確認，往下進行」旁邊都會說](specs/task-review.spec.ts) | Claude Code | 在使用者審核的專案裡，Schema 傳訊息給專案沒有的任務（`e2e:taskmsg=Nobody`）：被拒絕，再請它寫一次時假 CLI 回 `[PASS]`。Relay 的說明寫有一項它寫的內容沒有送出或套用、確認後會在沒有它的情況下往下進行；**待我處理**和任務列都在自己的一行說明這件事，也是它們 **確認，往下進行** 的說明，在按鈕上方，320px 也完整顯示。確認後兩處的這行都消失。 |
| [等待其他任務的規劃任務在關聯圖與列表上都說明，按現在開始就立刻開始](specs/task-review.spec.ts) | Claude Code | 新專案，首席成員的規劃直接開始（`Write the rules`，以及依賴它的 `Build the page`）：規則完成、等使用者審核時，關聯圖上 Build the page 顯示 *等待開始*，它那一列寫 *等你審核「Write the rules」後開始*，對話裡還沒有訊息。按 **現在開始** 會在審核前送出規劃的第一則訊息：那一列與關聯圖不再說它在等，團隊回覆，規則仍在等審核。 |
| [專案設定和對話的團隊設定一樣是抽屜，一起修改名稱、目標、權限、開始方式與審核](specs/task-review.spec.ts) | — | 頁首在日期旁顯示檔案權限、首席成員審閱與任務審核；**專案設定** 從側邊打開抽屜（不是置中的對話框），有一句說明，焦點在名稱，每一欄都以修改的影響作為說明（包含位於檔案權限下方的**團隊回答後，請首席成員審閱回覆**，以及一直都在的審核那一行）；打了名稱後按 Esc 會先問，按 **繼續編輯** 留著；沒有修改時「儲存」停用；審核改成自動往下進行時說明切換的後果（role=status）；儲存後頁首顯示新名稱、目標、權限、首席成員審閱與審核，焦點回到按鈕，專案有新的目標、權限、首席成員審閱，不再審核。 |
| [啟用首席成員審閱的專案會審閱規劃出的任務並預勾新任務，關閉時不影響既有任務](specs/task-review.spec.ts) | Claude Code | 建立新專案時勾選**團隊回答後，請首席成員審閱回覆**並選擇規劃後直接開始，規劃出的任務會帶 `settings.leadReview: true` 並在團隊回覆後產生首席審閱卡片；點選**新任務**會在更多設定中預先勾選首席成員審閱；在**專案設定**取消勾選並儲存後，已開始的任務維持原審閱設定，之後的新任務則回到預設不勾選。同時驗證**轉成專案**對話框將該選項置於**檔案權限**下方、勾選後按 Esc 會詢問放棄、儲存 `leadReview: true`、改回一般群組再開啟時自動帶入 `keptLeadReview`，以及取消勾選後清除。 |
| [展開過長的預定第一則訊息於左側內捲動且不擠壓頂端標題列，頂端返回連結可直回專案首頁](specs/task-review.spec.ts) | — | 開啟帶有 40 行預定第一則訊息的等待中專案任務，展開 `.held-opening-preview`，驗證 `.held-opening-preview p` 於區域內上下捲動（`scrollHeight > clientHeight`、`scrollTop > 0`），頂端 `.chat-head` 高度與位置絲毫不受擠壓且 1280px 與 390px 皆無橫向溢位，並驗證點擊 `.chat-project-back` 可直接回到 `#/task/<id>`。 |
| [自動往下進行模式立即啟用成員寫入的專案工作狀態帳本，且從手動審核切回自動時一併啟用待確認條目](specs/task-review.spec.ts) | Claude Code | 在 `auto` 自動往下進行專案中，成員透過 `<ledger category="constraint">`（`e2e:ledger=constraint`）寫入的條目會立即轉為 `active`、不帶待確認標籤也不進入**待我處理**；在 `manual` 手動審核專案中，`<ledger category="decision">` 先進入 `pending` 並顯示於**待我處理**，於**專案設定**切回自動往下進行並儲存後立即生效並清空**待我處理**。 |
| [專案工作狀態帳本支援搜尋、類型篩選、獨立新增草稿、固定高度捲動與多尺寸響應式排版](specs/task-review.spec.ts) | — | 建立涵蓋 4 種類型的 10 筆帳本條目，驗證 `.project-ledger-scroll` 在桌機固定上限 280px（手機 ≤ 240px）並可正常垂直捲動、桌機新增列垂直置中誤差 ≤ 1px、新增草稿與搜尋篩選彼此隔離，測試帶筆數的類型篩選膠囊、複合關鍵字與雙語中繼詞搜尋、Esc 清除、清除鍵還原焦點、無符合結果＋重設篩選，以及 1280px、768px、390px、320px 零橫向溢位。 |
| [新專案選「先與首席成員對話釐清需求」會開啟預設「替我核准」釐清對話、整理無損規格並規劃任務](specs/project-discovery.spec.ts) | Claude Code | 建立新專案選**先與首席成員對話釐清需求，再規劃任務**（Clarify requirements with the lead member first）會直接開啟預設「替我核准」（`.chat-head .badge`）的一對一需求釐清對話，不觸發 `task-review` 人工審核交還，省略單一首席成員多餘的追問切換列（`.follow-up-route`），在使用者尚未回答首席成員問題前維持停用**整理目標並規劃任務**（顯示先作答提示、`#/c/<id>/brief` 直達僅顯示先作答視窗、專案頁顯示導回作答的需求釐清橫幅，且專案設定鎖定直接規劃選項），於使用者回答後才開放，在 320px、390px 與 1280px 下需求釐清列與整理規格對話框皆無橫向捲動且窄螢幕按鈕高度 ≥ 44px；點**整理目標並規劃任務**（Finalize goal & plan tasks）預設以排版好的**預覽**方式呈現完整需求規格（支援一鍵**移除規格／復原**，以及附友善排版工具列的**編輯**模式），使用者確認儲存後回到專案頁顯示更新目標、點開即排版閱讀的**需求規格**膠囊（附**下載檔案**）、需求釐清標籤與首席成員規劃卡。 |
| [首席成員於自動組隊中提出釐清問題、進入需要你處理與通知、支援跳過直接組隊與多尺寸響應式排版](specs/chat-clarify.spec.ts) | Claude Code | 提問帶 `e2e:clarifydesign` 時，首席成員在自動組隊設計階段直接提出釐清問題並暫停（不前置繁重的新對話精靈），顯示 `❓` 提示列與**跳過，直接組隊**按鈕（於 320px、390px、768px 與 1280px 驗證零橫向溢位與按鈕邊界），同步出現在收件匣**需要你處理**與通知，回覆或點**跳過，直接組隊**（含繁體中文）後立即完成組隊與回覆；並驗證對話中成員 `[ASK_USER]` 同樣列入**需要你處理**。 |
| [規劃卡顯示關鍵假設與待釐清問題，並可一鍵轉進帶入上下文的釐清對話](specs/project-discovery.spec.ts) | Claude Code | 專案目標帶 `e2e:planquestions` 規劃後，規劃卡呈現**這次規劃的假設**（Key assumptions）、**建議先釐清的問題**（Worth clarifying first）與**改與首席成員對話釐清**（Clarify with the lead member）；點選後開啟需求釐清對話並自動帶入假設與待釐清問題。 |
| [規格整理失敗時提供重新整理與改由自己填寫的降級流程](specs/project-discovery.spec.ts) | Claude Code | 整理規格失敗時（`e2e:brieffail`），對話框顯示錯誤與**重新整理**、**改由我自己填寫**按鈕；點選**改由我自己填寫**後可自行編輯並儲存專案目標與 `project-brief.md`。 |
| [整理後需求釐清列切換為等待確認規劃，專案已有執行任務後改為已完成並導向專案調整任務](specs/project-discovery.spec.ts) | Claude Code | 驗證整理儲存後需求釐清列不再維持原本的「整理目標並規劃任務」主按鈕，而是切換為「已完成整理，任務規劃等待確認」（主要連結**前往確認規劃**＋次要鈕**重新整理目標**）；驗證專案頁 `.project-progress-head.is-phase` 將「等待確認規劃」靠左緊接在「專案進度」旁；驗證任務頁頂端 `.chat-project-back` 返回連結可一鍵回到 `#/task/<id>`；並驗證專案已有執行任務後，需求釐清列切換為**需求釐清已完成**並提供主要按鈕**前往調整任務**（`#/task/<id>/adjustments`），不再重複顯示更新目標按鈕，且閒置時隱藏下方輸入框與訊息重試／編輯重送按鈕（保留分支等唯讀與延伸操作），點擊後在 1280×800、1024×768、768×1024、390×844 與 320×740 各種尺寸裝置皆將展開的調整任務面板置中呈現於螢幕中央、零橫向溢位。 |
| [背景規格整理直接於背景執行不彈窗，離開畫面後透過頂端橫幅與收件匣通知，點擊直接跳回整理視窗](specs/project-discovery.spec.ts) | Claude Code | 按**整理目標並規劃任務**（`e2e:slowbrief=2`）直接於背景啟動規格整理、不彈出等待視窗（對話底部需求釐清列顯示整理中進度與**停止整理**）。前往首頁時頂端 `GlobalBriefStrip` 即時追蹤（點**檢視**跳回 `#/c/<id>` 不彈窗）並於完成後翻轉為**檢視並儲存**（於 320px、390px、768px、1280px 驗證無橫向捲動且窄螢幕按鈕 ≥ 44px）。通知收件匣亦列出以專案名稱為標題並連向 `#/c/<id>/brief` 的未讀通知；點擊直接跳回已開啟且載入完成草稿的 `ProjectBriefDialog`（不重複整理），關閉後清乾淨網址並於重新載入後保留草稿，確認儲存後清除伺服器暫存，從 `noDraftNotice` 點**重新整理**會關閉視窗於背景重跑並支援**捨棄草稿**。 |
| [背景規格整理支援從需求釐清列直接停止取消，且背景失敗時發送通知並可直達錯誤恢復畫面](specs/project-discovery.spec.ts) | Claude Code | 以 `e2e:slowbrief=15` 執行時不彈窗，直接在需求釐清列按**停止整理**即中止執行並清空伺服器狀態；以 `e2e:brieffail e2e:slowbrief=2` 背景執行並離開到專案看板後，頂端 `GlobalBriefStrip` 顯示失敗提示，點**檢視**直接跳轉 `#/c/<id>/brief` 呈現錯誤訊息、**重新整理**與**改由我自己填寫**。 |
| [重新編輯問題並重送會自動清除失敗、完成與進行中的規格整理並關閉已開啟的整理視窗](specs/project-discovery.spec.ts) | Claude Code | 編輯使用者問題並重新傳送後，立即清除失敗的規格整理列（需求釐清列回到中性狀態，於 320px、390px、768px、1280px 驗證零橫向溢位並清空伺服器暫存）、自動關閉另一個分頁於 `#/c/<id>/brief` 開啟的 `ProjectBriefDialog` 並清理網址，且立即中止並清除進行中的 `e2e:slowbrief=15` 背景整理。 |
| [新專案目標的輸入工具](specs/project-goal.spec.ts) | — | 用模擬麥克風輸入目標，加入檔案、資料夾與已連線的 App，確認目標長度、新專案與專案設定頁的**查看目標寫法範例**外部連結皆附底線與右側外連圖示、離開頁面再回來時表單內容還在、重試及儲存結果。 |
| [專案首頁長目標超過 5 行自動收合並可點擊展開（多尺寸與雙語）](specs/project-goal.spec.ts) | — | 短目標（≤ 5 行）不收合、不顯示按鈕；長目標（> 5 行）預設收合為約 5 行並顯示 **Show full goal**／**顯示完整目標**，點擊後展開完整內容並切換為 **Show less**／**收合目標**，再點一次收合；於英文與繁體中文的 1280px、768px、390px、320px 皆零橫向溢位。 |
| [觸控螢幕上的專案首頁長目標展開／收合](specs/project-goal.spec.ts) | — | 在 Pixel 7 繁體中文觸控模式下，**顯示完整目標** 與 **收合目標** 皆達 ≥ 44px 觸控高度，輕觸即可順暢展開與收合且零橫向溢位。 |
| [專案頁預設「詢問整個專案」、送出即展開回答面板、記錄至專案訊息與寄／收件篩選與單鍵轉交任務](specs/project-ask.spec.ts) | Claude Code | 預設選取**詢問整個專案（首席成員）**；切到**全部任務**時就地顯示閒置提醒；送出後立刻自動開啟沿用 `.side-follow-up-panel` 的右側回答面板顯示回答進度，同時在專案訊息記錄「你 → 首席成員」（可依寄件者「你」／收件者「首席成員」篩選、不進入任務待讀也不喚醒任何任務，關閉後可從訊息連結重新開啟）；驗證過濾無效與需求釐清推薦、面板內追問與「在專案訊息中顯示」跳轉，並唯有明確點擊**傳給「…」**才送出指名訊息並喚醒目標任務（同時驗證較新的指名訊息排在專案訊息最上方）。 |
| [詢問整個專案於背景持續回答：離開畫面再返回仍保留完整結果](specs/project-ask.spec.ts) | Claude Code | 送出 `e2e:slowask=2` 後立刻顯示右側回答進度面板，於回答中直接離開專案頁，待背景完成再返回專案頁，點擊專案訊息連結即可於右側面板重新閱讀完整已保存回答。 |
| [從詢問整個專案單鍵啟動「專案調整建議」檢視](specs/project-ask.spec.ts) | Claude Code | 提問涉及新增或調整任務（`e2e:askadjust`）時，送出即自動開啟右側回答面板並維持嚴格唯讀不自動改動專案，唯有使用者明確點擊右側面板的**請首席成員提出調整建議**才啟動既有專案調整檢視並產生提案供勾選套用。 |
| [右側面板內的即時 SSE 串流回覆、停止取消、新問答切換與錯誤復原](specs/project-ask.spec.ts) | Claude Code | 送出 `e2e:slowask` 後自動展開右側面板，驗證回答未結束前即可在**停止**按鈕與串流轉圈顯示時即時看到已串流的 Markdown 文字，按**停止**後面板保留已串流文字並與專案訊息列同步標示**已停止**；面板已開時再送出 `e2e:askfail` 會直接切換至新問答、標示**未完成**並顯示錯誤，可直接追問復原；傳送給**全部任務**則不會自動開啟面板。 |
| [任務進行中亦預設「詢問整個專案」、切換專案關閉面板並防範失敗與跨專案逾期回應](specs/project-ask.spec.ts) | Claude Code | 即使專案內有任務正在執行，發訊框依然預設**詢問整個專案（首席成員）**；送出後自動展開右側回答面板、切換到其他專案時自動關閉；送出失敗或已切換專案才抵達的逾期回應皆不會自動開啟回答面板。 |
| [詢問整個專案的多尺寸響應式排版（320px–1280px）](specs/project-ask.spec.ts) | Claude Code | 驗證英文與繁體中文在長任務標題轉交按鈕與調整建議卡情境下，送出詢問自動展開面板與關閉面板兩種狀態於 1280px、768px、390px、320px 皆零整頁與 `.side-follow-up-messages` 內部橫向捲動（`overflow-x: hidden`）、轉交按鈕不超出面板、標題列中繼資訊全寬與頂端按鈕等高對齊。 |
| [詢問整個專案在專案訊息與右側面板支援隔離檔案、資料夾、剪貼簿貼上上傳，以及原地編輯重問](specs/project-ask.spec.ts) | Claude Code | 驗證附件按鈕僅在收件對象為**詢問整個專案（首席成員）**時顯示，切換為任務時立即隱藏並清空暫存附件；從專案訊息上傳文字檔、PNG 圖片與資料夾，確認送出即展開右側面板並於專案訊息列與右側面板使用者泡泡內（靠右對齊）皆正確呈現圖片／檔案／ZIP 標籤且不喚醒任何任務、本專案下載回 200 且跨專案 URL 回 404、右側面板剪貼簿貼上純附件追問、重整保留，以及原地編輯第 1 題保留附件並刪除第 2 題磁碟檔案（404）同時同步更新專案訊息文字。 |
| [專案頁首「問首席成員」空白提問、面板內情境範例、新問題、歷史切換與刪除問答串](specs/project-ask.spec.ts) | Claude Code | 從頁首**問首席成員**按鈕開啟空白新問題模式（並確認已移除進度下方快速提問列），點擊面板內情境範例開始唯讀問答，透過面板內**新問題**建立第二筆問答、使用面板頂端歷史膠囊切換、按垃圾桶刪除問答串（確認自歷史、專案訊息與伺服器持久化刪除並自動切回剩餘問答或空白歡迎模式），全程不喚醒任何任務。 |
| [情境捷徑「請首席成員診斷卡關」與「請首席成員整理優先順序」](specs/project-ask.spec.ts) | Claude Code | 驗證無卡關的 100% 專案不顯示兩處捷徑；新增卡住卡片或待確認專案調整建議後顯示對應捷徑並將空白面板情境範例切換為卡關情境，點擊後帶入脈絡自動展開右側面板且不喚醒任務。 |
| [頁首「問首席成員」按鈕的跨重整未讀與失敗狀態持久化](specs/project-ask.spec.ts) | Claude Code | 送出慢速問答並於串流中先關閉面板，待背景完成後驗證頁首**問首席成員**按鈕顯示未讀綠點且於整頁重新整理後仍保留，點擊開啟回答後永久清除；並驗證手動停止（aborted）不顯示未讀點，背景失敗（error）跨重整保留紅點。 |
| [置頂工具列專案圖示與單列「問首席成員」、「檔案」、「專案設定」（桌面至手機）](specs/project-ask.spec.ts) | Claude Code | 驗證於 1280px、768px、390px、320px 在頁首與往下捲動後的頂端 `.task-band.named` 工具列中，**問首席成員**、**檔案**與**專案設定**始終排在同一列且可直接點擊，專案圖示顯示於專案名稱前方，零橫向溢位。 |
| [詢問整個專案於暫時性連線失敗自動重試顯示恢復提示，並於失敗後提供單鍵重試且不喚醒任務](specs/project-ask.spec.ts) | Claude Code | 驗證 `e2e:askconn=once` 發生連線中斷時自動重試並顯示 `.msg-notice` 恢復提示後順利完成，且 `e2e:askfail=once` 失敗時顯示錯誤訊息與**重試**按鈕，點擊後原題重新回答成功並在 320px 維持零橫向溢位，全程絕不喚醒任何執行任務。 |
| [詢問整個專案在手機與平板上的觸控目標與一致脈絡間距](specs/project-ask.spec.ts) | Claude Code | 在 Pixel 7 觸控裝置（412px 手機與 768×1024 平板）確認送出詢問立即開啟全螢幕回答視窗，驗證頁首**問首席成員**按鈕、**請首席成員診斷卡關**、**請首席成員整理優先順序**、收件人選單、附件按鈕、詢問送出按鈕、關閉後的專案訊息查看回答連結（含再次點擊重新開啟）、歷史問答切換膠囊、「在專案訊息中顯示」按鈕、建議任務／調整按鈕與**重試**按鈕皆達 ≥ 44px 觸控高度，右側面板標題列按鈕（**刪除**、**新問題**、**關閉**）維持等高 ≤ 30px 視覺尺寸並透過互不重疊的 `::after` 達 ≥ 44×44px 觸控範圍，同時 `.side-follow-up-context` 垂直間距與桌面版保持一致且整頁與 `.side-follow-up-messages` 內部皆零橫向溢位。 |
| 搜尋較早的專案訊息並查看前後文 | — | 驗證最新 100 則專案訊息預設為**最新優先**（`Follow-up 99` 在最上方、`Follow-up 0` 在最下方）且可透過**排序**選單切換為**最舊優先**與切回，在 100 則預覽之外仍能以中文字串或不分大小寫的英文搜尋，依傳送者與收件任務篩選，點選命中項目可查看相鄰訊息，返回後保留查詢。 |
| 任務等使用者允許指令時列在待我處理，直到做出決定 | Claude Code | 專案任務的成員要求執行指令時，任務顯示 **需要你決定**，**待我處理** 數量為 1 並以任務名稱列出它；它的 **前往決定**（Review decision）連結打開對話，在那裡按 **允許** 後回到看板（不重新載入）就顯示「目前沒有待處理事項」（Nothing to handle）。 |
| Relay 在接力上限停下的任務列在待我處理，直到使用者讓團隊繼續 | Claude Code | 專案裡一個接力模式、兩位成員、只能交棒一次的任務（`e2e:handoff=Bob`），以 Relay 的說明 *Reached the relay limit (1 hand-offs)* 結束。看板上它那一列顯示 **交還給你**（Back to you），**待我處理** 數量為 1，以任務名稱與交還原因（*Back to you: relay reached its hand-off limit; paused for you to check in.*）列出它；它的 **前往接手**（Pick it up）連結（*Pick it up: Release notes*）打開對話。在那裡按 **讓團隊繼續**（Let the team continue）、隊長再回答一次後，回到看板（不重新載入）就顯示「目前沒有待處理事項」（Nothing to handle），那一列也不再顯示 **交還給你**。 |
| 達專案自動觸發上限而交還的任務會說明原因，並可在待我處理或對話中直接處理待讀訊息 | Claude Code | Schema 連續四次指名傳訊息給 API（`e2e:taskmsg=API`），觸及連續自動觸發 3 次的上限，Relay 把 API 交還給使用者並保留 1 則待讀訊息。看板的 **待我處理** 列出 API、*1 message waits for it*、防無限循環的暫停原因（*Back to you: other tasks triggered this task several times in a row; paused to avoid a loop.*）、**立即處理待讀訊息**（Process pending messages now）與 **前往接手**（Pick it up）。點 **前往接手** 進到 API 對話後，置中說明寫出新文案並在下方直接附帶 **立即處理待讀訊息** 按鈕；按後會處理待讀訊息、按鈕消失並重設連續次數。再次觸及上限時，直接在看板 **待我處理** 按 **立即處理待讀訊息**，不離開看板就能清空項目並處理待讀訊息。 |
| 成員指名傳給我 | Claude Code | 回覆中帶底線與右側斜箭頭的**看板**（Board）連結打開專案頁並直接到「看板」區段（`#/task/<id>/board`），焦點在它的標題，標題在畫面上，重新載入後也一樣；接著按側邊欄的專案連結（*Open the project "My actions"*）打開專案頁頂端。檢查時間、尚無卡片的進度及帶底線與右側斜箭頭的來源任務連結。標記已處理後，搜尋仍可找到，重新載入後可由專案訊息傳給全部任務。 |
| 連到專案「看板」的連結打開專案頁並停在看板，在 ☰ 的帶子下方，任務晚一點列出來也停在那裡，直到使用者自己捲動 | — | 寬 768（☰ 浮在頁面上，頂端有帶子），有六則專案訊息，關掉瀏覽器自己的捲動錨定，對話清單晚一點才給：`#/task/<id>/board` 打開時焦點在**看板**（Board），標題在頁面頂端下方 64（帶子下方 8，誤差 1.5 內：WebKit 以整數像素捲動），不在 ☰ 底下，下面還有內容。五個任務在它上方出現後（在頁面預設顯示的關聯圖上），標題仍在原處、仍有焦點。再打開一次，任務列出來之前先用滑鼠滾輪往上捲，頁面就停在使用者捲到的地方：任務把標題往下推。寬 1280 時標題同樣停在 56px 置頂工具列下方（頁面頂端下方 64）。 |
| 搜尋與排序看板卡片 | — | 搜尋說明、切換排序，並確認跨欄的專案進度正確，重新整理看板資料時保留搜尋。成員移動及改名後，即使卡片不再符合條件，編輯中的草稿仍保留，儲存只送出改動的欄位。 |
| 處理待讀訊息或回答任務提問 | Claude Code | 閒置任務有待讀的廣播時，可用鍵盤開啟 ⋯ 選 **立即處理待讀訊息**。處理後數量清空，重送同一請求只開始一回合。有提問時，任務列與 **待我處理**（連結帶任務名稱）都顯示附底線與右側斜箭頭圖示的 **前往回答**，過時的手動請求收到 409。在對話裡回答後，成員會讀到待處理的廣播，**待我處理**也清空。 |
| 群組轉成專案：對話只有在確認提醒後才移進去，成員互傳訊息（指名傳給一個對話的會讓它開始），看板顯示這一切 | Claude Code | 群組的 ⋯ → **轉成專案**（Make it a project）打開對話框，說明會改變什麼並一定要填目標（焦點在目標欄，沒填時 **轉成專案** 停用）；群組接著移到**專案**（Projects）下，有看板標記，名稱就是連到看板的連結。用對話的 ⋯ → **移到…** 把它移進去會先出現提醒（它的成員會看到、分享什麼），焦點在 **取消**，按下後對話留在**對話**區；沒有確認提醒的移動伺服器也拒絕（409）。確認後、以及第二個對話用拖曳移進去後，兩個都在專案裡。帶區塊的回覆不留下區塊文字，並顯示卡片（**Project "Launch"**、**傳給全部任務**、新增到進行中的卡片），對話標題列顯示專案。看板上有目標、兩個對話、另一個的「1 則訊息等它讀」（傳給全部任務的訊息不會讓任何對話開始）、在欄裡的卡片與第一個對話傳的訊息；對話負責什麼與使用者新增的卡片（編輯時一起改為完成並指派給 API，儲存後生效）都顯示在上面。新增的卡片會顯示建立與更新時間，編輯後仍顯示原來的建立時間，更新時間則與伺服器儲存的紀錄一致。收件的對話下一回合被告知專案與那則訊息，之後就沒有訊息等它。接著第一個對話指名傳訊息給它（**傳給「API」**），它就自己開始一回合：它的對話裡有 Relay 送出的訊息，標籤是 **Relay, for project messages 1/3**，之後沒有訊息等它。用它的 ⋯ 移出到**對話**區時，提醒寫出會留下什麼，看板只剩一個對話；用專案的 ⋯ **改回一般群組**（看板上沒有這個按鈕；確認句寫出卡片和訊息會刪除、無法復原）後沒有看板（開著的看板寫出它已不在），也沒有看板標記，群組回到**群組**下。 |
| 新專案可從首頁或側邊欄的 ▾ 建立，名稱與目標都要填，建立後打開它的看板；側邊欄顯示看板的進度，它的 ⋯ 能改回一般群組 | — | 首頁的 ▾ → **新專案**（New project）：打開一頁（`#/new-project`），焦點在**專案名稱**（Project name），名稱與**專案目標**（Goal of the project）都填了之前**建立專案**（Create project）停用；建立後伺服器上是帶著目標的專案，並打開它的看板（`#/task/<id>`），顯示目標。在**專案**下，它的名稱連到看板，寫著「還沒有對話」；透過 API 移進一個對話、加兩張卡片（一張完成）後重新載入，側邊欄依執行任務完成數顯示 **0/1**。看板上有四張卡片的欄露出兩張半，到第三張的中間為止，其餘在欄裡捲動到最後一張；卡片較高的「待辦」（三張）也捲動，底部和它切齊（所有欄同一個限高，取各欄裡最矮的）；只有一張卡片的欄整張顯示。它的 ⋯ 列出**新任務**、**重新命名專案**、**改回一般群組**與**刪除專案**；**改回一般群組**經過和看板一樣的確認（無法復原）後，它帶著對話移到**群組**下，**專案**區說還沒有專案，伺服器上的群組也不再有任務。從它的 ⋯ 刪除時，對話框（焦點在取消）提供不勾選的**一併刪除裡面的 1 個對話**（Also delete the 1 chat in it），寫出對話會移回「對話」；按**刪除群組**（Delete group）後群組刪除，對話在**對話**區。側邊欄的 ▾ → **新專案** 打開同一頁（`#/new-project`），焦點在名稱，內容又是空的。 |
| 看板的「新任務」在專案裡開一個對話：任務頁的標題寫出專案，對話的第一回合就知道專案 | Claude Code | 空專案的看板依序是**專案進度**、**待我處理**、**任務**、**看板**、**專案訊息**（任務在看板之前），說可以按**新任務**開始，而且沒有**改回一般群組**；它的**新任務**打開 `#/new/<id>`，標題是「New task in “Launch”」，沒有範例問題。送出後，對話的第一則回覆說它被告知了專案，伺服器上它在專案裡，側邊欄也把它列在專案下。 |
| 新專案可以請首席成員規劃任務：先給你看、自己修改，或直接開始；規劃失敗時寫出原因；連同對話刪除專案 | Claude Code | 選「首席成員規劃任務，我先看過」（The lead member plans the tasks; I look first）建立**新專案**：專案頁上的規劃（在**待我處理**與**任務**之間）寫出首席的方向和兩個對話，第一則訊息可以展開，第二個寫著 *Depends on: Write the rules*。它的鉛筆（28，和勾選框一樣與標題第一行垂直置中、不增加列高，圖示對齊框的邊）在框裡打開那個對話，焦點在標題，**依賴的任務**勾著 *Write the rules*；**開始 2 個任務**先停用並說明原因；和規劃裡另一個任務同名的標題在框裡就被拒絕、**儲存**停用；存下新標題和第一則訊息後焦點回到鉛筆。把 *Write the rules* 改名時勾著「其他 1 個任務的內容提到…一併改成新標題」：存下後另一個的依賴那一行和第一則訊息都換成新標題；Esc 不改任何東西，重新整理後規劃仍是改過的。取消勾選第一個後第二個的依賴那一行就不寫，按**開始 1 個任務**（Start 1 task）以新標題開始另一個，看板與伺服器都把它列在專案裡、帶著它負責什麼，規劃隨即消失。選「…直接開始」（並加上 `e2e:plan3`）時，三個對話自己開始，它們的列寫著 *Depends on: Write the rules* 與 *Depends on: Build the page*，下次的新專案又預設先看過。加上 `e2e:planfail` 時，規劃寫出沒能規劃，提供**重新規劃**（Plan again），按**不用了**（Not now）就放下。從 ⋯ 刪除有三個對話的專案：對話框寫出看板和專案訊息會刪除，勾選**一併刪除裡面的 3 個對話**（Also delete the 3 chats in it）後寫出工作資料夾裡的檔案不會刪除，按**刪除專案和 3 個對話**（Delete project and 3 chats）後專案和它的對話都刪除。 |
| 規劃裡開著的任務編輯器會併入期間的變化、保留使用者改的、說出儲存被拒的原因，規劃被換掉而關閉時也會說 | Claude Code | 透過 API 做出專案的規劃。打開 **Build the page**、改了負責什麼時，另一個頁面改了它的第一則訊息：看板下一次讀取時把它帶進沒動過的欄位，保留使用者改的，並寫出 *This task changed while you were editing it*。在第二個編輯器把 **Write the rules** 改名為 *Rules*，會帶進開著的那個的訊息和依賴的名稱；存下後伺服器兩者都有。頁面的讀取被擋住時（`page.route`），規劃已因另一個任務而變的儲存被拒、併入，並寫出 *Save again*，再按一次就存下。伺服器拒絕時（以 `page.route` 代替）原因寫在編輯器裡，編輯器保持開著、保留輸入的內容。別處重新規劃時編輯器關閉，看板說沒儲存的修改沒有留下來；在這頁開著編輯器按**重新規劃**則什麼都不說。 |
| 首席成員規劃任務時的等待狀態在各尺寸裝置與捲動時皆置頂於專案頁最上方 | Claude Code | 長目標搭配 `e2e:slowplan=30` 時，首席成員規劃中的等待橫幅（`.task-plan-sticky .task-plan.working`）顯示於專案頁首上方，捲動時持續黏在視窗頂端（1280px 貼頂；768px、390px、320px 緊貼 56px 頂端帶子下方），無橫向捲動且窄螢幕「停止」按鈕 ≥ 44px；點擊 **停止**（Stop）後乾淨消失。同時驗證觸發專案調整檢視（`e2e:slowadjust=30`）時，調整規劃中的狀態橫幅在 390px 捲動時一樣緊貼 56px 帶子下方並可按 **停止** 取消。 |
| 階層式專案進度以執行任務為主，不會因其他任務尚未建卡或待審核而誤顯示 100% | Claude Code | 在人工審核專案中建立三個執行任務（Backend、Frontend，以及依賴 Frontend 的 QA）：Backend 完成一回合並有一張完成卡片、正等待審核時，**專案進度** 顯示 **0 of 3 tasks done**（絕不顯示 100%）、**Needs attention 1**、**Waiting to start 2**、*2 unfinished tasks have no cards yet* 與 **Board cards**（*Done 1*），側邊欄顯示 **0/3**；核准 Backend 後推進至 **1 of 3 tasks done · 33%**（側邊欄 **1/3**）；Frontend 完成一回合並有一張完成卡片等待審核時顯示 **1 of 3 tasks done · 50%** 與分段進度條（完成／待處理／等待開始）。同時驗證 1280px、1024px、768px、390px、320px 在中英文介面皆零橫向溢位。 |
| 多資料夾專案：建立時設定額外資料夾、於檔案面板切換瀏覽、在專案設定增刪額外資料夾，並在各尺寸維持版面整潔 | Claude Code | 於 **新專案** 建立含主資料夾與額外資料夾（`mf-primary`、`mf-extra-a`）的專案；確認專案頁目標下方同時顯示兩者、**檔案**面板可切換 `cwd` 與 `cwd:1` 讀取兩資料夾檔案、由 **新任務** 建立的對話自動繼承兩資料夾並於 **團隊設定** 以唯讀鎖定膠囊列出，以及 **專案設定** 鎖定主資料夾膠囊並可新增 `mf-extra-b`、移除 `mf-extra-a`（儲存後立即同步看板與既有任務的 `extraCwds`）。同時驗證 1280px、768px、390px、320px 在中英文介面皆零橫向溢位。 |
| 專案資料夾：新專案會建議一個，看板顯示它和它的「檔案」，在專案裡開始的對話以「替我核准」在那裡工作，團隊在自己的 worktree 裡，檔案面板列出它，並從回覆或修改卡把成果分享到專案 | Claude Code | 為「Minesweeper」建立**新專案**時，**專案資料夾**（Project folder）裡是伺服器的建議（名為 `Minesweeper` 的資料夾），建立專案時一起建立（選「我自己建立任務」）；看板在目標下方顯示伺服器上的資料夾，它的**檔案**（*Files of “Minesweeper”*）在專案資料夾打開面板。從看板的**新對話**開始的對話，工作目錄是專案資料夾，用「替我核准」（`edit` 加上 `approvals: auto`），裡面沒有建立 `chats/`；它的 **⋯ → 檔案** 在 *Minesweeper* 打開，資料夾選單裡有 *This chat's worktree*。它的**團隊設定**寫出它在專案資料夾裡工作，**Approve for me** 是選取的，選**完全存取**前會先問（*Full access has no sandbox*）：拒絕後維持不選。帶 `e2e:write=rules.md e2e:share` 的回覆在專案卡片上寫出 *Shared with the project’s folder* 與 `rules.md`，之後它就在專案資料夾裡。只帶 `e2e:write=notes.md` 的回覆不改專案資料夾：看板關聯圖上這個對話的方框寫 *Unshared changes*（滑鼠懸停與讀屏是 *Has changes not shared yet*，讀屏只念一次），列表裡它那一列寫 *Has changes not shared yet*，有 **Share with the project**；它的修改卡沒有 **Apply to folder**，而是 **Share with the project**，先問（*checks them first*），之後寫出 *Shared with the project’s folder: 1 file*，`notes.md` 就在專案資料夾裡。看板的專案訊息寫出分享了什麼，另一個停在專案關聯圖的頁面不必重新載入，標記就消失；這個對話那一列不再提供分享，關聯圖上的方框也不再寫 *Unshared changes*，它的**檔案**列出 `rules.md` 與 `notes.md`。 |
| 新專案排在最前面，側邊欄的列表捲回頂端讓它看得到；列表底部的捲動提示表示下面還有 | — | 有一個較早的專案和 16 個群組時，下面還有內容就在列表底部顯示捲動提示（**往下捲動清單**），按它會把列表往下捲，捲到底就消失。在捲到底的狀態下用側邊欄的 ▾ 建立新專案後，它排在**專案**的第一個（在較早的那個前面），列表捲回頂端、看得到新專案，捲動提示又出現。 |
| 看板把任務顯示成彼此往來的關聯圖（一律預設）或列表，放不下分欄時在圖自己的範圍裡左右捲動 | Claude Code | 專案「Launch」的四個對話：Research 指名傳訊息給 Plan、再給 Build，Plan 傳一則給 Build 並新增一張 Build 負責的卡片（`e2e:taskcard=Build`），Notes 沒有往來。看板的**任務**第一個是**關聯圖**（Map），預設勾選，沒有列表的任務列；選**列表**（List）顯示四列，重新載入後回到**關聯圖**和它的說明（圖放得下它的範圍：沒有可捲的、四邊都不淡出，每欄是最寬的 240）：Research 在 Plan 左邊、Plan 在 Build 左邊，三條線、三個箭頭，Plan 那一欄有一個中繼點，Research 到 Build 的線從它經過，有圖例（沒有圓點線那一項），Notes 列在**還沒有往來的任務**（Not connected yet）下。選取 Plan 會凸顯它的兩條線（第三條淡出）、Notes 變淡，並在右側打開**任務詳情**抽屜（靠右、滿高、寬 ≤ 520、標題列垂直置中誤差 ≤ 1px、無橫向溢出），顯示它在列表裡的那一列（標題為帶底線與右側斜箭頭的連結連到 `#/c/<id>`，⋯ 裡有**編輯任務分工**與**編輯依賴的任務**；在 ⋯ 選單或編輯分工開啟時按 Esc 只關該選單／表單而不關抽屜）、**它傳給**（Sent to）Build「1 message, 1 card」與**傳給它**（Received from）Research「1 message」（每個關聯按鈕皆帶底線與右側斜箭頭）；用鍵盤選那裡的 Build 會原地切換成 Build 並將焦點移到它的標題連結（它收到兩個任務的）；按 Esc 關閉抽屜、取消選取並將焦點還給 Build；按關閉或點遮罩也會關閉並取消選取；點選沒有往來的任務（Notes）也會開啟詳情抽屜顯示 *Not connected to another task yet.*，按 Esc 焦點還給 Notes；抽屜關閉時滑鼠指著任務仍顯示它的線、離開後恢復。在 768×1024（平板直向）同樣以右側抽屜呈現並保留左側遮罩。重新載入後仍勾選**關聯圖**。寬 360 時仍然分欄（每欄至少 160 寬，Research、Plan、Build 並排，有中繼點和三條線），圖的範圍左右捲動、右邊淡出，頁面不左右捲動；用鍵盤（Tab，macOS 的 WebKit 是 Option+Tab）移到一部分在範圍外的 Plan，它整個捲進範圍裡，但沒有被選取；再移到圖最右邊的 Build，然後是沒有線、列在範圍下方的 Notes，範圍停在原處；點選 Research 以底部滑出面板開啟詳情（貼底滿寬、上方 14px 圓角、頂端 ≥ 48、無橫向溢出），從中選 Build 會讓它捲進範圍裡（換成左邊淡出、右邊不再淡出）；Plan 一部分在範圍外時用滑鼠點它露出來的地方，它整個捲進範圍裡、開啟詳情並凸顯它的兩條線，頁面停在原處；選**列表**回到列表，重新載入後仍回到**關聯圖**。 |
| 比範圍高的關聯圖在範圍裡上下捲動，最高 560，頁面不動，還有內容的那一邊淡出 | Claude Code | 專案裡有 Plan 和依賴它的九個部分（透過 API），在 1280×1000：九條圓點線，圖的範圍高 560（不是螢幕高度的六成 600），下面還有、左右沒有，下邊淡出、上邊沒有。滑鼠滾輪在圖上捲動的是圖，換上邊也淡出，頁面停在原處。用滑鼠點 Part 1 會開啟任務詳情抽屜、凸顯它的一條線、沒有淡出，頁面停在原處。被範圍下緣切到的任務，在下緣上方 3 px 處點它，它捲進範圍裡並開啟任務詳情抽屜，即使下一個任務捲到原指標位置仍維持原本點選的任務凸顯（下一個淡出）；按 Esc 關閉抽屜後清除選取與淡出狀態。從 Plan 的詳情抽屜（**依賴它的**）選在範圍下方看不到的 Part 9，它整個捲進範圍裡，下邊不再淡出。在 1280×600 時範圍高 360，是螢幕的六成。在 1280×420（桌機右側抽屜）與 390×420（手機底部面板）內容溢出時，`.task-map-drawer-body` 可順暢垂直捲動且標題列固定不動。 |
| 新任務可以依賴專案裡的任務：關聯圖馬上畫成圓點線，任務的那一列可以修改，不會繞成一圈 | Claude Code | 專案有 Research 和 Plan：看板的**新任務**在**依賴的任務（選填）**（Depends on (optional)）列出兩者；勾選 Research 送出問題，第一則回覆之前伺服器上新任務就依賴 Research。關聯圖從 Research（在它左邊）畫一條圓點線，Plan 列在**還沒有往來的任務**下，圖例有 *Dotted: depends on*。它的詳情抽屜在**它依賴**（Depends on）列出 Research；⋯ → **編輯依賴的任務**（Edit what it depends on）裡 Research 已勾選，再勾 Plan 儲存後有兩條圓點線，沒有另外列出的任務。在抽屜裡切到 Research 後，**依賴它的**（Needed by）列出新任務，它自己的編輯裡新任務停用（*depends on this task*）；按 Esc 只關閉編輯表單而不關抽屜；伺服器拒絕這個循環（400）。列表的那一列寫著 *Depends on: Research, Plan*。 |
| 複雜專案關聯圖預設精簡密度、支援縮放與全覽、完整上下游鏈路高亮與隔離、狀態快篩，以及滿版放大檢視搭配右側不遮圖詳情欄 | Claude Code | 專案「BigGame」含 8 個相連任務組成的兩條 4 層依賴鏈（Spec → Core → UI → Release 與 Audio → Mix → VFX → QA）及完成／卡住／進行中指派卡片：因已連線任務 ≥ 7，預設以 **Compact（精簡）** 密度呈現（保留進度條與比例、隱藏卡片清單），切到 **Detailed（詳細）** 即顯示卡片標題。滑鼠移到 Core 會同時凸顯直接相鄰（`.on`）與延伸 2 層下游（`.chain`）並淡出無關鏈。點開 Core 詳情顯示 `1 upstream · 2 downstream`，按 **Show only this chain** 會收起抽屜、顯示聚焦提示條並只重排 Core 所屬的 4 個任務。狀態快篩（**Active**、**Needs attention**）可篩選任務並以 **Show all tasks** 還原。縮放與 **Fit** 自動縮放使整張圖無橫向溢位納入視野。按 **Expand** 展開滿版畫布：1280px 下點選任務於右側並排顯示不帶遮罩的詳情側欄（第一下 Esc 關詳情、第二下關滿版），320px 下工具列與滿版畫布皆零橫向溢位且詳情自動採底部面板。 |
| 已完成的需求釐清對話排除於未完成與需注意篩選，且不累積待讀廣播訊息數 | Claude Code | 專案「Game」以需求釐清啟動並已有兩個相連執行任務（`Spec` 完成 → `LAN E2E` 卡住）與 3 則專案廣播訊息：需求釐清對話內顯示「需求釐清已完成」且隱藏輸入框；在專案關聯圖的桌機（1280px）與手機（390px，零橫向溢位）檢視中，需求釐清保留於 **All（全部）** 且不顯示待讀信封數，並從 **Active（未完成，1）** 與 **Needs attention（需注意，1）** 的清單與計數排除；切到 **List（列表）** 亦不顯示待讀訊息，且專案訊息發訊框的收件人選單不含需求釐清對話。 |
| 卡片都完成的任務，等它的訊息改低調地說成留到它下一回合，方框和那一列都是 | — | 專案有 Research（兩張卡片都 **完成**）與 Launch（一張 **進行中**），再從看板傳一則訊息給所有任務（不會讓任何任務開始）：關聯圖上 Research 方框的信封改 muted（`.later`），title 與讀屏文字是 *Done · 1 new message kept for its next turn*，顏色和 Launch 的不同，Launch 的仍是 *1 message waits for it*；詳情抽屜裡 Research 的那一列和 **列表** 裡的也用 muted 寫同一句，Launch 那一列仍是 info 色。透過 API 把 Research 的一張卡片改回 **進行中** 後，看板下次更新時那一列又寫 *1 message waits for it*，切回 **關聯圖** 後方框也回到 info 色、寫同一句。 |
| 在手機上用觸控：太長、送不出去的訊息，它在回覆卡片上的那一行會換行，寫的內容收在一行 44 可點的摺疊下，頁面不左右捲動 | Claude Code | 在 Pixel 7、繁體中文下，「整理」給「對比」寫了一則太長、送不出去的訊息（`e2e:tasklong=對比`）：卡片第一行寫 *沒有傳給「對比」：訊息有 5,6xx 字，超過一則最多的 4,000 字，不會截斷送出*，下面的摺疊寫 *顯示它寫的內容（5,6xx 字）*，至少 44 高；點開後顯示它寫的內容，頁面不左右捲動。 |
| 在手機上用觸控：任務關聯圖和桌面一樣分欄，在圖自己的範圍裡用手指左右捲動，任務與按鈕都有 44 可點，頁面不左右捲動 | Claude Code | 在 Pixel 7、繁體中文下，專案裡「市場研究」傳了一則訊息給「定位」：看板預設顯示切換鈕第一個的**關聯圖**，一條線；「定位」在「市場研究」右邊、同樣高，每個至少 160 寬，一部分超出範圍右邊，右邊淡出。點「定位」只捲動圖的範圍讓它整個露出來（右邊不再淡出，換左邊淡出），並由下往上開啟**任務詳情**面板（貼底滿寬、上方 14px 圓角、頂端 ≥ 48、標題列垂直置中誤差 ≤ 1px、關閉鈕觸控範圍 ≥ 44px、無橫向溢出），詳情顯示它從「市場研究」收到「1 則訊息」（任務標題連結與關聯按鈕皆帶底線與右側斜箭頭）；切換的兩個按鈕、兩個任務、面板裡它的標題與 ⋯，以及那裡另一個任務的按鈕都至少 44 高；頁面不左右捲動，線從「市場研究」的右邊畫到「定位」左邊的箭頭。在那裡選一部分超出範圍左邊的「市場研究」，面板原地切換、焦點移到它詳情裡的標題，它整個捲進範圍裡。在 320×640 時開著的底部面板維持貼底且無橫向溢出、同樣的分欄在範圍裡捲動，在 1024×768（觸控的平板）則自動切換為右側抽屜且無橫向溢出、分欄放得下不淡出，每個至少 160 寬，頁面都不左右捲動。在 Chromium 中，用瀏覽器自己的觸控在圖上滑動，捲動的是圖、不是頁面，往回滑會把圖捲回去，不會打開側邊欄。 |
| 在手機上用觸控：規劃裡任務的編輯按鈕有 44 可點，與標題第一行垂直置中，標題換行後也是，編輯框放得進手機 | Claude Code | 在 Pixel 7、繁體中文下，透過 API 做出專案的規劃：每個任務的鉛筆是 44×44，和勾選框一樣與標題第一行垂直置中（誤差 1px 內），列不比 44 高的勾選列高，圖示離框的邊 13；點下後編輯框的標題、負責什麼、依賴的選項、**取消**與**儲存**都有 44 高，開始的按鈕旁說明為什麼要等；存下長到會換行的標題後，鉛筆和勾選框仍在第一行，頁面不左右捲動；寬 320 時，選項裡有那個長標題的編輯框仍在框內，按鈕仍有 44 高。 |
| 在手機上用觸控：看板的四欄維持一列、可以左右捲動，內容不從選單按鈕底下經過，控制項都有 44 可點，用對話的 ⋯ 選單移動前會先提醒 | — | 在 Pixel 7、繁體中文下，對話的 ⋯（不必懸停就顯示）→ **移到…** 把對話移進專案會打開提醒，確認後對話就移過去；頁面不會左右捲動，四欄並排成一列、每欄至少 220 寬，這一列自己左右捲動到「完成」，卡片標題欄、負責的任務與欄的選單、編輯按鈕都至少 44 高，卡片的「刪除」是右上角的小文字按鈕，與標題第一行垂直置中，44 的觸控範圍不占版面（點在它上方一點也會先問），卡片編輯時一起改為完成並指派給 API，儲存後生效；有三張卡片的「待辦」露出一張半，其餘在欄裡捲動到最後一張；捲到最下面時，選單按鈕底下是一條與頁面同色的帶子（按鈕的四角與中央底下都沒有別的內容），標題捲走後帶子寫出專案名稱、與按鈕垂直置中，捲回頂端又空著。也驗證底部五個入口依頁面區段的順序排列（總覽、待處理、任務、看板、訊息，與標題同序），會將焦點移到對應標題並標出所在區段，新增卡片表單展開與收合後仍保留草稿。頁首的 **專案設定** 有 44 高，打開的抽屜占滿螢幕寬度，焦點在名稱；用 Esc 關掉改過的目標會先問（**放棄**），焦點回到按鈕，目標維持原樣。 |

## 首席 agent 在團隊之外的協助

[`lead-drafts.spec.ts`](specs/lead-drafts.spec.ts)：首席 agent 在各自的編輯器裡撰寫範本、團隊檢查和自動任務，成員在回覆裡提議的排程，側邊欄的群組建議，以及替新對話命名。假的首席 agent 每種都回一份固定的草稿（`fake-cli/lib/plan.cjs` 的 `templateReply`、`checksReply`、`scheduleReply`、`organizeReply`），成員收到 `e2e:propose` 時在回覆結尾加上 `<schedule>` 區塊（`=mail` 是等新郵件的），首席 agent 用 `e2e:title=<字詞>` 給的標題替新對話命名（沒有就不命名）。測試伺服器一開始關閉命名（`RELAY_CHAT_TITLES=off`，`support/relay.ts`），它的測試再打開。

| 情境 | CLI | 檢查內容 |
| --- | --- | --- |
| 撰寫新範本，可以復原，儲存後會保留 | Claude Code | 在**＋ 新增範本**按 **Fill it in for me**，打開**請首席成員撰寫範本**，輸入框取得焦點：說明列出*名稱改為「Review pair」*和*改寫說明*；後面的步驟裡，成員列是 @Reviewer 和 @Tester，名稱也填好了；**復原**會清空名稱，摘要也不再有這些成員；再問一次並按 **Create** 建立後，範本庫列出「Review pair」。 |
| 在各 CLI 狀態到之前請首席 agent 撰寫的新範本，照樣套用 | Claude Code | 擋住 `/api/providers` 並重新載入，讓**＋ 新增範本**打開時沒有成員；按 **Fill it in for me** 再按**請首席成員撰寫範本**，然後在它的回答被擋住時放行狀態（就像 Windows 上狀態來得晚）：回答照樣套用（說明、@Reviewer 那一列），不會出現*首席成員撰寫期間範本已經變更*。以前狀態的團隊會取代它被問的那一個，回答就被丟掉。 |
| 讀過專案後撰寫對話的團隊檢查，儲存團隊後會保留 | Claude Code | 在**團隊設定 → 進階設定**按 **Fill it in for me**，打開**請首席成員撰寫規則**：說明寫它讀了專案，列出*保護 .env*和*新增指令 npm test*，規則寫成兩個句子，**詳細設定**裡的欄位也顯示它們；團隊設定自己的**請首席成員調整**仍是另一個輸入框。之後把成員改名為「Claudia」，**復原**會清空規則並保留新名字，再問一次時規則套用在團隊目前的樣子上；**儲存**後對話有這兩條規則和 Claudia。 |
| 開源 agent 當首席時，在它的沙箱能讀的空資料夾裡起草，不在 Harness Relay 的暫存資料夾 | Pi | 以 Pi 當首席 agent，在**新自動任務**按 **Fill it in for me** → **請首席成員填寫**會得到回覆（假 CLI 的排程填好訊息）：它的執行在 Harness Relay 自己的沙箱裡啟動，那個沙箱不能讀暫存資料夾。只在那個沙箱能運作的地方執行。 |
| 用一句話填好新的自動任務 | Claude Code | 在**新自動任務**按 **Fill it in for me** → **請首席成員填寫**，會填好訊息；下一步選好了**每天**和 18:00，摘要寫著 *Every day at 18:00*，**Create** 可以按。 |
| 成員提議的排程是一張卡片，可以直接建立、先在表單中修改，或略過 | Claude Code | 回覆裡看不到 `<schedule>` 區塊，只有一張**提議的自動任務**卡片：**建立自動任務**會儲存它（每天 08:00、開啟），卡片顯示*已建立自動任務*，按鈕消失。第二張說它會取代對話目前的自動任務；**在表單中修改**會打開**自動任務**抽屜的摘要，第一步（**Change**）帶入訊息，在那裡修改並儲存後，卡片顯示已建立。第三張是等郵件的（`e2e:propose=mail`）：**建立自動任務**不能按，說觸發條件還沒有帳號；**略過**後自動任務維持原樣。 |
| 首席 agent 建議側邊欄的群組，並套用使用者勾選的 | Claude Code | 有兩個對話時，**群組**區的 ⋯（**「群組」的更多動作**，有對話後、還沒有任何群組時就有）→ **請首席成員整理群組** → **取得建議**：新群組「E2E projects」和兩項搬移都已勾選；取消勾選群組會擋下搬進它的搬移，**套用**也跟著不能按；再勾回來，**套用 3 項**會關閉對話框，側邊欄顯示這個群組裝著兩個對話。 |
| 首席 agent 依第一則訊息替新對話命名，直到在設定裡關掉 | Claude Code | 開啟命名時，新對話（`e2e:title=Flaky_test_hunt`）在側邊欄顯示為「Flaky test hunt」。在**設定 → 成員 → 首席成員**，**自動為新對話命名**是收合的一列，附一句說明，展開後是勾選的。取消勾選後不需儲存按鈕即立即自動儲存，卡片右下角顯示「已儲存」（列裡沒有），收起再展開仍維持取消勾選。開啟**長期記憶**的開關失敗一次（它的 `PUT` 被拒絕）時，該列顯示錯誤與**重試**按鈕，命名維持已儲存，長期記憶的勾選狀態保留，按**重試**後即儲存完成。重新載入後命名仍是關閉，下一個對話保留第一行「Second question」。 |

## 自動任務

[`schedule.spec.ts`](specs/schedule.spec.ts)：自動任務（程式碼中稱為 schedule）。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 儲存對話的排程，立即執行一次會把訊息送給團隊 | Codex | 在抽屜新增自動任務要走三步：訊息和附件、**每天**（Every day）與 *Next: today at 09:00* 或 *tomorrow at 09:00*、寫著訊息和 *Every day at 09:00* 的摘要；按 **Create** 儲存後，側邊欄標出這個對話；按**立即執行一次**（Run once now）送出標為自動任務的訊息與附件，成員回答。按 Esc 取消錄音時，抽屜保留已編輯的訊息和附件。再打開時在摘要（**It starts only once you confirm**）；按訊息的 **Change** 回到附件，移除後在那裡儲存。讀取附件時關閉抽屜會取消這次編輯，稍後刪除的任務不會重新出現。從任務移除附件後，仍可從先前的訊息下載原本的內容。 |
| 上傳附件時重開自動任務並刪除 | Codex | 走完三步建立，重開在摘要再回到第一步：上傳途中關閉抽屜，重開後刪除任務。瀏覽器等上傳完成才送出刪除請求，並向伺服器確認任務已刪除。 |
| 追蹤目標的排程會顯示回覆回報的進度，目標達成時自動關閉 | Codex | 加上目標（在第一步的**更多設定**）建立後，視窗的**進度**（Progress）說還沒有紀錄；按**立即執行一次**（假 CLI 用 `e2e:progress` 在回覆最後加上 `<progress status="done">` 區塊，寫出 briefing 給它的目標）：回覆顯示**已達成**（Done）卡片而不是區塊的文字，一則說明寫著目標已達成、自動任務已關閉，視窗列出這一則紀錄、**已達成**，**啟用**（On）也取消了勾選。 |
| 回覆說目標卡住的執行，會把對話標為需要你，自動任務維持啟用 | Codex | 回覆（假 CLI 的 `e2e:progress=blocked`）顯示 **卡住了**（Blocked）卡片和目標卡住的說明；側邊欄把對話標為 **目標卡住了**（Goal held up），分頁標題也算進去；抽屜的 **進度**（Progress）顯示 **卡住了**。使用者回答、成員回覆之後，標記就消失。 |
| 排程的 webhook 只顯示一次權杖，程式呼叫時會連同送來的內容送出訊息 | Codex | 在第二步的**更多設定**選**不定時**（No set times）時，抽屜說明只有**立即執行一次**（Run once now）和 webhook 會送出，沒有**錯過的時間**（Missed times），摘要也沒有**啟用**（On）；建立後側邊欄的時鐘也這麼說，狀態顯示**不定時**。**讓其他程式啟動它（Webhook）**（Let another program start it (webhook)）收起來，打開才看得到；**建立 webhook**（Add a webhook）會顯示帶權杖與網址的 `curl` 指令（Windows 上是 PowerShell 的 `Invoke-RestMethod`），以及**還沒有被呼叫過**（Not called yet）；從瀏覽器以外呼叫時，權杖錯誤是 404，正確是 202，視窗會顯示上次呼叫的時間。訊息標為自動任務，顯示**Webhook 傳來的內容**（What the webhook sent）與送來的 JSON，展開後那一行連同箭頭留在訊息右緣（1280px 與 1680px），成員回答它。再次打開時，視窗不再顯示權杖，只有**換一個新的權杖**（New token）。 |
| 收到新郵件時啟動的自動任務自己檢查收件匣：第一次檢查只記下已經在的郵件，之後收到的郵件會送到團隊，訊息中有它的寄件者與主旨 | Codex | 郵件帳號的 IMAP 是這台電腦上的替身；**當某件事發生時**（When something happens）自動選了唯一的帳號，說明第一次檢查只記下已經在的郵件，也沒有**錯過的時間**（Missed times），下一次那一行寫著 *It starts when something happens*；填了**寄件者包含（選填）**（The sender contains (optional)）後，側邊欄的時鐘顯示 **when a new mail from carol arrives**。**立即檢查**（Check now）只記錄（狀態顯示 **Checked**），不送出任何東西；收到兩封信後，再按一次**立即檢查**會送出一次標為自動任務的訊息，**新郵件**（The new mail）區塊裡有 Carol 的主旨，沒有另一封新郵件，也沒有舊郵件；Codex 的回覆引用了它的 `<event source="mail">` 區塊。 |
| 工作目錄中出現檔案時啟動的自動任務：第一次檢查記下已經在的檔案，新的檔案以路徑送到團隊，從不送出內容 | Codex | **要等的事** → **資料夾中的檔案出現或變動**（When something happens → A file appears or changes in the folder），樣式 `reports/*.csv`；說明寫著只列出檔名、不列內容，側邊欄的時鐘寫著 **when a file matching reports/\*.csv appears or changes in the folder**。**立即檢查** 記下 `reports/jan.csv`，什麼都不送；新的 `reports/feb.csv`（以及樣式不包含的 `notes.txt`），都在一分鐘前就寫完了，讓下一次 **立即檢查** 送出訊息一次，它的 **The files that appeared or changed** 區塊把 `reports/feb.csv` 列為新檔案，沒有 `jan.csv`、`notes.txt`，也沒有檔案裡的內容；agent 收到的是 `<event source="file">` |
| 等兩件事的自動任務，任何一件發生都會啟動：每件各自檢查、各一行顯示，各送自己的訊息 | Codex | **當某件事發生時**選**資料夾中的檔案出現或變動**（A file appears or changes in the folder），樣式 `reports/*.csv`：只有一件時沒有**移除**（Remove）；**再等一件事**（Add another）加上**要等的第 2 件事**（Thing 2 to wait for），同樣是檔案樣式，樣式還是空的。在那裡填 `./reports/*.csv` 時表單說 **Two of the things to wait for are the same**，**下一步**變灰；改填 `invoices/*.pdf` 就能往下並建立，說明寫著每件各自檢查，側邊欄的時鐘寫著 **when a file matching reports/\*.csv appears or changes in the folder, or when a file matching invoices/\*.pdf appears or changes in the folder**。再打開時在摘要，按時間的 **Change** 列出兩件，各在自己的群組裡、各有**移除**；**立即檢查**記下已經在的檔案，什麼都不送，狀態裡每件的檢查情況各一行。新的 `reports/feb.csv` 讓下一次**立即檢查**送出訊息一次，它的區塊寫著 `reports/*.csv` 並列出 `reports/feb.csv`；Codex 回覆之後，新的 `invoices/inv-7.pdf` 讓再下一次送出另一則訊息，只列出這張發票（沒有 `feb.csv`，也沒有舊的發票）；Codex 收到的是 `<event source="file">`。關掉之後（取消勾選**啟用**（On）並儲存），狀態寫著兩件事與 **paused**，沒有每件一行；再回到第二步，**移除要等的第 1 件事**（Remove thing 1 to wait for）之後只剩 `invoices/*.pdf`，不在群組裡，也沒有**移除**，儲存後狀態只寫著它，仍然是 **paused**。 |
| GitHub 上開了 pull request 時啟動的自動任務：透過 gh 檢查，第一次檢查記下已經在的，新開的以資料送到團隊 | Codex | **要等的事** → **GitHub 上有新的 pull request 或 CI 失敗**（A pull request or a failed CI run on GitHub）；填 `not a repo` 時表單說 **Give the GitHub repository as owner/name**（和伺服器一樣），`https://github.com/octo/app` 當作 `octo/app`；說明提到你自己的 GitHub CLI，側邊欄的時鐘寫著 **when a pull request is opened in octo/app**。**立即檢查** 執行假的 `gh`（`pr list --repo octo/app --state all …`），記下 #41，什麼都不送；標題含有 `</event>` 的 #42 讓下一次 **立即檢查** 送出訊息一次，它的 **What is new on GitHub** 區塊列出 #42 與它的分支，沒有 #41；Codex 收到的是 `<event source="github">`，標題的 `<` 寫成 `\u003c`。 |
| 每週自動任務草稿 | Claude Code | **新自動任務**打開在「1 / 3」，訊息是空的，**下一步**（Next）變灰，目標收在**更多設定**。以合成音訊錄音並將轉寫結果插入任務欄位。只加附件時不能往下。用 Tab 依序經過常用 App、附件、麥克風與第一個範例，再用鍵盤開啟常用 App，可複選多項。管理連線後返回，訊息、App 選項、附件與目標仍保留，還沒建立任何任務。在「2 / 3」選**每週幾**（On certain days）11:15，下面寫出下一次。摘要寫著訊息和 *Weekdays at 11:15*；在它的**更多設定**勾選每次開新對話並自動採用團隊，不用填標題（對話以訊息的第一行為名），經過首席設定回來仍在摘要，全部都在。確認建立才會把選取的 App 名稱寫入任務。建立時只組隊，下次新建是空白任務，預設每天，並記得自動採用團隊。 |
| 新自動任務離開去別頁時保留草稿，回來可以繼續填寫或重新開始 | — | **Word of the day** 把整句放進框裡並聚焦；第二步選 **On certain days**。去新對話再回來，**1 unfinished draft** 寫出訊息和 *You stopped at step 2: When should it run?*；**Continue** 回到第二步，選擇還在。再離開一次，按 **Start over**（確認後）回到空白的「1 / 3」。 |
| 事件草稿 | Claude Code | 在第二步選**事情發生時**（When something happens），跟著缺少帳號的連結到帳號設定（`#/settings/apps/mail`：**Mail** 那一列已展開、在畫面上，回到草稿的連結也在），再返回同一步，保留事件草稿（行事曆來源的連結開到 `#/settings/apps/calendar`），改選檔案事件，從摘要建立。 |
| 建立 webhook | Claude Code | 選**不定時**後，摘要的**更多設定**裡有**同時建立 webhook**（Create a webhook too；打開前收合）；權杖只顯示一次，外部程式可用它啟動任務。 |

## 設定

[`settings.spec.ts`](specs/settings.spec.ts)

工具庫的**前往成員設定**（Open member settings）會打開設定的**成員**，成員清單在畫面上；點某位成員那一列會打開它的卡片，按上一頁回到清單。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 在 GitHub 和瀏覽器列安裝缺少的工具 | — | 缺少時顯示安裝按鈕，重新整理保留進度，失敗可重試。完成後顯示 GitHub 登入或瀏覽器路徑。 |
| 全新安裝時會先檢查成員，再展開加入成員 | — | 繁中介面的成員清單在取得狀態前顯示檢查中。所有 CLI 都缺少時，寫著**還沒有成員。**，**＋ 加入成員**自動展開，Codex 列出它還缺什麼，按它的**連接**會打開它的卡片，焦點在卡片標題。 |
| 第一個就緒的成員成為首席成員，但絕不選低於完全存取的執行在這裡會被拒絕的成員 | OpenCode、Goose | 其他 CLI 都缺少（`missingClis`）、也沒有模型後端時，成員清單寫著**No members yet.**，首席成員的卡片隱藏。存好 OpenAI 金鑰後兩者都就緒，卡片自動出現，選的是第一個能在這裡低於完全存取執行的成員，沒有警告：macOS 上是 OpenCode，Linux 上是 Goose（OpenCode 在那裡只能用完全存取，`belowFull()`）。在 Windows 上或 Harness Relay 自己的沙箱無法使用時兩者都不是：首席成員維持沒安裝的 Claude Code，卡片也這樣說。 |
| 找到每個 CLI，顯示版本，且已登入 | 各一，同一個測試 | 每張卡片顯示 CLI 的版本，以及**已登入**（Claude Code 附帳號），開源 agent 在假端點上則是**可使用**（Ready）；側邊欄十一個狀態點都正常（「11/11 ready」，開源 agent 的標題是「Model access set up」）；要求時顯示它們的名稱，重新載入後仍保留。 |
| 版本太舊的 CLI 在設定與側邊欄說明，提供新版，它的回合說明需要哪個版本 | Codex | `E2E_FAKE_TOO_OLD=codex`：它的假程式說自己是 0.0.1，其他指令都會失敗，就像 Codex 0.27 在沒有終端機時那樣。它的狀態點寫著「Too old: needs an update」，**＋ 加入成員**列出它並寫著 **Needs an update**，按它的**連接**打開卡片：卡片與帳號的標籤都是**太舊**（Too old），附上 v0.0.1、需要的版本、使用者自己的那一份不會被動到，以及**安裝 Codex**（Install Codex，不按）；**登入**無法按。它的回覆錯誤說明它太舊、Harness Relay 需要哪個版本，而且除了 `--version` 之外從未啟動 Codex。 |
| 未安裝的 CLI 在設定與側邊欄顯示未安裝 | Copilot、Antigravity | 設成未安裝（`missingClis`）：它們的狀態點與卡片顯示**未安裝**（Not installed）。成員清單顯示 Claude Code 已可用；GitHub Copilot 不在清單裡，卡片也不顯示，直到按**＋ 加入成員**（＋ Add a member）才顯示它的卡片，並列出它、它還缺什麼與**還不能用**（Not ready yet）；再按一次收起時，清單和那張卡片都消失；重新展開後，按它的**連接**（Connect）打開它的卡片。 |
| 沒有模型來源的開源 agent 還不能用，它的回合說明要先設定一個 | OpenCode | `openBackend: false`：**＋ 加入成員**列出 OpenCode，寫著**設定模型連線**（Set up model connections）；按它的**連接**後焦點到達清單下方**模型連線**的標題，Tab 會走進該區的設定。狀態點寫著「Model access not set up」，卡片顯示**尚未就緒**（Not ready）與「No model connection set up yet (Settings → Members → Model connections)」，它的回覆錯誤說明 OpenCode 沒有模型。 |
| 可以指定 CLI 的執行檔路徑，錯誤的路徑顯示找不到 | Grok | 設定載入後，輸入不存在的路徑並按 Enter 儲存，會顯示**未安裝**（Not installed）。清空後再按 Enter，就能重新找到 CLI。 |
| 常用 App 與工具庫都在工具，各有自己的網址，切到別的分類時草稿留著 | — | **工具**（`#/settings/apps`）顯示**推薦情境工具包**、**常用 App**（四個區塊：郵件與行事曆、團隊通訊、文件與筆記、開發與瀏覽，共十一列；裝置與帳號工具那幾列有成員選擇，託管 App 的列沒有）以及**工具庫**（`#/settings/tools`），那裡的列沒有成員選擇；在那裡打到一半的記憶草稿，切到別的分類時隱藏，按上一頁回來仍在；重新載入後工具庫在畫面上，**工具**標示為目前分類。 |
| App 與工具的每一列都有自己的網址，會在它的分類裡打開到畫面頂端 | — | `#/settings/apps/computer` 的書籤直接打開到 **Computer (Cua)** 那一列，已展開、焦點在它的標題。接著依序開啟常用 App 的十一列（`#/settings/apps/<列>`）與工具庫的六個部分（`#/settings/tools/<列>`：MCP 伺服器、Skills、記憶、背景工作、Hooks、團隊檢查預設）：**工具**標示為目前分類，那一列展開、取得焦點（它的標題；沒有標題時是那一列本身：這裡沒連接的 Notion 與 Heptabase），並在畫面頂端。這個版本沒有的列只打開工具庫。 |
| 設定的六個分類一次顯示一個，各有第一句說明，捲動時留在左側；卡片的網址會打開它的分類 | — | 在 1280×800 下，分類是**成員**、**團隊**、**工具**、**通知**、**外觀**與**進階**。先顯示**成員**：它的說明、成員清單，以及清單下方的首席成員，介面語言卡片不顯示。**進階**（`#/settings/advanced`）只顯示自己的卡片，並有它的說明：版本排第一，接著是預設資料夾，實驗室在最後；捲到最底時分類仍在畫面上。`#/settings/templates` 會把**團隊**標示為目前分類並顯示**團隊範本**；`#/settings/voice` 會把**進階**標示為目前分類，並把語音輸入卡片帶進畫面；**外觀**不再有導覽卡片，設定頁右上角的**使用導覽**按鈕（`#/settings/tour`）隨時可見。讓 `/api/settings` 晚點回來：先把**進階**捲下去，設定到了（**成員的工作紀錄**出現）之後仍停在捲到的地方：分類只在點進它的連結時從頂端顯示一次。 |
| 在手機上，分類排成卡片上方的一列，每個都夠大可以點 | — | 在 390×844 下，六個分類排在同一行，每個至少 44px 高，在成員清單的上方；點**進階**會顯示實驗室並隱藏成員。 |
| 選擇自訂端點提供給助理的模型 | Claude Code | 開啟頁面時可直接看到開源助理的 API Key。展開**自訂端點**，從測試伺服器載入模型，勾選一個，再手動輸入一個只能在端點按 ID 查到的模型。重新載入頁面、編輯端點並改選另一個模型後，Claude Code 的預設模型選單會列出新選的模型與手動輸入的 ID，並移除取消勾選的模型。 |
| 儲存手動輸入的模型 ID | — | 在編輯器中直接輸入不存在的模型 ID 並儲存，會顯示該 ID 並保留草稿。新增失敗時不會建立端點，編輯失敗時已儲存的名稱與模型維持原值。分別改成只能按 ID 查到的模型與清單上的模型後，兩次都能成功儲存。也測試兩種模型資料查詢都不支援時，取消會保留草稿，確認則儲存未驗證的 ID。 |
| 端點模型的上下文長度在儲存時從伺服器讀取，自己填的優先 | — | 在測試伺服器上新增端點並勾選兩個模型：**上下文長度與輸出上限** 中，上下文長度顯示會在儲存時從伺服器讀取。儲存後，端點那一行顯示第二個模型的 32,768 token *（伺服器回報）*，與測試伺服器回報的一樣（`max_model_len`）。再編輯時，它的欄位以伺服器的數字當提示文字；填入不是數字的值會說明原因，**儲存** 維持停用；為第一個模型填的上下文長度與輸出上限顯示為自己的，旁邊是第二個模型伺服器回報的值，並照這樣儲存（`limits`）。 |
| 為 Cline（而非 Copilot）選端點模型時模型選單顯示提示，各寬度皆不溢出 | Cline、Copilot | **上下文長度與輸出上限**的說明標明 Cline 在 ACP 下無法壓縮對話、不會套用它。在 Cline 的**預設模型與推理強度**選用 `e2e` 端點模型後顯示 `.model-picker-note`，說明 Cline 不會套用該端點的上下文長度，在 320、390、768 與 1280px 都沒有橫向捲動；在 Copilot 卡片選同一個端點模型不顯示提示。 |
| 實驗室：一次一種模式，重新整理後保留 | — | `#/settings/labs`：**成員怎麼使用 Harness Relay 的工具**與**決策模型（快速路由與分流）**兩列一開始都是收合的。展開**成員怎麼使用 Harness Relay 的工具**後，選的是**關閉（預設）**，模式下方右下角的**儲存**無法按；每種模式的選項只以名稱為名，並以它做什麼、代價為說明。選**分段閱讀長文字（RLM）**會出現模型欄位：不是 `backend/model` 的名稱、以及來源不在模型連線裡的名稱，各自說明原因，儲存仍無法按。**透過什麼來問**先列模型連線，再列能透過的已安裝 CLI 的帳號（這裡是 Claude Code 的，絕不會有 Codex 的）；選 Claude Code 的帳號時模型欄位留空就是帳號的預設，並說明每個問題都會啟動拿掉工具的 Claude Code，可以儲存，重新整理後仍是那個帳號。選**讓成員寫程式來用工具（CodeAct）**會隱藏欄位；儲存後說明從下一個回合開始生效，重新整理後仍保留。 |
| 桌面與手機的設定小標題間距 | — | 檢查**開源成員的 API Key**、**自訂端點**、**已刪除的端點**（在 `#/settings/backends`，屬於成員）及成員的工作紀錄的小標題（在 `#/settings/sessions`，屬於進階）與第一個欄位或說明之間的距離。展開自訂端點後才會看到已刪除的端點。 |
| 切換語言，選擇會保留 | — | 先開**團隊**顯示 **Three-way debate**；在**外觀**選繁體中文後頁面立即改變（不重載直接切到**團隊**就會即時更新為**三方辯論**），重新載入後仍保留：分類寫著成員、團隊、工具、通知、外觀、進階，**模型連線**（`#/settings/backends`）的標題是模型連線，開源成員的 API Key 與自訂端點的標籤也是中文；選 English 全部改回來（不重載切到 **Teams** 也即時改回 **Three-way debate**）。 |
| 選另一個 CLI 擔任首席 agent | Codex 當首席 agent | 新對話頁寫出它，團隊卡片寫著「Lead member: Codex」，首席 agent 的 prompt 交給了 Codex。 |
| 未登入的 CLI 顯示未登入，它的回答說明原因 | 有登入的各一 | `E2E_FAKE_SIGNED_OUT=<cli>`：狀態點與卡片顯示**未登入**（不含 CLI 自己的說法），並有**登入**按鈕，另一個 CLI 則仍然登入；它的回答帶著 CLI 的錯誤。 |

## 暫停與恢復成員

[`member-pause.spec.ts`](specs/member-pause.spec.ts)：在 **設定 → 成員 → 可用的成員** 與成員卡片中暫停／恢復已加入的成員，不登出也不刪除設定。

| 情境 | CLI | 驗證重點 |
| --- | --- | --- |
| 暫停保留登入、停止參與討論與新隊伍指派，恢復後重新參與 | Claude Code、Codex | 按**暫停 Claude Code** 後仍留在可用的成員清單並保留登入狀態，側邊欄顯示暫停圓點，新增範本與團隊設定的新增成員清單皆排除 Claude Code 且停用切換成它；既有雙人對話送出訊息時僅 Codex 回覆、不啟動 Claude Code；在卡片按**恢復 Claude Code** 後兩位成員恢復共同回覆。 |
| 320px、375px、768px、1280px 英文與繁體中文零橫向捲動與 ≥44px 觸控目標 | Claude Code、Codex | 驗證同時顯示已可用與已暫停列時，在窄手機、手機、平板與桌面寬度下皆無橫向捲動、按鈕完整落在視窗範圍內且觸控模式下高度 ≥44px（含繁體中文 320px）。 |

## 開源成員模型連線乾跑測試

[`open-dry-run.spec.ts`](specs/open-dry-run.spec.ts)：**設定 → 成員** 中開源 coding agent 卡片內的隔離唯讀模型連線乾跑測試。

| 情境 | CLI | 驗證重點 |
| --- | --- | --- |
| 在沙箱內成功完成乾跑測試、顯示回覆與延遲，且暫停時仍可測試 | Pi | 在 Pi 卡片點擊**測試連線**（Test connection）實際於沙箱執行乾跑測試，顯示**模型連線成功**與回覆預覽，按鈕切換為**重新測試**，暫停 Pi 後仍可再次成功測試。 |
| 輸入未設定模型來源的自訂模型 ID 時顯示可操作錯誤 | Pi | 切換至**自訂模型 ID…**並輸入 `xai/grok-unconfigured`，送出後顯示**尚未設定模型連線**與 `xai` 提示。 |
| 320px、375px、768px、1280px 英文與繁體中文零橫向捲動 | Pi | 驗證在窄手機、手機、平板與桌面寬度以及中英文介面下皆無橫向捲動且元件完整落在視窗內。 |
| 觸控裝置按鈕高度 ≥44px | Pi | 於觸控模擬（`hasTouch: true`、375×812）下驗證**測試連線**按鈕高度 ≥44px。 |

## 動作安全護欄、集中簽核與外部事件通道

[`workspace-ops.spec.ts`](specs/workspace-ops.spec.ts)：驗證通用動作安全護欄與稽核紀錄（`#/settings/tools/guard`）、外部事件與通訊通道與隔離式外網接收器控制面板（`#/settings/channels`），以及跨 320px–1280px 零橫向捲動與鈴鐺收件匣。

| 情境 | CLI | 驗證重點 |
| --- | --- | --- |
| 動作安全護欄 CRUD、稽核紀錄、外部事件通道含 HMAC 簽章密鑰與隔離外網接收器、收件匣，以及 320px–1280px 零橫向捲動 | Claude Code | 一鍵套用常用護欄、新增自訂萬用字元規則、切換啟用狀態、展開近期操作紀錄、檢查 `#/settings/tools/guard` 在 320px–1280px 零橫向捲動；建立附選填平台 HMAC 簽章密鑰的外部事件通道、驗證一次性 `hrc_` Bearer 權杖顯示與 HMAC 標章、驗證隔離外網接收器卡片、送出測試事件並出現**開啟對話**連結、開啟鈴鐺收件匣，並檢查 320px、390px、768px 與 1280px 零橫向捲動。 |

## 自訂 ACP harness

[`custom-acp.spec.ts`](specs/custom-acp.spec.ts)：**設定 → 成員 → 自訂 ACP harness**（`#/settings/custom-acp`），使用離線 Node ACP 替身腳本透過 `process.execPath` 直接啟動。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 阻擋不相容 CLI，顯示原因、修改建議、無新增按鈕並可一鍵寄信通知 | 自訂 ACP | 在 stdout 輸出非 JSON 雜訊的 CLI 會觸發 `jsonrpc-stdio` 阻擋，顯示原因與修改建議、不顯示新增按鈕，且一鍵寄信／Gmail／複製皆帶入結構化診斷報告。 |
| 對設計／安全性偏離顯示警告，確認勾選後可新增並於對話中回覆 | 自訂 ACP | 最小化 ACP CLI 觸發設計／安全警告，未勾選確認前停用**仍要新增**；勾選後在 `.provider-list` 中呈現與內建成員一致的 `.provider-card`（`#settings-acp-<slug>`，含色塊、版本、預設模型與思考程度選單、暫停／恢復與「可用的成員」深連結 `#/settings/acp:<slug>`），也能作為 `acp:<slug>` 成員在對話中即時串流回覆。 |
| 編輯與透過確認對話框移除已連接的自訂 ACP harness | 自訂 ACP | 展開該成員卡片內的 **執行檔與 ACP 連線**，僅改顯示名稱不改指令可直接儲存；移除時開啟確認對話框並自成員卡片移除。 |
| 320px、390px、768px、1280px 各尺寸裝置零橫向捲動 | 自訂 ACP | 驗證自動檢查表單與已連接的自訂 ACP 成員卡片在 1280px、768px、390px、320px 皆無橫向捲動、窄螢幕觸控目標 ≥ 44px，並驗證深色主題與繁體中文介面。 |
| 推薦情境工具包、常用 App 與工具庫動態包含自訂 ACP 成員，跨尺寸零溢位且移除時即時清除 | 自訂 ACP | 接上兩個自訂 ACP 成員（短名稱與長名稱），在推薦情境工具包以常駐與按需模式套用技能並直接切換成員授權、在常用 App（瀏覽器、郵件）啟用自訂 ACP 成員並驗證未登入與已登入 Notion 的 `.app-chat-access`、驗證工具庫 MCP 伺服器（`Only Qwen Code`）、Skills 與各程式記憶範圍下拉選單、驗證 1280px／768px／390px／320px 在英文淺色與繁中深色皆零橫向捲動與長標籤換行，並移除自訂 ACP 成員確認各處無需重整即即時清除。 |
| 觸控裝置 `.provider-picks` 按鈕符合 44px 觸控高度且零溢位 | 自訂 ACP | 於觸控模擬（`hasTouch: true`、375×812）下驗證自訂 ACP 成員的 `.provider-picks button` 高度 ≥ 44px 且無橫向捲動。 |

## 本機 Ollama

[`ollama.spec.ts`](specs/ollama.spec.ts) — 以本機假 Ollama 伺服器（`OLLAMA_HOST`）離線驗證 **設定 → 成員 → 模型連線 → Ollama（本機）**：

| 測試 | 驗證內容 |
| --- | --- |
| 一鍵安裝提示 | 未偵測到 Ollama 時顯示 **Ollama（本機）** 折疊區、主機可用記憶體摘要與一鍵安裝選項 |
| 記憶體檢查、單一準備鎖、預熱、多模型連線與響應式版面 | 標記超大模型為記憶體不足並停用連線按鈕（含自訂模型輸入）；於預熱期間鎖定驗證一次僅能準備一個模型（其他連線按鈕停用且並發 `POST /api/backends/ollama/models` 回 409）；完成預熱顯示耗時；再連線第二個模型確認兩者同時保留；於 1280、820、390、320px 中英文確認無橫向溢出；個別中斷其中一個模型並保留另一個 |

## 搜尋設定

[`settings-search.spec.ts`](specs/settings-search.spec.ts)：設定分類上方的搜尋框（`src/web/settingsSearch.ts`），結果取代目前分類的內容。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 用名稱或其他說法找到設定，並打開到它自己的連結會去的地方 | — | *night mode* 找到一項設定 **Appearance**，*dark mode* 把它排在第一位（`#/settings/theme`），顯示在分類的位置，*dark* 被標出、旁邊寫著它在哪裡，沒有任何分類是目前的分類，數量由一個打字前就在頁面上（內容是空的）的即時區域念出；點下去在 **Appearance** 打開那張卡片，焦點在它的標題，搜尋清空；在同一個網址再選一次，也一樣會過去。*mcp* 按 Enter，打開 `#/settings/tools/mcp` 的 **MCP servers**，已展開、焦點在標題。↓ 移到結果，End 與 Home 移到最後一筆與第一筆，↑ 與 Escape 回到搜尋框；*long-term memory* 打開首席成員卡片裡的 **Long-term memory** 那一列（`#/settings/lead`），已展開、有焦點。*oauth* 打開 **Tools** 裡常用 App 的登入設定；*guided tour* 顯示於 **Settings** 並直接讓設定頁右上角的 **Guided tour** 按鈕取得焦點；*team templates* 打開 **Teams** 下的 **Team templates**（`#/settings/templates`），焦點在標題並顯示範本清單。*mail zzzz* 說沒有符合的設定、可以怎麼做；Escape 清空搜尋框，回到原本的分類；搜尋時點分類或 ×，也會清空。 |
| 按著修飾鍵打開結果時保留搜尋，之後由連結回到那張卡片時不會再標示一次 | — | 在 **Advanced** 往下捲之後開始搜尋，結果從頂端顯示，按 Escape 回到原本捲到的位置。Ctrl 或 ⌘ + 點擊時，頁面、網址與搜尋都不變。選了一個結果、換到別的分類，再由連結回到那張卡片：卡片顯示，但焦點不在它的標題，也不會再閃一次（卡片出現時就開始觀察，因為閃動只有 1.6 秒）。 |
| 觸控平板上，搜尋框留在分類旁的那一欄，觸控範圍 44、留得下要打的字，點一筆結果就打開它 | — | 中文介面、用觸控，在 1024 與 834px 寬：搜尋框高 44px，在分類上方、結果左邊，留給文字至少 100px，清除按鈕與每一筆結果的觸控範圍至少 44，頁面不左右捲動；點 長期記憶 打開 `#/settings/lead` 的首席成員那一列，搜尋清空。 |
| 中文介面用中文詞，以及大家會打的英文詞找到設定，名稱符合的排在前面 | — | 記憶先找到工具庫的 **記憶**（工具 › 工具庫），再來是首席成員的 **長期記憶**（成員 › 首席成員）；更新把 **版本** 排在成員之前；*dark*、管理團隊範本與 *Gmail* 找到 **外觀**、**團隊範本**（團隊）與 **郵件**，點下去打開 `#/settings/apps/mail`；沒有符合時用中文說明。 |

## 安裝 CLI

[`install.spec.ts`](specs/install.spec.ts)：在設定頁 CLI 卡片上按 **安裝**，伺服器的 PATH 最前面是假的 npm（`e2e/fake-cli/fake-npm.cjs`），它照 npm 的全域配置，把 CLI 的假程式放進 Harness Relay 給它的資料夾。Copilot、Cline 與 Grok 設成未安裝（`missingClis`）。測試資料夾裡的 `fake-version/<cli>` 會讓那個 CLI 的假程式在 `--version` 時說出檔案裡的版本，就像較舊的那份一樣。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 找不到的 CLI 裝進專屬的資料夾，再移除 | Copilot | 卡片顯示**未安裝**（Not installed，沒有「找不到」那一行，也沒有官網連結），有 **Install Copilot** 與資料夾（`<data>/clis/copilot`），不顯示會執行的指令。安裝中（`fake-npm/hold`）：**Installing Copilot…**、目前為止 npm 的輸出（第一行是它的指令），以及 **Cancel install**；這時關掉設定頁，裝好後側邊欄的成員一樣會列出 Copilot（旁邊有 **加入成員**）。完成：「Installed by Harness Relay in …」、標題顯示版本且沒有狀態標籤、**執行檔**是裝好的程式、側邊欄列出它，而 npm 收到的是 `install --global --prefix <資料夾> --cache <資料夾>/install-cache/npm … @github/copilot@<驗證過的版本>`，裝完後那個快取（假的 npm 會寫入它）已經不在。**Remove**（確認後）刪掉資料夾，卡片又提供安裝，顯示**未安裝**（執行檔設定改回安裝前的）。 |
| 先前的 Harness Relay 裝的那份，會提議更新到驗證過的版本；更新失敗時保留那份，之後更新成功，再退回去 | Cline | `fake-version/cline` 寫 3.0.1：裝好後標題顯示 v3.0.1，卡片有 **Update to v3.0.76** 與「Cline 3.0.76, the version Harness Relay was checked with, is newer than this copy (3.0.1)」，成員總覽那一列寫「Update to v3.0.76 available」。`fake-npm/fail`：**Update failed** 與 npm 的訊息、「The copy you had is still there, as it was」，仍是 v3.0.1，紀錄還在，也沒有 `<資料夾>.previous`。刪掉版本檔，用 `fake-npm/hold` 按 **Update to v3.0.76**：**Updating Cline…** 與 **Cancel update**，輸出寫著資料夾已移到旁邊；完成後標題是 v3.99.999，沒有更新按鈕也沒有失敗訊息，沒有 `<資料夾>.moving`，被換下的那份留在 `<資料夾>.previous`，npm 每次拿到的都是 `cline@3.0.76`。按 **Roll back to v3.0.1**（旁邊寫著「The Cline you had before, v3.0.1, is kept beside this copy: if this copy gives trouble, Roll back puts it back …」），先問：拒絕時什麼都不改，留著的那份還在；同意（「Roll Cline back to v3.0.1? This copy (v…) is deleted; Update installs it again when you want it.」）後：「Rolled Cline back to v3.0.1」、標題是 v3.0.1、沒有 **Roll back**，又出現 **Update to v3.0.76**，沒有 `<資料夾>.previous`、`<資料夾>.moving` 或 `<資料夾>.rolled-back`，npm 沒有再執行，成員那一列又寫可以更新。 |
| 自己裝的那份太舊而不能執行時可以更新，太舊的不留著供退回 | Cline | `fake-version/cline` 寫 2.0.0（Cline 需要 3.0.0）：裝好後狀態標籤是 **Too old**，卡片有 **Update to v3.0.76** 與「更新會在同一個資料夾換上新版」的說明。刪掉版本檔，按 **Update to v3.0.76**：v3.99.999、**Ready**，沒有更新也沒有 **Roll back**，也沒有 `<資料夾>.previous` 或 `<資料夾>.moving`。 |
| 安裝失敗會說明原因且不留下任何東西；安裝中可以取消 | Cline | `fake-npm/fail`：**Install failed**、「npm install -g --prefix … --allow-scripts=cline cline@3.0.76 failed (exit 1)」、安裝程式的輸出裡有 npm 自己的 404，而且沒有資料夾。用 `fake-npm/hold` 按 **Try again**，再按 **Cancel install**：「Install cancelled; nothing was left behind.」、**Try again**，且沒有資料夾。 |
| 提供官方安裝程式：macOS 與 Linux 上是 bash 腳本，Windows 上是 PowerShell 版，但不顯示它的指令 | Grok | **Install Grok** 與安裝程式會以那個資料夾當家目錄的說明（不按：那是官方在網路上的腳本），不顯示它的指令；`GET /api/clis` 說那是 `curl -fsSL https://x.ai/cli/install.sh \| bash`（Windows 上是 `irm https://x.ai/cli/install.ps1 \| iex`），沒有「找不到」那一行，也沒有官網連結。 |

## 安裝 Git

[`git-install.spec.ts`](specs/git-install.spec.ts) 模擬伺服器的 Git 安裝與狀態回應，確認需要 Git 時會開啟對話框、可以先關閉、安裝後會保留新對話的輸入，無法自動安裝時可查看手動指令並重新檢查，以及關閉對話框後設定頁仍會更新 Git Bash 的狀態。測試可在各平台上執行，使用模擬安裝程式。

## 沙箱需要的元件

[`sandbox-setup.spec.ts`](specs/sandbox-setup.spec.ts)：agent 的沙箱在這台電腦上缺東西時，新對話跳出的對話框，以及**設定 → 進階 → 沙箱**（`sandboxAsk: true`）。每台電腦缺的東西不同，所以伺服器的回答（`GET /api/sandbox-setup` 與安裝）由測試提供（`page.route`）；伺服器那一端由 `test/sandbox-setup.test.ts` 涵蓋。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 新對話詢問是否安裝、強烈建議；按「先不要」就留給設定頁 | — | 對話框 **Installing what the sandboxes need is strongly recommended**：寫著「installing it now is strongly recommended」、給 Claude Code 與開源 agent 的沙箱用的「Linux packages: bubblewrap, socat」、會跳出 pkexec 的密碼視窗、**Install (strongly recommended)**，以及之後可在**設定 → 進階 → 沙箱**安裝。按 **Not now** 會在新對話頁上關掉它；再按新對話、或重新整理，都不再詢問。**Sandboxes** 卡片列出這些套件，附 **Install**。 |
| 從對話框安裝會顯示輸出，接著說沙箱需要的都有了 | — | 按 **Install (strongly recommended)** 會送出 `POST /api/sandbox-setup/install`；對話框接著說「Installed: the sandboxes have everything they need.」，不再列出缺少的東西、也不再說之後可在設定頁安裝，按 **Close** 關掉，重新整理後不再詢問。 |
| 這裡無法安裝的，附上要在終端機執行的指令，沒有安裝按鈕 | — | 沒辦法取得系統管理員權限（`blocked: 'admin'`）：說明這件事，並附「To install it yourself, run this in a terminal:」與 `sudo apt-get install -y bubblewrap socat`，沒有 **Install**。按 Escape 只在這個頁面關掉：重新整理後會再詢問。 |
| 安裝裝好這裡能裝的之後，說剩下的要使用者自己裝 | — | 在**設定 → 進階 → 沙箱**，Node.js 能裝、套件不能（`blocked: 'admin'`）：按 **Install** 送出 `POST /api/sandbox-setup/install`；成功後卡片說「Installed what Harness Relay can install here; the rest, listed here, is yours to install.」，列出套件與它們的指令，不再列出 Node.js，也沒有 **Install**。 |
| 關掉 Ubuntu 自己給 bwrap 的設定檔會先說明，而且放得進窄手機 | — | 在 320px 寬下，一項 AppArmor 需求：Harness Relay 的設定檔，加上要關掉的 Ubuntu 26.04 自己那份（`bwrap-userns-restrict`），這裡無法安裝：對話框寫出兩個檔案、Ubuntu 的會被關掉、之後這裡每個執行 `/usr/bin/bwrap` 的程式都能建立 user namespace，並顯示指令；這一項不超出對話框，頁面也不會左右捲動。 |
| 什麼都不缺時，新對話不詢問 | — | 沒有對話框；**Sandboxes** 卡片寫著「The sandboxes have everything they need on this computer.」 |
| 在開發版 build 中也一樣 | — | 在介面的開發版 build（React 的 StrictMode 會把每個 effect 執行兩次）中，新對話仍會詢問，**設定 → 進階 → 沙箱**也仍列出這些套件並附 **Install**。 |
| Windows 桌面 app 在設定頁引導安裝 WSL2、複製資料並提示重開機後自動套用 | — | 在**設定 → 進階 → 沙箱**，Windows 桌面回報 `missing` 且有原生資料與 worktree：顯示系統管理員權限提示、預設勾選的複製資料勾選框與 worktree 提醒；按 **Install WSL and use WSL2** 送出 `POST /api/sandbox-setup/wsl`（`{ migrateData: true }`），並切換為需要重新啟動電腦、重開後自動套用 WSL2 的提示。 |
| Windows 桌面 app 在 320px 窄螢幕的新對話對話框引導更新 WSL2，且尊重取消勾選複製資料 | — | 在 320px 寬下，Windows 桌面回報 `old`：新對話打開 WSL2 設定對話框且頁面不橫向捲動；取消勾選複製資料並按 **Update WSL and use WSL2**，送出 `POST /api/sandbox-setup/wsl`（`{ migrateData: false }`）。 |
| Windows 桌面 app 在 320px 窄螢幕的設定頁可從等待重開機手動重試並顯示真實的虛擬化錯誤 | — | 在 320px 寬下的**設定 → 進階 → 沙箱**，`reboot-required` 狀態（含已排定的資料複製）顯示 **Already restarted? Check and apply WSL2 now** 且頁面不橫向捲動；點擊後送出 `POST /api/sandbox-setup/wsl`（`{ migrateData: true }`），清除重開機提示並顯示真實的 `virtualization` 錯誤。 |

## 在 Windows 上是腳本的 CLI

[`windows.spec.ts`](specs/windows.spec.ts)：只在 Windows 上執行。在其他地方，以及 Windows 上預設的情況，假 CLI 都是在 PATH 上找到的程式。這裡則像使用者一樣在設定中，把每個 CLI 的執行檔路徑設成它在 Windows 上安裝後的那種啟動器；Harness Relay 會把它當成它所執行的程式來啟動（`src/server/winLaunch.ts`），從不透過 `cmd.exe`。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 透過 Muse Code 自己的啟動器啟動，找得到它與它的版本，並且會回答 | Muse Code | 同上，透過 `muse.cmd`（它的腳本會執行 `.muse-version` 指定的 `muse-bin-<版本>.exe`），Harness Relay 直接把它當成那個執行檔啟動。 |
| 透過 npm 給 Node 腳本的 shim 啟動，找得到它與它的版本，並且會回答 | Cline、Pi | 同上，透過 npm 給 Node 腳本的 `.cmd` shim。 |
| 透過 npm 給程式的 shim 啟動，找得到它與它的版本，並且會回答 | OpenCode | 同上，透過 npm 給程式的 `.cmd` shim。 |

## 帳號

[`accounts.spec.ts`](specs/accounts.spec.ts)：**設定 → 成員 → 各 CLI 的卡片 → 新增帳號**，針對有自己登入的六個 CLI（開源 agent 沒有帳號：它們使用模型來源）。Antigravity 與 Muse Code 新增的帳號只能用 API key 登入，由這些測試給它們。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 新增的帳號有自己的資料夾，設定使用它的成員在那裡執行 | 有登入的各一 | 帳號放在 `<資料>/accounts/<cli>-<id>`，卡片上顯示這個資料夾，並在那裡登入（Antigravity 與 Muse Code 用給它的 key：「Using an API key」；Copilot 的登入狀態在這次詢問自己的家目錄中詢問，放在資料資料夾的 `tmp` 裡，帶著帳號登入狀態的副本）；使用它的成員以這個家目錄執行（`CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`GROK_HOME`、裡面 Antigravity 的 `.gemini`、Copilot 這次執行自己的家目錄，它的 session 連到那個資料夾、裡面 Muse Code 的資料資料夾 `data/muse`，它的設定資料夾則是那個回合自己的），使用預設帳號的成員則用預設的。 |
| 每個帳號各自登入與登出 | Claude Code | **登出**只在新增帳號的家目錄執行 `auth logout`；**登入**走 CLI 自己的流程（一個連結，再貼上代碼），等待時狀態旁有 app 的載入標示（旋轉的標誌），之後顯示這個帳號已登入，載入標示消失。 |
| 登出新增的帳號，只會登出那個帳號 | Codex、Grok、Copilot | `logout`（Copilot 的透過 ACP）只在那個帳號的資料夾執行；它的卡片顯示**未登入**，預設帳號仍然登入。 |
| 金鑰儲存區關閉時，帳號的 API key 加密存在資料庫、遮蔽顯示，並只交給它的 CLI | Claude Code、Grok、Antigravity、Copilot、Muse Code | API key 欄位說明金鑰存在哪裡（加密存在資料庫；只能用 key 登入的帳號，欄位一開始就展開）；儲存後顯示遮蔽的值與「Using an API key」，`/api/settings` 裡從沒有它，`relay.db` 和它的 WAL 裡也沒有它的原文，資料夾裡則有金鑰檔 `secrets.key`；那個帳號的執行拿到它（`ANTHROPIC_API_KEY`、`XAI_API_KEY`、`GEMINI_API_KEY`、`COPILOT_GITHUB_TOKEN`、`META_API_KEY`），不在任何參數裡，預設帳號的執行則沒有。 |
| 帳號的 API key 用 Codex 自己的登入讓那個帳號登入 | Codex | Codex 不從環境變數拿 key：key 經由 stdin 交給只在那個帳號資料夾執行的 `codex login --with-api-key`，Harness Relay 不保存它，只有那個帳號的執行拿得到。 |
| 啟動 Harness Relay 時帶的 API key 只屬於預設帳號 | 有登入的各一 | 伺服器自己環境中的 key（`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`、`XAI_API_KEY`、`GEMINI_API_KEY`、`COPILOT_GITHUB_TOKEN`、`META_API_KEY`）會交給預設帳號的回合，不會交給新增的帳號（Antigravity 與 Muse Code 新增的帳號用自己的 key）。 |
| 移除新增的帳號會登出它並刪除它的資料夾，它的成員與首席 agent 改用預設帳號 | 有登入的各一 | 確認時列出資料夾。移除請求成功後，檢查 CLI 已在該資料夾登出（只能用 key 登入的帳號除外），且資料夾與其中的 session 都已刪除。首席 agent 回到預設帳號；成員的下一回合在預設的家目錄、以新的 session 執行。 |
| 在 CLI 狀態的回答還在路上時新增帳號，保留較新回答的狀態 | Claude Code | 頁面的下一個狀態回答被擋到帳號新增之後（`page.route`）：這個較舊、沒有該帳號的回答最後才到時，帳號的狀態仍是**已登入**，不會變回「檢查中…」。 |
| 在 Harness Relay 以外登出的 CLI，重新打開設定時會顯示出來 | Claude Code | 在它的家目錄登出（就像在終端機執行 `claude auth logout`），而伺服器的快取仍說已登入。重新打開時，設定再檢查一次，app 則拿到快取的回答，這個回答被擋到（`page.route`）設定自己的回答之後：最後才到也不會勝出，狀態顯示**未登入**。 |
| 有對話正在執行時不能移除帳號 | Claude Code | 回答慢慢進行時，**移除**說有對話正在執行，什麼都不變；停止對話後就能移除。 |
| 同時支援瀏覽器與裝置碼登入的雲端 agent，將瀏覽器登入排在第一個、裝置碼排在第二個 | Codex、Grok、Claude Code | 在**設定 → 成員**中，Codex 第一個（預設勾選）為 *ChatGPT browser sign-in*（繁中 *ChatGPT 瀏覽器登入*），第二個為 *ChatGPT device code*（繁中 *ChatGPT 裝置碼*）；Grok 第一個（預設勾選）為 *xAI browser sign-in*（繁中 *xAI 瀏覽器登入*），第二個為 *xAI device code*（繁中 *xAI 裝置碼*）；Claude 維持原本順序。直接按**登入**會執行 `codex login`／`grok login --oauth`，改選第二項則執行 `--device-auth` 並顯示裝置碼；同時驗證 `320px` 窄螢幕無橫向溢位。 |

## 伺服器環境變數裡的金鑰

[`agent-env.spec.ts`](specs/agent-env.spec.ts)：啟動 Harness Relay 的環境裡別家模型供應商的金鑰，只會傳給那家自己的 CLI；**設定 → 成員**裡每個需要登入的 CLI 卡片各自放著 **環境變數** 折疊區（不再放在「進階」），並可直接設定該成員的預設單輪上限（例如 Claude Code 的「每一輪的費用上限（美元）」）。伺服器啟動時帶著 `HF_TOKEN` 與 `MISTRAL_API_KEY`，它們不屬於任何 CLI。

| 情境 | CLI | 檢查什麼 |
| --- | --- | --- |
| 新對話說一次每個已安裝的 CLI 拿不到哪些金鑰，只列名稱，並帶到它的卡片 | Claude Code、Codex、Grok | 設定 `envNotice: true` 時，新對話會開一個提示，為每個已安裝的 CLI 列出它拿不到的金鑰（沒有未安裝的 CLI，也沒有值）；**開啟設定** 關掉提示並打開**設定 → 成員 → Claude Code**（`#/settings/claude`，進階不再有 `#settings-env` 卡片），該卡片的折疊區寫著 *Environment variables (2 keys not given)*。再開新對話、重新載入後，都不再出現。 |
| 從 CLI 的卡片傳過去的金鑰，只有那個 CLI 的執行拿得到 | Claude Code、Grok | fake 會說每個變數有沒有設定（`e2e:env`）：一開始兩個都沒有。在**設定 → 成員 → Claude Code → 環境變數**裡，按 `HF_TOKEN` 旁的 **傳給它**，它就移到要傳過去的清單（摘要改成 *Environment variables (1 key not given)*），不是名稱的輸入在送出前就被頁面擋下，打進去的名稱（前後有空白）按 Enter 就加入並清空輸入框，再按 **×** 拿掉；伺服器只為 Claude Code 保存這份清單。在同一個對話裡，Claude Code 的下一次執行拿到 `HF_TOKEN`，仍然沒有 `MISTRAL_API_KEY`，Grok 則兩個都沒有。 |
| 成員每一輪的費用上限（美元）可直接設在成員設定，並在團隊設定顯示為預設值 | Claude Code | 在**設定 → 成員 → Claude Code**裡展開 **Cost limit per turn (US$)**，超出範圍的 `0` 會被拒絕並停用儲存，儲存 `2.5` 後摘要顯示 *Cost limit per turn (US$) ($2.5)* 並寫入 `/api/settings`；在對話的**團隊設定**中該成員顯示 *Default ($2.5)*，且**軟預算上限**位於**進階設定**正上方（未收在裡面）；清空後可還原為不設上限。 |

## 方案用量

[`usage.spec.ts`](specs/usage.spec.ts)：**設定 → 成員 → 每個 CLI 的卡片 → 帳號的方案用量**，涵蓋有自己登入的六個 CLI。每個替身都像它的 CLI 一樣不送 prompt 回報方案用量（Claude Code 的 `get_usage`、Codex 的 `account/rateLimits/read`、Grok 的 `_x.ai/billing`、`muse usage --json`、Copilot headless 伺服器的 `account.getQuota`、Antigravity 在 print 模式的 `/usage` 與 `/credits`）：預設的登入（e2e@example.com）已用 42%，其他帳號 7%，並記下每次詢問與它的家目錄。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 預設帳號顯示方案還剩多少，或它的 CLI 為什麼不說 | 每個有登入的 | Claude Code、Codex、Grok、Antigravity、Copilot 與 Muse Code：方案（Muse Code 沒有）、第一個額度的名稱（「5-hour limit」、「Weekly limit」、「5-hour limit · Gemini 3.1 Pro」、「Monthly limit · Premium requests」、「Allowance」）、「58% left · 42% used · resets …」（Copilot：「126 of 300 requests used」）與停在 42 的 meter，在預設帳號的家目錄只問一次（Copilot 在詢問專用的家目錄）。都沒有錯誤。 |
| 每個帳號顯示自己方案的用量，在它自己的資料夾詢問，「重新查詢」會再問一次 | Claude Code | 以另一個地址登入的新帳號在區塊捲到畫面上後顯示「93% left · 7% used」與它的每週額度，旁邊是預設帳號的 58%，各在自己的家目錄詢問；它的「重新查詢」（以帳號命名）只會再問那個帳號的 CLI 一次，不問預設帳號的。 |
| 用 API key 的帳號說明它沒有方案額度，未登入的帳號不顯示用量 | Claude Code | 有自己金鑰的帳號（它的 `get_usage` 回答 `rate_limits_available: false`）說明它用 API key 執行、沒有額度；未登入的帳號沒有用量區塊。 |

## 各 CLI 自己載入的內容，以及 Grok 的信任

[`native.spec.ts`](specs/native.spec.ts)：帳號框中的**這個 CLI 自己載入的 skill、MCP、hook 與記憶等 → 查詢**、它的 **Subagent 與 workflow** 框，以及 Grok 對專案的信任。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 它自己的 skill 會列出，設為不載入的在下一次執行時不會載入 | Claude Code、Codex | CLI 家目錄中的 skill 會列出（Codex 的附上檔案），並在回合中載入；勾選後**查詢**標示它不載入，下一回合一個都不載入（Claude Code 的 `skillOverrides`、Codex 的 `skills.config`）。在 **Mods** 勾選 Claude Code 的內建 mod，下一回合就不載入。取消勾選後，下一回合會重新載入。 |
| Grok 卡片顯示資料夾的信任狀態；信任後載入專案的 skill，設為不載入則影響下一次執行 | Grok | 未信任時卡片會標示，也沒有列出 skill；**信任這個資料夾**會寫入 `$GROK_HOME/trusted_folders.toml`，專案的 skill 隨之出現；**全部不載入**會影響下一回合（`GROK_CLAUDE_SKILLS_ENABLED=false`），它在信任下執行且不載入任何 skill。 |
| 團隊有 Grok 成員時會說明 Grok 不信任這個資料夾，在那裡信任它就會記錄下來 | Grok | 從團隊卡片信任後記錄下來，Grok 的回合在信任下執行。 |
| 使用者拒絕時，團隊不信任資料夾就開始 | Grok | 什麼都沒記錄，**確認團隊**仍會開始，Grok 的回合在未信任下執行。 |
| 預設 subagent 開啟、workflow 關閉；切換後重新載入仍保留，也用在下一次執行；其他 CLI 的框說明它有什麼 | Claude Code（以及 Codex 與 Antigravity 的框） | 一回合在有 subagent、沒有 workflow 下執行；**Subagent 與 workflow**：關掉 subagent、打開 workflow 與 **Ultracode**（workflow 打開前 Ultracode 不能勾，關掉 workflow 時一起關掉），重新載入後仍保留，下一回合帶著拒絕 `Agent` 的規則、沒有 `CLAUDE_CODE_DISABLE_WORKFLOWS`、並有 `"ultracode": true`。Codex 的框有 subagent 開關，並說明完全存取以外一律關閉，沒有 workflow 開關；Antigravity 的沒有開關，並說明原因。 |
| 首席成員自己的代理設定只讓它自己的執行不載入某個 skill，團隊成員照常，且 320px 畫面放得下 | Claude Code | **設定 → 成員 → 首席成員 → 自訂代理設定**是收合的一列，勾選**只針對首席成員自訂代理設定（不影響團隊成員）**前寫著沿用 Claude Code 帳號的設定；勾選後按**查詢**列出 CLI 的 skill，勾選它再按**重新查詢**就標出「不載入」，320px 寬不左右捲動，按卡片唯一的**儲存**後重新載入仍保留，Claude Code 自己的成員卡片什麼都沒有不載入。自動組隊的對話裡，首席成員組隊的回合沒有載入這個 skill（`skills: []`），它挑的同一帳號的 Claude Code 成員仍照常載入。取消勾選並儲存後，重新載入時這一列又沿用帳號的設定。 |

## 成員的工作紀錄與 AgentsView

[`sessions.spec.ts`](specs/sessions.spec.ts)：**設定 → 進階 → 成員的工作紀錄**。AgentsView 由 spec 裡一個在 127.0.0.1 上的 HTTP 伺服器代替。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 在設定中選的資料夾就是各 CLI 存放 session 的地方 | 兩個團隊 | 資料夾存下（只有擁有者能存取，Windows 上不檢查），每個 CLI 的 session 都在 `<資料夾>/<cli>/`（開源 agent 的在那裡它成員的狀態中），平常的家目錄裡沒有任何東西。 |
| 資料夾改變後，每位成員帶著到目前為止的對話在那裡開始新的 session | 兩個團隊 | 下一個 prompt 帶著整段對話，新的 session 在新的資料夾，舊的留在原處。 |
| Harness Relay 自己的資料夾或預設工作目錄裡的資料夾會被拒絕 | — | 兩種拒絕都會顯示，不建立任何東西，設定維持空白。 |
| 有對話正在執行時不能改資料夾 | Claude Code | 回答慢慢進行時，儲存會說有對話正在執行；停止後就能儲存。 |
| 每個回合之後與重新命名時，對話會送到 AgentsView，成員的 session 列在它底下 | Claude Code、Codex | 上傳帶著 AgentsView 自己的 `Origin`，以及它認得的 session 的專案與電腦；紀錄包含問題、兩則回答與標題；每位成員的 session 都連到它底下；重新命名會送出新標題。 |
| 開源成員的 session 是 Harness Relay 記下的，在討論串之後送出並放在它底下 | Codex、Goose | 這個 session（id 由對話與成員的 id 推出）在討論串之後送出，與它同一個專案與電腦；內容有成員聽到的話、它的思考、它的工具呼叫、呼叫的結果與它的回答，名稱是成員、它的 CLI 與對話的標題；它連到討論串底下，Goose 自己的 session id 從不送出。 |
| Copilot 與 Muse Code 自己的 session 依 AgentsView 的命名放在討論串底下，不替它們記下 session | Copilot、Muse Code | 每個成員自己的 session 以它的 CLI 給的 id 查詢並連到討論串底下，分別是 `copilot:<id>` 與 `muse:<id>`；只上傳討論串（兩個回覆與標題），不送出也不連結任何成員記下的 session。 |
| 其他位置的網址會被拒絕；更新失敗時設定會說明原因，對話照常進行 | Claude Code | 不在這台電腦上的網址會被拒絕並說明原因，設定維持空白；AgentsView 回應 503 時，回答沒有錯誤，卡片說明上次更新失敗與原因。 |

## 回報問題

[`report.spec.ts`](specs/report.spec.ts)：側邊欄的**回報問題**，打開**告訴我們哪裡不順**。郵件的連結在頁面中攔下（`window.open`、剪貼簿與被取消的 `mailto:` 導覽），所以不會開啟任何東西，也不會連上網路。讀取郵件連結的四個測試，在沒有 Navigation API 的瀏覽器中跳過。

| 情境 | 檢查的內容 |
| --- | --- |
| 郵件的連結帶著描述、版本與系統資訊 | 沒有描述前不能按**寄出回報**，焦點一開始在回報類型；資訊與 `/api/about`、瀏覽器、各 CLI 的版本與語言一致，沒有暫存路徑；`mailto:` 連結有收件地址、取自第一行的主旨與內文；Gmail 連結也一樣；**複製內容**會複製整封郵件；送出後再打開時是空的。 |
| 送出前關掉的回報會保留，選的類型與主旨會放進郵件 | 類型、主旨與描述在按 Escape 後仍在，郵件寫著 `[Harness Relay] Idea: <主旨>` 與 `Type: Idea`。 |
| 在手機上，寄出的方式固定在對話框底部，其餘內容從它下面捲過，寄出後的結果也顯示在那裡 | 在 390×640 下對話框是從畫面底部滑出的面板，和畫面一樣寬，高度不超過畫面的 90%；內容會捲動，底部（**用 Gmail 寄**、**複製內容**、**取消**、**寄出回報**）固定在對話框底部，**寄出回報**在畫面中，蓋住從下面捲過的內容，捲到頂端、一半與最後都一樣；從頂端寄出時內容不會移動，底部會說郵件程式已打開；標題列的**關閉**也一直在畫面中。 |
| 觸控時，關閉是每個面板都一樣的小按鈕，有手指大小的觸控範圍；回報與星星對話框的按鈕都排成一行（英文與中文各一個測試） | 在 320、360 與 412px 寬、以觸控操作：**沒有郵件程式？**、**用 Gmail 寄**與**複製內容**排成一行，沒有被截斷（底部窄時**複製內容**只留圖示，名稱仍在）；**給 Harness Relay 一顆星星**是從底部滑出的面板，**稍後再說**與**到 GitHub 按星星**排成一行；兩個對話框的**關閉**都不到 30px 高，和每個面板的一樣，有 44px 的觸控範圍（它的 `::after`），點它上方 10px 也點得到，對話框隨即關閉。 |
| 太長而放不進郵件連結的回報放到剪貼簿，郵件請你貼上 | `mailto:` 連結維持在上限內並請你貼上回報，回報已在剪貼簿裡；Gmail 連結仍帶著全部內容。 |
| 加入的截圖要先上傳或移除，郵件才能送出 | 文字檔會被拒絕並說明原因；PNG 顯示縮圖，兩個送出按鈕都暫停，直到移除它。 |
| 無法上傳的截圖會說明原因，回報不帶截圖送出 | 假的 `gh` 未登入時，**上傳截圖**顯示和分享對話框一樣的說明（**登入 GitHub**、終端機的指令、再上傳一次），以及改用郵件附上截圖的方法，移除截圖後就能送出。 |
| 從回報視窗登入 gh，再自動上傳截圖 | 在那裡按**登入 GitHub** 會顯示 GitHub 的代碼；核准後說明消失，視窗會自己再上傳一次，而且只有一次（假的 `gh` 停在上傳本身，因為那需要 git）。 |

## 語音輸入的安裝

[`voice.spec.ts`](specs/voice.spec.ts)：安裝進行中的**設定 → 進階 → 語音輸入**。真正的安裝要下載引擎與模型，測試無法離線做到，所以頁面拿到的是伺服器自己對 `GET /api/voice` 的回答，再加上一個安裝。

| 情境 | 檢查的內容 |
| --- | --- |
| 新對話與新自動任務的附件和麥克風按鈕保持原位（各一個測試） | 在桌面和手機寬度下，量測選取多個檔案（從迴紋針的選單選 **檔案…**）前後、錄音中、取消後、轉寫中與移除附件後兩個按鈕的位置及大小。另外檢查常用 App 排在最前面，後面依序是附件與麥克風按鈕：三個同樣大小、沒有外框的圖示，圖示在按鈕內水平垂直置中，常用 App 以提示文字標示名稱。 |
| 離開新對話後才取得麥克風權限 | 開啟首席設定後才允許使用合成麥克風，音軌會立即關閉。 |
| 安裝的步驟排成一列，向螢幕閱讀器說明狀態，下載顯示在進度條上 | 步驟排成一列、目前的步驟標為 `aria-current`、下載百分比與進度條的填色；安裝狀態旁有 app 的載入標示，新對話、新自動任務和聊天輸入列的麥克風右上角都有 12px 的安裝標示。 |
| 安裝失敗時說明停在哪一步 | 停下的步驟顯示為失敗。 |

## 整理會議筆記與上傳逐字稿

[`meetings.spec.ts`](specs/meetings.spec.ts)：在團隊對話裡按**結束並整理**，以及透過**匯入逐字稿**上傳 `.vtt`／`.srt` 檔案（含不支援格式拒絕、關閉放棄確認與手機觸控目標檢查）；不錄音（測試沒有麥克風或螢幕可以擷取）。

| 情境 | 檢查的內容 |
| --- | --- |
| 由誰整理、摘要格式卡片與選填的其他整理需求，預設選自動偵測，在窄手機上照預設送出（中文，320px） | 兩組單選卡片，以標題命名（由誰整理、摘要格式），摘要格式下方放選填輸入欄（其他整理需求（選填））：選的是整個團隊與自動偵測，格式依序是自動偵測、一頁摘要、決策紀錄、客戶跟進，自動偵測的卡片說明由成員決定；每張卡片與輸入欄都在對話框內，畫面不會左右捲動；按**開始整理**送出 `{ runner: 'team', template: 'auto' }`，對話框關閉。 |
| 填寫其他整理需求時會一起送出，關閉前會確認放棄未送出內容（中文） | 在**其他整理需求（選填）**輸入文字後按關閉，會先詢問是否放棄；選**繼續編輯**會保留內容，確認**放棄**重開後清空，純空白不觸發確認且送出時略過，按**開始整理**送出 `{ runner: 'team', template: 'auto', instructions: '最後用簡報呈現' }`。 |
| 選了首席成員、另一種格式並填寫整理需求就照選的送出（英文） | 點標題選 **Lead member (fast)**、點卡片上那一行說明選決策紀錄，並在 **Additional instructions (optional)** 輸入前後有空白的文字；按 **Summarize now** 送出 `{ runner: 'lead', template: 'decisions', instructions: 'Present as slides at the end' }`。 |
| 結束並整理的手機觸控目標高度（Pixel 7） | 選填的整理需求輸入欄在觸控裝置上高度至少 44px，不超出對話框、沒有左右捲動。 |
| 上傳 VTT 檔、拒絕不支援格式、320px 版面與匯入段落（中文，320px） | 選取不支援的 `.pdf` 會在對話框內顯示錯誤提示並保持停用送出；選取 `.vtt` 檔後清除錯誤、顯示檔名與讀取段落數並填入文字框，320px 無左右捲動；按「清除」清空，再上傳並送出後段落出現在會議筆記面板。 |
| 上傳 SRT 檔、關閉前放棄確認與匯入段落（英文） | 選取 `.srt` 檔後載入段落且按鈕切為 **Replace file**；直接關閉會跳出放棄確認並在重開後重置文字框；編輯文字框後改顯示即時編輯段落數；二進位檔與超過 512 KB 檔案會顯示內嵌錯誤；匯入後段落顯示在會議面板；從面板 `⋯` 選單重開對話框可拒絕多檔拖放，並驗證單檔拖放高亮與匯入。 |
| 逐字稿上傳按鈕的手機觸控目標高度（Pixel 7） | `.meeting-import-dropzone` 內的 **Choose file**、**Replace file** 與 **Clear** 按鈕高度皆至少 44px，不超出對話框、沒有左右捲動。 |

## 成員卡通角色圖案

[`avatars.spec.ts`](specs/avatars.spec.ts)：成員原創卡通角色圖案、依當下角色名稱與職責套用的合身著裝、點擊頭像或角色名稱開啟的動畫角色名片、繁體中文外觀下的中文角色名稱、**設定 → 成員 → 可用的成員**最上方開關，以及手機、平板與桌面寬度的版面檢查。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 角色著裝圖案、點擊頭像或名稱開名片，以及設定頁開關 | Claude Code、Codex、Grok | 團隊簡介卡片與成員回覆顯示對應角色的著裝圖案（`architect`、`builder`、`reviewer`）；點擊回覆頭像或角色名稱皆會開啟 `.member-profile-dialog` 顯示動態角色、名稱與身份說明；在**設定 → 成員 → 可用的成員**最上方關閉開關並儲存後，對話退回經典首字母圓形頭像且名稱不再可點擊，重新開啟即恢復。 |
| 外觀語言為 `zh-TW` 時使用繁體中文角色名稱 | Claude Code、Codex、Grok | 在 `lang: 'zh-TW'` 下，內建範本回傳繁體中文角色名稱（`架構師`、`實作者`、`審查者`），對話成員依角色換裝，角色名片顯示中文名稱、著裝標籤（`架構規劃裝`）與物種名稱（`暖焰靈狐`）。 |
| 在 320px、375px、768px 與 1280px 下的響應式版面 | Claude Code、Codex、Grok | 在 `320×640`、`375×812`、`768×1024` 與 `1280×800` 下，顯示角色圖案的對話沒有橫向溢位，開啟後的 `.member-profile-dialog` 也完整落在視窗範圍內。 |
| 頭像固定於名稱旁、點擊不捲動畫面與名片標籤垂直置中 | Claude Code、Codex | 在多行回覆中 `.msg-avatar-btn` 固定貼齊左上 `.msg-head`（高度 `≤ 36px`、與標題頂端差距 `≤ 8px`），點擊頭像開關名片不會造成 `.messages` 的 `scrollTop` 跳動，且 `.member-profile-badges` 內所有標籤皆為 `inline-flex` 垂直置中且等高。 |
| 各視窗寬度下僅角色定位內容垂直捲動 | Claude Code、Codex | 在 `320×640`、`375×812`、`667×375`（橫向手機）、`768×1024` 與 `1280×800` 下以多段長角色說明開啟角色名片時，`.relay-dialog-body` 維持 `overflow-y: hidden` 不捲動，僅 `.member-profile-role-body` 保持可視高度（`≥ 40px`）並允許垂直捲動（`scrollTop > 0`），標題列、角色立繪、標籤列與角色定位標題位置固定不變。 |
| 分享頁點擊角色名稱、頭像與標題列膠囊開啟零腳本名片 | Claude Code、Codex | 在零腳本沙箱 `#share-frame` 檢視分享對話時，點擊成員角色名稱、回覆頭像或標題列成員膠囊皆會開啟 `.share-member-profile:target`，顯示保留透明度的 `data:image/webp` 角色圖檔、標籤與固定頂部＋僅 `.member-profile-role-body` 垂直捲動的版面（涵蓋 `320×640`、`375×812`、`667×375`、`768×1024` 與 `1280×800`）；點關閉或遮罩皆無條件驗證不跳動捲動位置；於設定關閉成員卡通角色後分享則不產出任何名片對話框與連結。 |

## Agent 虛擬辦公室

[`virtual-office.spec.ts`](specs/virtual-office.spec.ts)：2.5D 手繪等距 Agent 虛擬辦公室（`#/office`）、三大區子空間（`#/office/wing/{projects,groups,standalone}`）、專案子空間（`#/office/project/:id` 與專案看板「辦公室」分頁）、群組子空間（`#/office/group/:id`）與單一對話工作室（`#/office/chat/:id` 與對話頁內嵌即時工作室條）、點擊角色開啟 `.member-profile-dialog`、附底線標題連結、單行橫向捲動麵包屑、窄螢幕底部可拖拉面板、320px–1280px 深淺色零橫向溢位檢查，以及 328 間對話室多樓層預覽／每層最多 50 間切換與桌機／手機效能驗證。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 統一總部、大區／專案／群組／對話子空間、對話與看板內嵌、底部面板拖拉、麵包屑捲動與響應式版面 | Claude Code、Codex、Grok | 在對話頁開啟內嵌即時虛擬辦公室（`⋯ → 辦公室`）並點擊角色開啟 `.member-profile-dialog`；建立專案、群組與獨立對話後進入全部空間（`#/office`）驗證三個常駐大區與 3 間對話室；點擊畫布大區膠囊進入 `#/office/wing/*`；點擊房間名牌開啟 `.vo-inspector` 並聚焦至單一對話子空間；驗證專案與對話頁附底線標題連結點擊後直接跳轉至 `#/task/:id` 與 `#/c/:id` 且控制列無重複按鈕；驗證專案看板的「辦公室」分頁、`768×560` 下底部面板不裁切且可拖拉／鍵盤調整高度與雙擊重設、`390px`／`320px` 長麵包屑可實際橫向捲動、未自動重試的失敗回覆（`reply-error`）會顯示於「需要你處理」，並於 `1280×800`、`820×1024`、`390×844`、`360×780` 與 `320×640` 的深淺色主題檢查零橫向溢位。 |
| 手機觸控標題列對齊、等高下拉選單與篩選器及 ≥ 44px 觸控目標（`en` 與 `zh-TW`） | Claude Code | 在觸控模式（`hasTouch: true, isMobile: true`）於 `zh-TW` 深色與 `en` 淺色下的 `412×915`、`390×844`、`360×780` 與 `320×640`，驗證 `#/office` 不顯示多餘根麵包屑、標題旁圖示與 `.menu-button` 保持避讓、帶明確下拉箭頭的「全部空間／All spaces」與「全部｜工作中｜需要你處理」維持等高且垂直置中、觸控目標 ≥ 44px 且零橫向溢位。 |
| 328 間對話室多樓層建築總覽、每層 ≤ 50 間切換、平移／滾輪縮放與視窗裁切（桌機） | Claude Code | 以 328 間對話室（10 專案、12 群組、獨立對話、19 間需要你處理）攔截 `GET /api/office` 於 `1280×800` 驗證 `#/office` 先開啟 7 層輕量整棟樓層預覽（`.vo-tower-slab` 與 `.vo-floor-card`，零預載 `.vo-room-group`、零橫向溢位），點擊 2.5D 塔樓 `1F` 進入 50 間對話室與中央茶水休憩區並驗證 SVG 節點與動畫數受控，實際執行滑鼠拖曳平移與滾輪縮放確認 LOD 升級至 `full` 且視窗裁切生效（`< 50` 間渲染），切換至 `7F`（28 間）與回到全棟樓層，以及篩選「需要你處理」（19 間 ≤ 50）直接略過多樓層總覽。 |
| 328 間對話室手機觸控多樓層預覽、`overview` 細節分層、雙指捏合縮放與 ≥ 44px 觸控目標 | Claude Code | 在觸控模式（`hasTouch: true, isMobile: true`）涵蓋 `820×1024`、`390×844` 與 `320×640` 驗證快速選層列與電梯樓層列零橫向溢位且觸控高 ≥ 44px，確認 `1F` 以 `data-lod="overview"` 渲染（SVG 節點 `< 1500`、`0` 張 `<image>`、動畫數 `<= 10`），並實際派發雙指捏合縮放手勢驗證放大、LOD 升級、視窗裁切生效（`< 50` 間渲染）、手勢結束後無殘留互動狀態，以及觸控右滑不會開啟側邊欄（僅能點擊左上角 `.menu-button` 開啟）。 |
| 觸控任意方向自由拖曳移動視野、冒泡 `lostpointercapture` 防護、雙指縮放銜接單指拖曳、輕點保留與內嵌側邊欄防護 | Claude Code | 在觸控模式（`hasTouch: true, isMobile: true`）驗證 `.vo-stage-viewport` 與 `.vo-svg` 直接具備 `touch-action: none` 與 `data-touch-canvas="true"`，從 `.vo-room-floor-hit`、`.vo-room-plate`、`.vo-agent-node`、`.vo-nameplate-node`、`.vo-zone-label-group` 與 `.vo-macro-banner-btn` 起手往四個對角方向拖曳並模擬子元素冒泡 `lostpointercapture` 與尾隨 `click`/`dblclick`（另涵蓋 viewport 自身 `lostpointercapture`、`pointercancel`、`window` `blur`、重複 `pointerId` 復原、拖曳後立即輕點，以及 Chromium 硬體層級 CDP `Input.dispatchTouchEvent` 單指自由平移與雙指縮放銜接單指平移），確認視野平順移動且不誤觸選取／導覽／殘留互動狀態，輕點仍能開啟 `.vo-inspector` 與 `.member-profile-dialog`，並確認在專案看板「辦公室」分頁與對話頁內嵌虛擬辦公室中向右拖曳皆可平順平移且不會觸發行動版側邊欄。 |

## 使用導覽與主題

[`appearance.spec.ts`](specs/appearance.spec.ts)：像第一次造訪時的導覽（`tour: true`），以及**設定 → 外觀**。

| 情境 | 檢查的內容 |
| --- | --- |
| 第一次造訪時首頁提供第一個問題與導覽，導覽打開在第一個主題，顯示過的主題打勾，之後不會自己打開 | 導覽不會自己打開：首頁提供**試問一題**（Try a question，到新對話）與**看導覽**（Take the tour），按下後開在**認識 Harness Relay**（已打勾），顯示**已看 1 / 11**，該主題標為 `aria-current`；**下一個**、從清單點選主題與方向鍵都能切換，顯示過的主題都打勾；最後一個主題的按鈕是**完成**而不是**下一個**，按下後關閉；重新載入後不再打開，首頁改問剩下的六個主題。 |
| 首頁詢問剩下的主題：看看會打開其中第一個，不用了就不再問 | 看完第一個主題就關掉時，同一頁不會詢問；重新載入後首頁問剩下的十個主題，在新對話頁不顯示，回到首頁又出現；**看看**打開導覽，停在第一個還沒看的主題，第一個已打勾；按 Escape 並重新載入後再問一次（剩九個），**不用了**讓問題消失，重新載入後也不再出現；設定頁右上角的**使用導覽**按鈕會帶著打勾紀錄打開，停在第一個還沒看的主題。 |
| 看完舊版導覽的瀏覽器，可以閱讀新主題並查看哪些舊主題有更新 | 看完版本 20 的瀏覽器會看到十一個未讀主題。按**看看**會打開**準備一位成員**，版本 20 就有的其餘五個未讀主題會標示**有更新**。看完版本 47 的瀏覽器會看到十個未讀主題：按**看看**會打開**準備一位成員**，它現在說明首席成員會保存長期記憶、主動提議探索的主題、有自己的代理設定，以及用「搜尋設定」找任何一項設定；介紹開始對話（含在團隊設定調低成員權限為唯讀）、操作檔案、從回覆分享、自動任務（含軟預算上限）與常用 App 的主題有更新；**專案**、**電腦**、**實驗室**與**客製化設定**對它是新主題（都沒有標示**有更新**），**實驗室**只介紹 CodeAct 和 RLM（不再有長期記憶），**專案**說明用**新專案**或**轉成專案**建立專案，並介紹唯讀對話釐清需求、整理完整規格、審核規劃假設以及追蹤已驗證卡片與預算，按**開啟執行上限與環境參數**會進入它的卡片。看完這十個主題後首頁就不再提醒。每個主題都看過、但在「團隊工作時」介紹背景工作之前看過它的瀏覽器，只會被問到這一個有更新的主題：按**看看**會打開它，它現在介紹背景工作；看過之後首頁就不再提醒，它的**開啟背景工作設定**會打開工具庫的**背景工作**那一列，已展開、焦點在它的標題。 |
| 主題的按鈕會帶你到它說的地方，並關閉導覽 | **開始新對話**關閉導覽並打開新對話（`#/new`）；**在其他裝置打開**關閉導覽並打開**設定 → 通知 → 在其他裝置打開**，捲動到看得見的位置；電腦主題的 **Install Cua** 關閉導覽並打開設定中的 **Computer (Cua)** 那一列（`#/settings/apps/computer`），已展開、焦點在它的標題、它自己的 **Install Cua** 在畫面上（從新對話過來、視窗高 1200 像素時，顯示的是那一列，而不是有回到草稿連結的卡片頂端）；那一列收起並捲走後，在同一個網址上再按一次也一樣。 |
| 在手機上，導覽是貼齊底部、一次顯示一個主題的面板，全部主題會顯示清單 | 在 390×844 下，面板貼齊螢幕底部，**下一步**在面板內，清單隱藏；**全部主題**改顯示清單，目前的主題取得焦點；點選主題就顯示它，**下一步**取得焦點，面板仍貼齊底部。 |
| 在很矮的手機上，圖先讓出空間，主題的內容在按鈕之上捲動 | 在 390×300 下，**團隊工作時**沒有圖，貼齊螢幕底部，**下一步**在面板內；內容可以捲動（**下一步**有焦點時按 End 也行），按鈕上方出現分隔線，下一個主題則從頂端開始。 |
| 在手機上，導覽打開時從下往上滑出一次（從設定重新觀看也是），停在螢幕底部，減少動態效果時不播放 | 在 390×560 下打開，面板從螢幕下方（`translateY(100%)`）往上滑出、背後的遮罩從透明淡入（主題的圖與打勾的轉場除外），只改變 `transform` 與 `opacity`，兩者都會自己結束；之後面板的底部貼齊螢幕底部，**下一步**在畫面內且有焦點（面板還在螢幕下方時就讓**下一步**取得焦點，不會讓它移位）；換到下一個主題時仍是同樣已播完的動畫，不會重播；設定頁右上角的**使用導覽**按鈕會再播一次（開始時間較晚），面板一樣停在底部；開啟減少動態效果時完全沒有動畫，面板一樣在底部。 |
| 在寬螢幕上，每個主題的卡片大小與「下一步」位置都相同 | 在 1280×800 下，導覽裡除了主題的圖之外沒有任何動畫；從清單逐一點選每個主題，卡片高度與**下一步**（或**完成**）的位置都一樣。 |
| 歡迎主題的圖：請求進去、結果出來，畫出一次後靜止 | 在 1280×800 下，歡迎主題在卡片標題列與主題標題之間顯示這張圖，高度超過 180px，螢幕閱讀器不會讀它，圖裡也沒有文字：左上是你的請求，中間是 Harness Relay 的標誌（logo 的三個圓點），右下是結果：新增兩行、刪除一行，還有一個勾。它的動畫只改變 `transform`、`opacity` 與箭頭的虛線位移，而且都會自己結束：每個部分都就位，箭頭與箭頭尖端都畫好，每一行都寫完整，光圈消失。下一個主題改顯示它自己的圖；開啟減少動態效果時，再點回歡迎主題，圖會立刻以靜止的最終狀態出現，沒有任何動畫。 |
| 每個主題都有自己的圖，沒有文字，最後會靜止 | 從清單點選十一個主題，每個都只顯示一張圖（各自的 `data-art`，十一張都不同），螢幕閱讀器不會讀它，圖裡沒有文字，動畫在十秒內全部結束。 |
| 圖佔用主題上方的空間，空間太小時就不顯示 | 在 1280×440 下，卡片被裁成螢幕的高度，圖縮到比最大尺寸（216px）小，放在卡片標題列與主題標題之間，內容不捲動；在 1280×320 下圖會隱藏；在 390×844 下，手機的面板會替它留空間，放在**全部主題**與標題之間，主題的內容不捲動。 |
| 在設定中選的深色或淺色會套用到頁面，重新載入後保留，且優先於系統 | 深色會設定 `data-theme`、背景與 `theme-color` meta，重新載入後仍在；系統是深色時，淺色仍維持淺色。 |
| 跟隨系統時會跟著系統的淺色或深色模式 | **跟隨系統**會移除 `data-theme`，頁面在開著時與重新載入後都跟著模擬的淺色或深色模式。 |
| 節慶外觀在節日預設開啟、依介面語言切換、於首頁與工作區呈現，且可在設定 → 外觀關閉 | 時鐘設為 2026 年中秋節（9/25）時英文維持中性；切換至繁體中文立即啟用 `data-seasonal="mid-autumn"`、側邊欄與首頁標誌點綴、背景粒子與問候語；取消勾選**開啟節慶外觀**後清除所有節慶元素且重新載入後維持關閉。 |

## 通知與提示音

[`notifications.spec.ts`](specs/notifications.spec.ts)：**設定 → 通知**、團隊回覆完或需要使用者時頁面怎麼做，以及伺服器保存、在側邊欄鈴鐺後面的通知收件匣。瀏覽器的通知與提示音由替身記錄（`Notification`、`AudioContext`，以及模擬視窗被擋住的 `document.hasFocus()`），在 app 的程式之前就設定好；這個瀏覽器也沒有推播服務（拿掉 `PushManager`），所以由頁面自己告訴使用者，就像桌面 app 的視窗。團隊是一個 Claude 成員，接力上限的情境除外：兩位成員，接力模式，只能交棒一次。收件匣情境會開啟既有的空白自動組隊對話，確認畫面沒有組隊介紹後送出第一個問題。

| 情境 | 檢查的內容 |
| --- | --- |
| 設定會詢問瀏覽器、播放提示音試聽，並傳送測試通知 | 沒有推播時說明頁面開著時才會通知；**顯示系統通知**開啟前（開啟時會請瀏覽器允許）**傳送測試通知**不能按；**播放提示音**會先播一次；測試會跳出靜音的通知並播放提示音；重新載入後選擇仍在。 |
| 視窗被擋住時，等待確認的團隊與回覆完成都會跳出通知，點一下會打開對話 | 首席 agent 的團隊等待確認（「…等你確認」）與回覆（「Claude finished replying」加上回覆的開頭），標題都是對話標題、tag 都是那個對話、都是靜音，並分別播放三個音與兩個音；在首頁點其中一則會打開對話。 |
| agent 的提問會跳出通知，附上它問的內容 | `e2e:ask`：「Claude asked you something」與問題；提示音關掉時不播放。 |
| Relay 在接力上限停下的團隊是需要你，不是回覆完成：通知說交還給使用者，收件匣與側邊欄也是 | Alice 交棒給 Bob（`e2e:handoff=Bob`），唯一的一次交棒用完：視窗被擋住時，唯一的一則通知是「The team reached a limit and handed the chat back to you」加上 Relay 的說明（*Reached the relay limit (1 hand-offs); back to you…*），不是回覆完成。側邊欄那一列顯示 **交還給你**（Back to you）與琥珀色圓點，伺服器的收件匣記下一則 `handback`，內容就是那則說明。**讓團隊繼續**（Let the team continue）讓團隊接著做（隊長再回答一次），之後 **交還給你** 與琥珀色圓點都消失。 |
| 正在看的對話不通知，其他對話只播放提示音 | 視窗有焦點、正在看的對話回覆完：什麼都沒有。顯示首頁時才結束的慢回覆（`e2e:slow=5`）：只有提示音，沒有通知。在設定裡兩者都關掉：什麼都沒有。 |
| 鈴鐺收著團隊說的話：有幾則未讀、列表、點一則打開它的對話並標為已讀，以及清除全部 | 通知與提示音都關掉、視窗被擋住時，鈴鐺在 **收合側邊欄**（Collapse sidebar）左邊，名稱是 **Notifications**（通知）；伺服器查看過之後（它每 1.5 秒讀一次狀態），等待確認的團隊讓它變成 **Notifications (2: 1 needs attention, 1 unread)**（琥珀色數字 **2**），確認並收到回覆後變成 **Notifications (2 unread)**（紅色數字 **2**），而且沒有跳出任何系統通知。在首頁打開它的對話框，寫著 **2 unread**，兩則都以粗體列出、最新的在前：先是附上對話標題、「Claude finished replying」與回覆內容的回覆，再來是「The lead member's team is ready for you to confirm」。點那則回覆會打開它的對話並關掉對話框；紅色數字消失，伺服器上兩則都已讀。再打開時兩則都沒有未讀標記，**全部標為已讀**（Mark all as read）不能按；**清除全部**（Clear all，確認後）留下「When the team is done, or needs you to decide, it shows up here.」，伺服器上也沒有了；按 Escape 關掉，焦點回到鈴鐺。 |
| 畫面上的對話來的消息立刻標為已讀；全部標為已讀把其餘的標為已讀；側邊欄收合時，鈴鐺在展開按鈕的右邊，展開按鈕留在角落 | 視窗有焦點時畫面上對話的回覆，記下時就是已讀，鈴鐺仍是 **Notifications**。顯示首頁時才結束的慢回覆（`e2e:slow=5`）維持未讀（**Notifications (1 unread)**）。側邊欄收合時，左上角先是 **展開側邊欄**（Expand sidebar），帶著紅色數字 **1** 的鈴鐺在它右邊；對話框的 **全部標為已讀** 讓未讀的一則都不剩，鈴鐺的名稱回到 **Notifications**；**關閉**（Close）關掉它，展開後側邊欄裡的鈴鐺也是 **Notifications**。 |
| 通知收件匣使用單列可左右滑動的分類分頁、完整翻譯分類標籤，點擊專案訊息直達專案頁「待我處理」並高亮該項目 | 在專案累積 4 則指名給使用者的待處理訊息時，驗證通知收件匣依序將**需要你處理**、**通知**與**探索建議**排在同一列且可橫向滑動（`flex-wrap: nowrap`、每個分頁垂直座標一致、窄螢幕觸控高度 ≥ 44px，1280px、768px、390px、320px 皆無頁面橫向溢位）、預設顯示**需要你處理**、底部的**清除全部／全部標為已讀**僅在**通知**分頁顯示（於**需要你處理**與**探索建議**隱藏，且按清除全部留在通知分頁）、分類膠囊顯示翻譯後的 **Project message**（不出現原始代號 `to-user`），且點擊第 4 筆項目會導向 `#/task/<id>/pending/<seq>`、自動展開超過前 3 筆預覽的清單、捲動至畫面中並加上 `.project-pending-highlight` 高亮樣式、按**收合訊息**立即收合，且同網址重開於 4 秒高亮淡出後仍維持展開。 |
| 專案工作狀態帳本待確認條目同步出現在「需要你處理」與「待我處理」，支援點擊高亮與原地核准啟用 | 成員透過 `<ledger category="decision">`（`e2e:ledger=decision`）提議專案帳本條目時，驗證該條目以 `pending` 狀態同步顯示在**通知收件匣 → 需要你處理**（顯示翻譯標籤 **Ledger pending**／**帳本待確認**），點擊導向 `#/task/<id>/pending/ledger/<entryId>` 並在專案頁**待我處理**高亮該條目，就地按**核准啟用**（Approve）後即轉為啟用並同時自「待我處理」與「需要你處理」移除。 |
| 通知鈴鐺徽章精確加總三個分頁（需要你處理＋未讀通知＋探索建議），具緊急度色階、中英文明細與延後已讀探索建議 | 同時建立 1 筆待確認帳本（**需要你處理**）、1 則未讀**通知**與 1 則未看過**探索建議**，驗證鈴鐺顯示精確總數 **3**（琥珀色 `attention`）與中英文明細標籤（`Notifications (3: 1 needs attention, 1 unread, 1 suggestion)`／`通知收件匣（3：需要你處理 1、未讀通知 1、探索建議 1）`，並於 320px 檢查零橫向溢位與手機選單按鈕明細），打開收件匣停在**需要你處理**時不會提前把探索建議標為已讀，按**全部標為已讀**後**通知**分頁膠囊歸零隱藏（保留已讀紀錄）、鈴鐺降至 **2** 且伺服器上的探索建議仍維持未讀，切到**探索建議**分頁才讓 `suggestions.unread` 自 `1 -> 0` 並維持待回覆筆數，處理完帳本後鈴鐺轉為低干擾中性 `idle` 色階顯示 **1**，最後標為沒興趣後徽章消失。 |

## 環境變數設定的上限

[`limits.spec.ts`](specs/limits.spec.ts)：用 `RELAY_MAX_TEAM_AGENTS=2`、`RELAY_MAX_ACCOUNTS=2`、`RELAY_TURN_TIMEOUT_MIN=90`，以及背景工作的 `RELAY_JOBS_PER_CHAT=1`、`RELAY_JOBS_RUNNING=3`、`RELAY_JOB_MAX_HOURS=48` 與 `RELAY_JOB_WAKES_IN_A_ROW=5`，失敗回合的 `RELAY_TURN_RETRIES=1`，以及自動化提醒的 `RELAY_PAUSE_REMINDER_HOURS=8` 啟動的伺服器。

| 情境 | 檢查的內容 |
| --- | --- |
| 團隊編輯器到上限就不能再加成員，伺服器也拒絕更多 | `GET /api/limits` 回傳這十七個值（失敗回合的重試次數與自動化的提醒來自環境變數；切換模型次數、重新啟動後接續的次數、回合多少分鐘沒有動靜、新工作階段拿到多少字元的對話紀錄，以及失敗事件的重試次數與第一次等多久，都用預設值）；第二位成員之後 **＋** 按鈕都停用；三位成員的範本以 400 拒絕。 |
| 人數超過上限的範本說明它為何不能用，首席 agent 也不會選它 | 「三方辯論」說明一個團隊最多兩位成員；首席 agent 選它時，卡片說明原因，改用截成兩位的「一般問題智囊團」（Analyst 與 Critic）。 |
| 排程的說明顯示回合逾時 | 在摘要的**更多設定**選**詢問我**（Ask me）時，新自動任務頁說明 agent 每回合最多等 90 分鐘。 |
| 設定到上限就不能再加帳號，工具庫顯示背景工作的上限 | 第二個帳號之後，**新增帳號**（Add an account）停用並說明原因；設定 → 工具 → 工具庫 → **背景工作**說明每個對話同時一個、整台電腦三個、每個最多 48 小時，以及連續叫醒五次。 |
| 設定 → 進階 → 執行上限即時覆寫環境變數的上限、拒絕互相衝突的值，也能重設 | 五組都是收合列，一開始全部收合，點一下展開，卡片沒有**儲存**按鈕；收合的組裡有值超出範圍時，收合列會說明且不儲存、修改也保留。卡片標出由環境變數設定的上限與用預設值的上限（「自動化」一組裡，提醒來自環境變數，事件重試用預設值）；每個對話的背景工作上限大於伺服器的、或自動組隊上限大於團隊上限時，說明原因且不儲存；合法的修改立即自動儲存，不必重新啟動就生效（`GET /api/limits`、接受三位成員的範本、工具庫與新自動任務頁的說明）；重設一個上限時保留另一項修改，暫時失敗會顯示**重試**並於重試後儲存，**全部還原預設**恢復環境變數與預設值。 |
| 在 320 寬的畫面上，每一項上限的列都把內容留在列裡，中英文都是 | 四組全部展開，英文與中文下，十七列沒有任何部分超出列的右緣，頁面也不左右捲動：「還原」排到欄位下方、靠右，最長的環境變數 `RELAY_FRESH_HISTORY_MAX_CHARS` 在 `_` 後換行（文字不變）。390 寬時「還原」留在欄位那一行。 |

## 語言

[`i18n.spec.ts`](specs/i18n.spec.ts)

| 情境 | 檢查的內容 |
| --- | --- |
| app、範本與首席 agent 的卡片都是中文，agent 收到英文 prompt | 在 zh-TW 下，首頁的標語、新對話頁、內建範本、必填的問題欄位、送出按鈕與團隊卡片都是中文，而回合的 prompt 是英文（見 [AGENTS.md](../AGENTS.md) 的「Prompts and languages」）。 |
| 登入頁與伺服器自己的訊息跟著語言 | 登入頁（在這台裝置繼續）是中文；伺服器用中文回應錯誤的代碼，頁面再用自己的話說連結已經用過或過期了，不出現「代碼過期」。 |
| 只抓取顯示的語言，和頁面自己的檔案一起；另一種在選了之後才抓 | 頁面的 head 會要求記住的語言的檔案（`modulepreload` 連結），而且只抓取這種語言；在設定裡選繁體中文時才抓它，重新載入後 head 就改要求它。 |
| 選了文字載入不了的語言：頁面為它重新載入一次，之後說明原因並維持原樣 | 中文的檔案不見時（404），選繁體中文會讓頁面重新載入一次；再選一次會說無法載入，而且仍選著 English；檔案回來後重新載入，頁面就會切換。 |
| 在桌面 app 自己的視窗裡，頁面在打開時與每次選擇語言時告訴 app 它顯示的語言 | User agent 裡有 Electron（就像 app 的視窗）時，登入後送出一次 `PUT /api/desktop/lang`（`en`），在設定裡先選繁體中文再選 English，也各送出一次（沒有 app 時伺服器回答 200）。 |
| 其他瀏覽器（例如手機）從不告訴 app | User agent 裡沒有 Electron 時，重新載入與選繁體中文都不會送出 `PUT /api/desktop/lang`。 |
| 頁面自己的文字載入不了時重新載入一次，之後用兩種語言說明 | 分頁第一個頁面（登入連結）就沒有英文的檔案時（載入過這個檔案的頁面可能從 WebKit 的記憶體快取拿到它，測試攔不住），頁面重新載入一次，之後用中文與英文說無法載入，並有重新載入的按鈕；檔案回來後，按鈕會把頁面找回來，並完成登入。 |

## 外部 Bot

[`external-bots.spec.ts`](specs/external-bots.spec.ts)：「**設定 → 進階 → 外部 Bot**」中預設關閉的 Remote MCP 與 OAuth 2.1 整合。

| 情境 | 檢查的內容 |
| --- | --- |
| 預設關閉、修改設定、建立與撤銷權杖，並正確顯示 OAuth 授權確認頁 | 預設關閉並顯示 404 說明；開啟後顯示 `/mcp/external` 端點、預設的**替我核准**（`auto`）權限上限與四個平台分頁（Claude Duet、Grok Bot、OpenAI Dot、Meta Muse）；修改權限上限（`edit`）與超出權限動作（`deny`）可正確儲存；選取**完全存取**會顯示紅色警示並須確認才儲存；建立個人權杖時一次性顯示 `hrb_…` 並出現在已連線清單；OAuth 2.1 動態註冊與 `/mcp/external/oauth/authorize` 導向 `#/external-bot-consent/<id>`，顯示客戶端名稱、重導來源、權限上限與四條安全邊界；撤銷後清單列立即移除。 |
| 在 320px、390px、768px 與 1280px 視窗寬度皆無水平捲動溢位 | 開啟外部 Bot 並展開一次性權杖顯示框時，在 `320×568`、`390×844`、`768×1024` 與 `1280×800` 下皆符合 `scrollWidth - clientWidth <= 1`。 |
| 透過 Remote MCP 啟動 bot 任務並隔離在 External Bots 側邊欄群組與來源標籤中 | 對 `/mcp/external` 呼叫 `tools/call`（`relay_start_task`）並傳入 `permission: 'full'`；驗證伺服器將權限夾制為預設的 `'auto'`（替我核准），將產生的對話歸入 **External Bots** 側邊欄群組並顯示 `.conv-bot-tag` 來源標籤，並建立 Bot 專案（`permission: 'auto'`）、新增看板卡片與驗證 SEP-1865 MCP App 卡片。 |

## 在手機上

[`mobile.spec.ts`](specs/mobile.spec.ts)：Pixel 7 的螢幕與觸控，就像透過 Tailscale 使用聊天時一樣。Firefox 沒有行動裝置模擬，所以跳過。

| 情境 | CLI | 檢查的內容 |
| --- | --- | --- |
| 用觸控時，輸入框的文字在按鈕的垂直中線上（2 個情境，英文與中文） | Claude Code | 按鈕是手指大小的 44px，那一行字和同一列每個按鈕的中線相差不超過 1px：空白時（placeholder 在**讓團隊繼續**旁）、輸入後，以及團隊工作時（在**停止**與**送出**旁，用點的：觸控時 Enter 是換行）。 |
| 「檔案」裡檔案的動作排成一行（包括「複製內容」），⋯ 的「複製路徑」在畫面內打開（2 個情境，英文與中文） | — | 在有兩個工作目錄的對話裡，於 412、360 與 320px 打開 Markdown 檔：頂列是**返回列表**（在標題的位置，標題隱藏）、資料夾選單與**關閉**，排成一行、不超出畫面；編輯、預覽／原始內容、複製內容、下載、重新整理與 ⋯ 在同一行（編輯、複製內容與下載只顯示圖示，螢幕閱讀器仍讀得到名稱），預覽與原始內容完整顯示；⋯ 的選單（有**複製路徑**）在畫面內打開。**複製內容**依這一行的空間在這一行裡（412px 一定在：至少 36px 的圖示，附提示）或在 ⋯ 裡，不會兩邊都有。在比這一行放得下它還窄的 300px，它收在 ⋯ 裡、寫出完整名稱，從那裡也能複製檔案。 |
| 「檔案」裡的檔案佔滿整個畫面：頂列是返回列表與關閉，檔名和動作隨內文捲上去，內文左右貼齊；平板的面板仍留在頁面上 | Claude Code | 面板填滿手機畫面，四角是直角。點開檔名很長的長 Markdown 檔：**返回列表**（名稱不含箭頭）和**關閉**在頂列同一行，點按範圍各有 44px，焦點在**返回列表**上；檔名換行完整顯示；內文離畫面左右各 12px、沒有自己的外框，本身不捲動，捲動的是預覽區：從頂列下方（最多 10px）到畫面底部（超過畫面高度的 88%）。捲下去後，檔名與動作捲出畫面，頂列留著、下面出現一條分隔線。按**返回列表**，焦點落在剛才那個檔案的列上，頂列換回標題。程式碼檔從預覽區頂端打開、沒有分隔線：長行換行（第一行佔好幾列），上下跟著預覽區捲動，沒有東西左右捲動。按**編輯**：文字框一直到離底部 12px，預覽區沒有東西可捲；打了字再按**返回列表**會先問，**繼續編輯**保留打的字，**放棄**回到列表，檔案沒變，焦點在它的列上。回覆寫出的筆記本與 PDF（`e2e:pdf`）也整頁捲動；高是寬三倍的圖片整張放進預覽區，不用捲動。在 768×1024（直放的平板，觸控）：面板仍留在頁面上，程式碼檔的檔名和動作在同一行，內文貼齊預覽區左右，捲動時一起捲走。 |
| CLI 讀取的指示檔打開時，預覽／原始內容與關閉在同一行，檔名與路徑完整顯示在下一行 | — | 設定 → Claude Code → **這個 CLI 自己載入的 skill、MCP、hook 與記憶等** → **查詢** → **指示**，再打開它家目錄裡的 `CLAUDE.md`：檔案還沒回來時，**關閉**單獨在頂列右上角；回來後，**預覽**／**原始內容**與**關閉**在同一行、垂直置中，**關閉**仍在右邊，檔名與路徑在它們下面自成一行，從頂列左邊到右邊，檔名沒有被截斷。 |
| 設定的分類在頁面捲動時固定在頂端，在選單按鈕旁 | — | 頁面頂端時在標題下；捲動後在最上方，與選單按鈕的垂直中線相差不超過 1px，排在它旁邊，從那裡仍能打開**進階**（Advanced）；連結打開的卡片（`#/settings/voice`）出現在它下方。 |
| 設定的搜尋框在標題下方，觸控範圍 44；結果出現在分類下方，點一個就在分類那一列下方打開（英文與中文各一個測試） | — | 在 320 與 412px 用觸控：搜尋框在標題下方、分類那一列上方，高 44px；清除按鈕與每一筆結果的觸控範圍至少 44；頁面與結果都不會左右捲動；點開 *publish*（發布）的結果，**發布到雲端**出現在固定的分類列下方，搜尋已清空。 |
| 用觸控時，輸入框上方的每一行一直延伸到輸入框，從一行的上緣到輸入框，字在正中間 | Claude Code | 和用滑鼠時一樣（見「成員如何輪流發言」），這一行高 32px：**改問全隊**（Ask the whole team）與回覆的圖示有 44px 的觸控範圍，最後一則回覆的不伸出訊息列表的底；在平板寬度，點回覆的圖示時點到的是圖示。 |
| 成員狀態列永遠只有一行，每次換人工作時把正在工作的成員捲到最前面，結束後滑回出錯的那位 | Claude Code、Codex、Grok | 三位成員依序回答（圓桌）：Analyst（Claude Code）一開始就出錯（`e2e:error@claude`），Critic（Codex）與 Synthesizer（Grok）各花四秒，在 Pixel 7 的寬度放不下。那一列仍只有一行、32px 高，可以橫向捲動。接著 Critic、最後一位 Synthesizer 各自滑到離開頭 40px 處（`--status-inset`：淡出的邊緣之後，前一位成員的結尾在那裡淡入），完整顯示，左緣淡出（`data-more`）；Synthesizer 後面留有空間，右緣不淡出。每一個畫面都記下位置：工作往後走時，那一列從不往回（寬度改變時也不會退一格）。這一輪結束後滑回 Analyst，旁邊有**重試**，右緣淡出：一路往回，沒有在一個畫面的時間裡一下子走掉大半段（每一步都按頁面兩個畫面之間的時間來量，頁面忙碌時漏掉、瀏覽器照樣繼續滑動的畫面，就不會被當成跳動）。 |
| 平行時，其他成員完成時，第一位正在工作的成員仍在成員狀態列的最前面，除非使用者自己捲開 | Claude Code、Codex、Grok | 三位同時回答：Analyst 一開始就出錯，Synthesizer（在 Critic 後面）比 Critic 早完成。正在工作的 Critic 在離開頭 40px 處；Synthesizer 完成（變窄）時它留在原處，任何一個畫面那一列都沒有移動一個像素。再問一次，使用者用手指把那一列捲回開頭（Chromium 用瀏覽器自己的觸控；其他瀏覽器送出觸控事件，並照它們該捲的捲動那一列）：Synthesizer 完成時它仍停在那裡，側邊欄也沒有打開。 |
| 按鈕旁有很長的文字時，按鈕的字仍在一行，讓位的是文字（2 個情境，英文與中文） | Claude Code | 用觸控、在 320 與 390px，每個按鈕的字都在一行：設定 → App 裡電腦的**刪除**（旁邊是很長的資料夾名稱與路徑）、登入設定的**解除帳號連結**（旁邊是很長的地址；電腦與 Google 帳號用 `page.route` 代替）、瀏覽器路徑的**儲存**（在那一列裡，放不下時排到欄位下一行）、通知裡的 **iOS/iPadOS · Safari** 與 **Android · Chrome**，以及 Claude Code 自己載入的內容裡每個分頁的名稱（**內建工具**…）；Claude Code 卡片裡 subagent 與 workflow 的徽章在卡片內，放不下時排到文字下一行；已登入的瀏覽器名稱與「**· 這個瀏覽器**」放不下時換行，都不截斷；刪除、解除帳號連結與瀏覽器的登出旁的文字至少有 192px（12rem），否則按鈕排到文字下方；每一頁（也打開 Slack 的「從 Relay 發送」設定）都不會橫向捲動，頁面和其中任何一個框（設定的捲動區）都不會，設定的分類列除外。 |
| 出錯的成員在狀態列裡，「沒能完成。」和「重試」都在一行；名字太長時讓位（2 個情境，英文與中文） | Claude Code | 在 320px，兩位成員出錯（`e2e:error`），其中一位叫 *Synthesizer-with-a-long-name*：它的那句話、**重試**和名字各占一行（22px），名字以「…」截斷，紅點完整（8×8）。回合結束後，只有一行的那一列滑回第一位出錯的成員（在開頭、右緣淡出）；捲到最後時，名字很長的那位成員整個在那一列裡。 |
| 回覆裡「額度重置後再回覆」的取消按鈕有 44px 可點，在句子下方，點了就取消 | Claude Code、Codex | 在 320px 用觸控，Claude 的回合因方案額度失敗（`e2e:usagelimit@claude`，用量已用完）：**取消**至少 44px 高，在句子下方，畫面不會左右捲動，點一下這一行就消失。 |
| 團隊回答後收合的團隊設計只占一行，只截斷名字（2 個情境，英文與中文） | Claude Code | 直接採用首席成員組的團隊；五個名字、320px 寬時仍是一行，在卡片內：名字以「…」結尾，*Answered:*／已回答與**查看團隊**完整，查看團隊有手指的高度（44px）。 |
| 從電腦首頁連接手機 | — | 側欄和收合後的首頁入口可直達「連接手機」內的配對操作。登出仍在「已登入的瀏覽器」中。手機能切換 Android／iPhone 圖解並開啟通知設定，關閉網頁、登出後電腦端狀態會更新。 |
| 安裝 Tailscale 後配對 | — | 下載碼與登入碼分開；用帶有 8443 port 的模擬分享位址產生連結，獨立瀏覽器用真實代碼登入一次。 |
| 遺失送出回應、核准與下載 | Claude Code | 任務送達後切斷回應，重新送出只執行一次。手機斷線時另一個用戶端核准，模擬通知開啟後取得最新結果並下載報告。 |
| 從選單開啟側邊欄，以觸控使用對話 | Grok | 選單按鈕的三條線（圖示）在按鈕正中央，誤差在十分之一個像素內；按**開啟選單**（Open menu）前側邊欄不在畫面上，前往別處時又會收起；送出按鈕會送出（觸控螢幕上 Enter 是換行）；標題列的動作收在**更多**（More）之下。 |
| 向右滑打開側邊欄、向左滑收起；捲動、在訊息框中或在寬螢幕上滑動不會，寬螢幕會收起它 | Grok | 觸控事件從頁面送到手指底下的元素（Playwright 的觸控螢幕只能點；WebKit 沒有 `Touch` 建構式，所以在那裡和 Playwright 一樣用 `document.createTouch` 建立）：在對話中橫向 60px、往上 150px 的移動，側邊欄維持收起；從對話中間（不是螢幕邊緣）向右滑會打開它；側邊欄完全滑出後在它上面向左滑，以及在它右邊變暗的頁面上向左滑，都會收起它；從訊息框開始向右滑不會打開它；在手機寬度下打開後，螢幕變成 1000px 寬會收起它，在那裡滑動沒有作用，回到手機寬度時它是收起的。 |
| 快速輕滑會打開側邊欄；慢慢的短距離拖動、被取消的觸控、長按、第二隻手指、對話框或選取的文字不會 | Grok | 向右 40px（不到滑動的 50px）一次送出就是輕滑，會打開側邊欄（向左輕滑會收起），同樣的 40px 被取消（`touchcancel`）則沒有作用，慢慢移動、放開前停 150ms 也沒有；手指停 450ms 才移動（長按），以及滑動中加入第二隻手指，側邊欄都維持收起；選取了訊息的文字時滑動沒有作用，但在訊息框中選取的文字，不論它有沒有焦點（這時 Chromium 仍把它當成選取），都不會擋住滑動；**檔案**開著時在它上面，或在它旁邊變暗的背景上滑動，都沒有作用，關上之後滑動會打開側邊欄。 |
| 在左右捲動過的程式碼區塊上滑動由程式碼區塊處理，在影片上滑動由影片處理 | Grok | 一則回答有比手機寬得多的程式碼區塊（`e2e:widecode`）和工作目錄中的影片（534 位元組的 WebM）：捲動了 120px 的程式碼區塊自己處理向右滑，捲回開頭後，滑動會打開側邊欄；在載入好的影片上、它的控制列所在處滑動（整個影片都自己處理這次移動），側邊欄維持收起。 |
| 用瀏覽器自己的觸控，滑動與輕滑會打開、收起側邊欄，在左右捲動過的程式碼區塊上則是把它捲回去 | Grok | 只在 Chromium：觸控透過 Chromium 的 DevTools 協定（`Input.dispatchTouchEvent`）送出，瀏覽器會像對真正的手指一樣判斷點到哪裡、跟著捲動；事件的時間是指定的（相隔 8ms），所以速度不受電腦快慢影響：150px 的滑動會打開側邊欄，在它旁邊向左滑會收起；32ms 內 40px 的輕滑會打開它、向左輕滑會收起，400ms 內 40px 則維持收起；在捲動了 120px 的程式碼區塊上向右滑會把它捲回去，側邊欄維持收起，捲到開頭後滑動就會打開它。 |
| 導覽開著時滑動，側邊欄維持收起，關閉導覽後滑動就會打開 | — | 導覽開著（`tour: true`，從首頁的**看導覽**打開）時在它上面滑動沒有作用；按**關閉導覽**（×，Close the tour）後，在頁面上滑動會打開側邊欄。 |
| 對話的 ⋯ 不用滑過就顯示、有 44 可點，它的「釘選」把對話列到群組上方，之後角落的釘選按鈕就會顯示 | Grok | 從別的頁面打開側邊欄時，對話的 ⋯ 不用滑過就顯示（opacity 1），至少 44 × 44，角落的釘選按鈕則不顯示（opacity 0：觸控時要釘選後才出現）；⋯ 的**釘選**（Pin）把它列在**已釘選**（Pinned），兩列角落的釘選按鈕都出現，寫著**取消釘選**（Unpin）；點已釘選那一列的標題會打開對話並收起側邊欄，釘選按鈕只蓋住它的角落。點標題列的 **⋯ → 取消釘選** 會同步移除側邊欄的釘選，**已釘選**又寫回它的一行，並把焦點移回 **⋯**；對話列角落的釘選按鈕又隱藏起來，⋯ 仍在。 |
| 選單按鈕會告訴你有未讀通知；從抽屜裡的鈴鐺打開一則通知會收起抽屜，正在看的對話也一樣 | Grok | 視窗當作被別的視窗擋住（正在看的對話不會自己標為已讀），Grok 回覆後選單按鈕變成**開啟選單（1 則未讀通知）**（Open menu (1 unread notification)），上面有小紅點；抽屜裡的鈴鐺是**通知收件匣（1 則未讀）**（Notifications (1 unread)），有數字；在對話框裡點那則回覆的通知（就是正在看的對話），對話框和抽屜都會收起，選單按鈕的名稱和小紅點也恢復原樣。 |
| 選單按鈕小圓點對需要你處理顯示琥珀色、未看過探索建議顯示藍色、看過後保持安靜 | Claude Code | 沒有即時待決定對話但有專案待確認帳本項目時，選單按鈕顯示琥珀色 `.menu-dot.warn` 與 **Open menu (1 needs attention)**；核准後恢復安靜；出現未看過的探索建議時顯示藍色 `.menu-dot.info` 與 **Open menu (1 suggestion)**；切換檢視**探索建議**分頁標為看過後，手機選單小點恢復安靜，鈴鐺則保留低干擾 `idle` 徽章 `1`。 |
| 很長的訊息不會讓頁面左右捲動 | Claude Code | 300 個字元的單字與 Markdown 回答都不會造成左右捲動。 |
| 回覆裡 Harness Relay 的說明提到很長的路徑時，在回覆內換行，窄手機也一樣 | Claude Code | Claude Code 的假 CLI 回報一次重試的請求，錯誤裡有一段超過一百個字元、沒有空白的路徑（`e2e:retry`），Harness Relay 在回覆裡寫成說明：在 412 與 320px，路徑在行尾斷開，說明沒有任何部分超出回覆（超出的部分會被切掉），頁面也不會左右捲動。 |
| 回答後的長指令保持一行，點開可看完整指令，頁面不會左右捲動 | Claude Code | 點一下允許之後（`e2e:approve=long`），那一行並排顯示指令的第一行與 **Allowed**；點開後完整指令在框內換行；收起或展開時頁面都不會左右捲動。 |
| 32 個字母、沒有空格的成員名稱在回覆、決定、審閱、提問與 @ 選單裡換行，320px 也不會左右捲動 | Claude Code | 320px、開著專注閱讀與首席審閱的對話，兩位成員分別叫 `WWWW…`（32 個 W，`NAME_RE` 允許的最長名稱）與 `Senior_Backend_Engineer_Reviewer`：經過每位成員的核准卡（`e2e:approve`，它的標題）、回覆的標題、首席審閱的 @名字與本輪重點（它的「需要你處理」）、一則提問（`e2e:ask`：提問卡與輸入框上方那一行）和 @ 選單。每一處都檢查頁面上含有這兩個名稱的每段文字：頁面與它外面的框都不左右捲動，它的每一行也不超出畫面或外面的框（在自己的框裡捲動的狀態列與標題列膠囊除外）。審閱的 @名字每行從左邊開始；@ 選單裡程式名保持一行，角色先讓出位置。每一處都確認過，拿掉各自的規則就會失敗（本輪重點的在 WebKit，它在那裡才超出）。 |
| 32 個字母、沒有空格的成員名稱在團隊設計、團隊介紹卡、變更卡與檢查卡、輸入框上方、使用者的標籤、預覽卡與收件匣裡換行（320px） | Claude Code | 同樣的兩個名稱與檢查，320px：首席成員從使用者的範本設計的團隊（`e2e:template=`，它的成員，名稱在頭像旁）、還沒有訊息的手動團隊（介紹卡）、同一個團隊平行修改檔案並動到受保護的路徑（`e2e:write`：各自的分支與「看 @X 的完整結果」；收件匣的那一行；套用時的檢查寫出是誰的結果；請成員修正後卡片的說明），以及只有一位成員的對話：改問全隊後輸入框上方的「改問 @X」、傳給它的訊息下的「由 @X 回答」，和它做的 app 還不能預覽時的「請 @X 修正」。換行的膠囊與按鈕，圓角是一行高度的一半。每一處都確認過，拿掉各自的規則就會失敗。 |
| 清單最後一個連結旁的「播放」，觸控時優先於回覆下方的圖示，播放器不超出手機畫面 | Claude Code | 回覆最後是兩個 WAV 檔的清單（`e2e:links`：使用者訊息裡的 Markdown 連結，排成清單）：最後一個旁的**播放**（Play）在回覆的最後一行，落在回覆下方圖示觸控時往上多出的 16px 裡，點它就在連結下方播放（不會被圖示接走）；播放器成為回覆的最後一樣東西，在每個圖示正上方點它的底邊，也由播放器接下；播放器留在回覆裡，頁面不會左右捲動，**收合**（Hide player）把它收起來。 |
| 以觸控在「檔案」中為 CSV 檔加一列，畫面不會左右捲動 | Claude Code | 從**更多 → 檔案**（More → Files）打開，列表提供**新增檔案**（New file）與**上傳檔案或資料夾**（Upload files or a folder，在 Android Chrome 132 以上打開整個在畫面內的選單，**檔案…** 與 **資料夾…** 各至少 44px 高）；打開 `queue.csv`，點**編輯**（Edit），在文字框中加一列，頁面與「檔案」對話框都不會左右捲動（最多一個像素），**儲存**（Save）寫入檔案，**返回列表**（Back to the list）回到列表。 |
| 從迴紋針的選單附加資料夾，選單項目是手指的大小，資料夾送到 agent；新對話的迴紋針也有 | Claude Code | 用 Pixel 7 的 Chrome（Android 上的 Chrome 從 132 版起能選資料夾），新對話的迴紋針會打開整個在畫面內的選單；在對話裡，點迴紋針會打開它的選單，整個在畫面內，**檔案…**（Files…）與**資料夾…**（Folder…）都至少 44px 高；**資料夾…** 打開資料夾選擇器，選的資料夾（`notes`，一個檔案和子資料夾裡的一個）顯示成寫著 **2 個檔案** 的標籤，送出後 agent 的提示說它是 2 個檔案的資料夾。 |
| 在 iOS 18.3 的 Safari 上，資料夾選擇器只能選檔案，迴紋針直接選檔案，沒有資料夾 | Claude Code | 以 iPhone 的 Safari 18.3 為 user agent，頁面上沒有資料夾選擇器；點**附加檔案**（Attach files）不出現選單，直接打開能選多個檔案的選擇器，選的檔案會附加上去。**更多 → 檔案**裡同樣沒有資料夾選擇器，點**上傳檔案**（Upload files）不出現選單，直接打開多檔選擇器。 |
| 往上捲之後，回到最後的箭頭在訊息框上方中間，點一下就把對話帶到那裡 | Claude Code | 長回覆（`e2e:long`）往上捲 800px 後出現箭頭，與訊息框置中對齊（誤差一個像素內）、在它上方，顯示的圓形是 36px，手指可點的範圍是 48px（圓形四邊外 5px 仍是箭頭）。點一下對話回到最後、箭頭消失，手機的鍵盤維持原狀：沒有焦點的訊息框仍然沒有，有焦點的則保有焦點。 |
| 很窄的手機上，範本編輯視窗和團隊設定不會左右捲動，加入成員會列出所有 CLI | — | 在 320px（比 290px 的成員卡加上邊距還窄）和 280px（英文的 **hand-offs / message** 會自己換到下一行，在第二步的**更多設定**裡）下，內建接力範本的編輯視窗（**＋ Add a member** 列出十一個 CLI）和接力對話的**團隊設定**左右捲動都不超過一個像素；**團隊設定**只有一欄時，新增成員卡全部列出所有 CLI，不必自己捲動。**團隊設定**裡的四種權限維持在同一列，在列內左右捲動。 |
| 首席成員 CLI、工具庫記憶範圍與語音辨識語言在所有尺寸裝置統一使用原生下拉式選單，兩種語言皆然 | — | 在 280px、320px、390px、768px、1024px 與 1280px、英文淺色與繁中深色下，**設定 → 成員 → 首席成員**（`select.cli-picker`，含垂直置中品牌色點）、**設定 → 工具 → 工具庫 → 記憶**（`select.memory-scopes`）與**設定 → 進階 → 語音輸入 → 辨識語言**（`select.voice-languages`，四個選項）皆統一呈現為原生 `<select>` 下拉式選單，具 ≥ 44px 觸控高度、零橫向捲動，且切換語言重整後維持保存。 |
| 很窄的手機上，任何一種新排程都不會左右捲動（兩種語言），對話的排程也不會 | — | 在新自動任務頁，第一步，以及第二步的每一種排程方式（三個選擇，和**更多設定**裡的其他時間），在 320px 和 280px 下、英文另外在 400px 和 430px、中文另外在 250px 和 360px 下，都沒有東西會左右捲動。兩種語言在 250px 的摘要和展開的**更多設定**（不含已移至**設定 → 團隊**的團隊範本）也不會左右捲動。一週七天在英文 320px、280px 與中文 280px、250px 時排成兩列，其他時候一列。選**每隔幾小時**時，間隔的單位只有「小時」，說明另起一行，並且是小時數字框的無障礙說明。選**當某件事發生時**時，**再等一件事**把第二件要等的事放在自己的框裡、附上**移除**，在這些寬度下仍然不會左右捲動。對話的**自動任務**抽屜選**每週幾**時，在 320px 和 280px 下也不會左右捲動，摘要也不會；以其他時間裡最後的**不定時**建立後，在 280px 再打開第二步時，它在這一列的可見範圍內，雖然這一列可以捲動。 |
| 首頁的標語變小，每一行都不換行，點 logo 會收起側邊欄 | — | 標語小於 22px，英文和中文都是一行，頁面不會左右捲動；在首頁點側邊欄的 **Harness Relay** 會收起側邊欄。 |
| 觸控裝置上（320px 起）新群組覆蓋新對話，搜尋對話框快速切換對話 | Claude Code | 在手機抽屜裡選**新群組**會覆蓋整個**新對話**列，下方的**搜尋**留在原位（觸控目標皆 ≥ 44px）；點**搜尋**從底部滑出模態對話框，依序先列出**正在進行中**再列出**需要你回覆**區塊，在 320px、390px、768px 與 1024px 皆無橫向捲動且觸控高度 ≥ 44px；點任一對話同時關閉對話框與側邊欄並開啟該對話。 |
| 有對話在等你決定時，選單按鈕帶琥珀色小點；抽屜寬為螢幕的 85% | Claude Code | 有核准請求在等（`e2e:approve`）時，選單按鈕的名稱是**開啟選單，還有 1 件事等你決定**（Open menu, 1 thing needs your decision），上面有琥珀色小點；抽屜寬度是螢幕的 85%（最多 320px），那個對話的列寫著**需要你決定**；點遮罩會收起抽屜，按**允許**後按鈕回到**開啟選單**，沒有小點。 |
| 新專案頁的首席成員審閱勾選框位於檔案權限下方，在手機與平板寬度具 44px 觸控高度且無橫向捲動 | — | 在英文與繁體中文的 `#/new-project` 頁面，等情境套件提示出現後點開**更多設定**，確認首席成員審閱勾選框緊鄰**檔案權限**下方與**軟預算上限**上方，在 320px、390px、768px 與 1024px 寬度下觸控列高度 ≥ 44px、標籤與說明文字無重疊且完全無橫向捲動；點擊可正常切換勾選狀態。 |
| 觸控裝置的應用程式預覽工具列在手機與平板寬度維持四顆按鈕同一列、44px 觸控目標與零橫向溢位 | Claude Code | 在觸控裝置的繁體中文與英文介面下，於 320px、360px、390px、412px、768px 與 1024px 寬度確認應用程式預覽工具列四顆按鈕（**圈選提問**、**重新整理**、**在新視窗開啟**、**發布**）維持同一列垂直置中、觸控目標寬高皆 ≥ 44px、不與「關閉」觸控範圍重疊、繁體中文自 360px 起（英文自 768px 起）免捲動完整顯示、頁面與面板零橫向溢位，且點擊可切換**圈選提問**。 |
| 自動任務給訊息的內容在手機與平板寬度展開、收合時，文字和箭頭都留在訊息右緣 | Claude Code | Webhook 送來一段長文字；在 320px、390px、412px、768px 與 1024px、中英文介面下，點**Webhook 傳來的內容**（What the webhook sent）展開和收合時，文字都貼著訊息右緣，箭頭緊鄰在旁，頁面不會左右捲動。 |
| 含長標題、路徑、表格與程式碼區塊的專案調整建議在手機與平板寬度無橫向溢位 | Claude Code | 在觸控裝置的繁體中文與英文介面下，於 320px、390px、412px、768px 與 1024px 寬度確認展開的**專案調整建議**（含長連字號專案名稱、長路徑與網址、寬 Markdown 表格與長程式碼區塊）在頁面、區段、建議清單、細節與需求規格預覽框皆完全無橫向捲動，且每顆編輯鉛筆按鈕皆留在視窗範圍內並具 ≥ 44×44px 觸控目標。 |
| 階層式專案進度在手機與平板觸控寬度下於中英文介面皆無橫向溢位 | — | 在觸控裝置的繁體中文與英文介面下，於 320px、390px、412px、768px 與 1024px 寬度確認含多任務與部分卡片的專案不會誤顯示 100%，且 `.project-progress`、標題列、分段進度條、任務狀態與 **看板卡片** 明細皆收束於視窗內無橫向溢位。 |
| 專案工作狀態帳本卡片於手機與平板支援搜尋、類型篩選、固定高度捲動與 ≥ 44px 觸控目標 | — | 在觸控裝置的 8 筆帳本條目專案上，驗證 `.project-ledger-scroll` 固定上限 ≤ 240px 並可垂直捲動、關鍵字搜尋正常篩選，且所有互動控制項（新增類型選單／輸入框／按鈕、搜尋欄、清除鍵、重設鍵、類型篩選膠囊與條目按鈕）在 390px 與 320px 皆達 ≥ 44px 觸控高度且零橫向溢位。 |
| Office 與 Apple iWork 預覽於手機與平板寬度自動將寬表格卡片化、顯示原廠差異提示、維持 ≥ 44px 觸控目標且零橫向溢位 | Claude Code | 在觸控裝置的英文與繁體中文介面下，於 390px、320px 與 768px 寬度於「檔案」開啟 `.docx`、`.xlsx`、`.pptx` 與 `.pages`：確認顯示明確的 `.office-notice` 差異說明、驗證文件內寬表格自動卡片化（`table.stacked` 並帶 `data-label` 欄名）、試算表分頁鈕高度 ≥ 44px 且可正常切換，且頁面、對話框與預覽容器皆零橫向溢位。 |
| 觸控裝置可釘選專案與群組，並透過 ⋯ 選單以 ≥ 44px 目標與零溢位調整已釘選、專案、群組與對話排序 | — | 於 Pixel 7 觸控裝置（與 320×568 窄螢幕）從專案頁首釘選專案（驗證 `.task-pin` 達 ≥ 44×44px）、從側邊欄 `⋯` 釘選群組與對話，透過 `⋯ → 上移／下移`（驗證選單列高 ≥ 44px）調整混合已釘選、專案、群組與獨立對話順序，確認重整後持久保存且全程零橫向溢位。 |
| 跨桌機、平板與手機寬度引導使用者完成電腦端兩步 Tailscale 設定按鈕流程 | — | 在 `#/settings/home-screen` 檢查電腦端兩步 Tailscale 編號清單（第 1 步已連線、第 2 步待設定與明確的**設定這台電腦的 Tailscale** 按鈕），點擊後確認持久背景設定成功、顯示重開機後保持生效提示並產生配對 QR code；在 1280px、768px（觸控高度 ≥ 44px）、390px 與 320px、英／中與淺／深色下皆零橫向溢位。 |
| 主畫面網頁 App 自動延續登入工作階段，不要求重新輸入新代碼 | — | 以空的 `localStorage` 開啟 Pixel 7 手機環境（模擬 iOS／macOS 加入主畫面後只繼承 cookie 而無 `localStorage`），由 `GET /api/auth` 回傳 `restore: true`，驗證前端自動呼叫 `POST /api/auth/restore`、寫入 `relay:key` 並直接進入主畫面而不顯示輸入代碼登入頁。 |
| 跨桌機、平板與手機寬度設定「進階：連接我的本機瀏覽器」（Chrome 自動連線與本機迴路 CDP） | — | 在 `#/settings/tools` → **瀏覽器** → **進階：連接我的本機瀏覽器**，驗證預設關閉、安全提醒與 Safari／Firefox 限制說明、切換開啟、在 Chrome 144+（`auto`）與其他 Chromium 瀏覽器（`cdp`）間切換、內嵌拒絕非本機迴路 CDP 位址、儲存本機迴路位址並於重整後持久保存，且在 1280px、768px、390px 與 320px、英／中與淺／深色下皆滿足觸控高度 ≥ 44px 與零橫向溢位。 |
| 對話內主動提議本機瀏覽器與未連線 App 卡片，並跨桌機、平板與手機寬度驗證啟用與略過 | — | 透過真實 `relay_capabilities` 與 `relay_request_tool` gateway 呼叫，在對話中建立就緒的 `local_browser` 卡片（含安全提醒、啟用、前往設定、不用了）與待設定的 `app:notion` 卡片（含前往設定連接、不用了）；驗證 1280px、768px、390px、320px 在英／中與淺／深色下的零橫向溢位及粗指標裝置所有按鈕與連結高度 ≥ 44px，最後驗證點選「啟用」持久開啟 `localChrome`、點選「不用了」正常略過。 |
| 跨桌機、平板與手機寬度顯示桌面版更新退回控制列 | — | 在 `#/settings/version` 驗證 `.version-rollback` 退回列（本機／線上與資料庫結構升級說明）、送出 `POST /api/update/rollback`、顯示確認提示與退回進行中狀態，並在 1280px、768px、390px 與 320px、英／中與淺／深色下確認觸控按鈕高度 ≥ 44px 與零橫向溢位。 |
| 模型政策受限時的切換成員建議卡片，跨桌機、平板與手機寬度運作正常 | Claude Code、Codex、Grok | 在 Claude + Codex 對話（本機另備妥 Grok）觸發 Claude 的政策拒答（`e2e:policyrefusal@claude`），確認 `<policy-handoff>` 標籤被剝除並顯示「改由其他成員試試看？」卡片（優先列出既有 `@Codex`，其次為本機就緒的 `xAI Grok`）；驗證 1280px、768px、390px、320px 在英／中與淺／深色下零橫向溢位且觸控按鈕高度 ≥ 44px（Chromium 與 WebKit），並驗證點選 **Ask @Codex**、口頭拒答偵測＋**Add & ask xAI Grok** 與 **Not now**（略過）。 |

## 各 CLI 一覽

每個 CLI 都測到的情境（大多是每個 CLI 一個測試，其餘用有登入的六個或五個開源 agent 組成的團隊），所以某個轉接器的改變會在這裡看出來：在 Linux 與本機上十一個都測，在 CI 的 macOS 與 Windows 上則是各自執行方式不同的 CLI（[平台與瀏覽器](#平台與瀏覽器)）。有自己登入的 CLI：

| 情境 | Claude Code | Codex | Grok | Antigravity | Copilot | Muse Code |
| --- | --- | --- | --- | --- | --- | --- |
| 追問線索或選取回覆，改問全隊 | ✓ | ✓ | — | — | — | — |
| 用 `/` 挑技能，只交給一位成員 | ✓ | — | — | — | — | — |
| 用 `/` 挑多個技能，經首席成員組隊（沿用團隊時交給選取的成員），自動任務則在儲存時組隊 | ✓ | — | — | — | — | — |
| 回覆送出專案的區塊，另一個對話下一回合收到訊息 | ✓ | — | — | — | — | — |
| 專案裡的對話以「替我核准」在專案資料夾工作，把團隊的 worktree 分享到專案資料夾 | ✓ | — | — | — | — | — |
| 思考、工具呼叫與待辦清單 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| subagent 的呼叫摺進啟動它的那次呼叫，以及 CLI 對自己這次執行的附註 | ✓ | — | — | — | — | — |
| 設定頁的方案用量 | ✓（5 小時與每週額度） | ✓（5 小時與每週時段） | ✓（這週的點數） | ✓（模型的 5 小時額度、點數） | ✓（以次數計的 premium 請求） | ✓（訂閱額度） |
| 允許指令，以及附註後拒絕 | ✓（以及回答後摺起來的長指令；指令上方是白話說明，它的說明在下方） | ✓（沒有附註） | ✓ | ✓（被拒絕就結束回合；它不給說明，指令上方改用白話說明） | ✓（編輯模式下的 `npm publish`；被拒絕就結束回合） | ✓（丟掉附註） |
| 首席 agent 審查期間，CLI 自己撤回的請求 | ✓ | — | — | — | — | — |
| 背景子代理的請求在這一輪回覆之後才回答 | ✓ | — | — | — | — | — |
| 完全存取：不詢問就執行並寫到任何地方 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 唯讀對話不寫入任何檔案 | ✓（沒有檔案工具） | ✓（詢問後被拒絕） | ✓（詢問後被拒絕） | ✓（詢問後被拒絕；結束回合） | ✓（被它的沙箱拒絕，沒有卡片） | ✓（沒有檔案工具） |
| 對話沒有的資料夾碰不到 | ✓（詢問後被拒絕） | ✓（詢問後被拒絕） | ✓（詢問後被拒絕；不在 Windows 上） | ✓（詢問後被拒絕；結束回合） | ✓（它的沙箱不詢問就拒絕） | ✓（檔案工具拒絕，它接著試的指令被沙箱拒絕） |
| 使用者允許後寫到那裡 | ✓ | ✓ | —（它的沙箱會拒絕） | ✓ | —（它的沙箱不詢問就拒絕） | —（它在那裡什麼都不詢問） |
| 多個工作目錄：每個都寫一個檔案 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 工具庫的 MCP 伺服器，秘密不在命令列上 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| HTTP MCP 伺服器與它的標頭 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 工具庫 HTTP MCP 伺服器自己的登入（登入頁面在另一台主機時先經過確認）：存取權杖放在伺服器的 `Authorization` 標頭，登入失效後那一回合不給它 | ✓ | — | — | — | — | — |
| 團隊檢查：找出受保護檔案和是誰發言時改的、擋住等待的訊息、略過、重新檢查、請成員修正、無法預覽的應用程式自動交回，指令（完整權限，和在 Harness Relay 自己的沙箱裡），以及平行模式的結果在仍要套用前不套用 | ✓ | — | — | — | — | — |
| 接手瀏覽器（`browser_hand_over`）：用滑鼠、按鍵與觸控操作畫面串流、婉拒，以及從它的視窗（無頭模式）交回 | ✓ | — | — | — | — | — |
| 對話的電腦（Cua）：截圖、使用者接手時被拒絕、它的交接 | ✓ | — | — | — | — | — |
| 透過 gateway 使用 Harness Relay 自己的工具：郵件在待送出匣等到使用者按確認寄出；完全存取以下，CLI 自己的詢問被代為回答、gateway 對 act 的卡片 | ✓ | ✓（透過本機 HTTP，完全存取以下） | — | — | ✓（透過本機 HTTP，完全存取以下） | — |
| 在設定中開放或關閉常用 App，以同一個聊天內的兩個回合核對工具是否可用 | ✓ | — | — | — | — | — |
| 已登入的 Drive 帳號可搜尋檔案，停用 Google 後會暫停存取。在完全存取中，Google 文件與 Obsidian 的提案等使用者確認才寫入，Teams 和 Slack 訊息等使用者按「確認送出」才張貼。 | ✓ | — | — | — | — | — |
| 在回覆中記下長期記憶、顯示成卡片，並提供給之後的對話 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 固定指令用的腳本、回覆卻漏掉卡片：再問 agent 一次，卡片出現在同一則回覆（不在 Windows 上） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 在卡片上提供密鑰，以及儲存固定指令、在 Harness Relay 自己的沙箱裡試跑、在執行中停止它，並從待送出匣執行 | ✓ | — | — | — | — | — |
| 從卡片和待送出匣核准改過的指令；會發布的指令試跑前先確認；只執行指令的提議自動任務 | ✓ | — | — | — | — | — |
| 回覆中給使用者的步驟：卡片被勾選並回覆，之後它先繼續 | ✓ | — | ✓（在它之後繼續） | — | — | — |
| 請使用者執行的指令：從卡片啟動、隱藏輸入，並回答它的密碼小幫手（不在 Windows 上） | ✓ | — | — | — | — | — |
| 附加的圖片 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 停止回答；協定之內的錯誤；失敗的回答與重試 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 訊息直接送進進行中的回合 | ✓ | ✓ | —（只有離線測試） | —（只有離線測試） | —（還不能） | —（還不能） |
| 模擬 iPhone 複製以網址開頭的使用者訊息 | — | ✓ | — | — | — | — |
| 從側欄或回覆開新議題、建立子分支 | — | ✓ | — | — | — | — |
| 下一回合接續自己的 session | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 設定中的版本與登入，以及未登入 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 在設定與側邊欄顯示未安裝 | — | — | ✓（錯誤的執行檔路徑） | ✓ | ✓ | — |
| 版本太舊不能執行：設定、側邊欄與它的回合，除了版本什麼都沒啟動 | — | ✓ | — | — | — | — |
| 從設定頁的卡片安裝，再移除 | — | — | 提供官方腳本（不執行） | — | ✓（用假的 npm） | — |
| 成員的模型與推理強度 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 在六個組成的團隊中：依序回答（照首席 agent 設計的方式，三人與三人一組）、編輯模式的變更、工具庫、各 CLI 存放 session 的資料夾 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 列出它自己的 skill，並在下一次執行時不載入 | ✓ | ✓ | ✓（信任資料夾之後） | — | — | — |
| 新增帳號自己的家目錄 | ✓ | ✓ | ✓ | ✓（用它的 API key） | ✓（登入狀態在它自己的家目錄中詢問） | ✓（用它的 API key） |
| 新增的帳號各自登出 | ✓ | ✓ | ✓ | —（只用 key） | ✓（透過 ACP） | —（只用 key） |
| 帳號的 API key 只交給那個帳號 | ✓ | ✓（透過 `codex login`） | ✓ | ✓ | ✓ | ✓ |
| 伺服器自己的 API key 只交給預設帳號 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 伺服器環境變數裡別家的金鑰會擋下，也能從卡片傳過去 | ✓（傳過去，檢查它的執行） | ✓（列在提示裡） | ✓（擋下，檢查它的執行） | — | — | — |
| 移除新增的帳號 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| CLI 啟動前先詢問專案自己的設定 | ✓（拒絕後不載入它照樣進行） | — | — | ✓ | ✓（它專案的 hook） | — |
| 在 Windows 上透過 `.cmd` 啟動器啟動 | — | — | — | — | — | ✓（它自己的） |
| 它在 AgentsView 中的 session，放在對話的討論串底下 | ✓ | ✓ | — | — | ✓（`copilot:<id>`） | ✓（`muse:<id>`） |

開源 agent，在完全存取以外於 Harness Relay 自己的沙箱中執行：

| 情境 | OpenCode | Goose | Cline | OpenHands | Pi |
| --- | --- | --- | --- | --- | --- |
| 在完全存取以外執行（其他地方只能以完全存取執行，要求較低權限時會說明） | macOS | macOS、Linux | macOS、Linux | macOS（要打開終端機開關，關掉時也有測）、Linux | macOS、Linux |
| 思考、工具呼叫與待辦清單 | ✓ | ✓ | ✓（沒有待辦清單） | ✓ | ✓（gate 的計畫工具） |
| 允許指令，以及附註後拒絕 | ✓ | ✓（`env echo`） | ✓（丟掉附註） | ✓（丟掉附註） | ✓（編輯模式下的 `npm publish`，透過它的 gate） |
| 完全存取：不詢問就執行並寫到任何地方 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 唯讀對話不寫入任何檔案 | ✓（詢問後被拒絕） | ✓（詢問後被拒絕） | ✓（詢問後被拒絕） | ✓（詢問後被拒絕） | ✓（沒有寫檔的工具） |
| 唯讀對話中允許的寫入，被沙箱拒絕 | ✓ | ✓ | ✓ | ✓ | —（沒有寫檔的工具） |
| 對話沒有的資料夾碰不到（由沙箱拒絕） | ✓ | ✓ | ✓ | ✓ | ✓ |
| 使用者允許後寫到那裡 | — | — | — | — | — |
| 這次執行不能連的主機會先詢問，並被拒絕 | ✓ | ✓ | ✓ | ✓（編輯模式下） | ✓（編輯模式下） |
| 多個工作目錄：每個都寫一個檔案 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 工具庫的 MCP 伺服器，秘密不在命令列上 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 透過 gateway 使用 Harness Relay 自己的工具，經由本機 HTTP：郵件在待送出匣等待 | ✓（macOS 上也在完全存取以下） | — | — | — | — |
| HTTP MCP 伺服器與它的標頭 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 在回覆中記下長期記憶、顯示成卡片，並提供給之後的對話 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 固定指令用的腳本、回覆卻漏掉卡片：再問 agent 一次，卡片出現在同一則回覆（完整權限；不在 Windows 上） | ✓ | ✓ | ✓ | ✓ | ✓ |
| 附加的圖片 | ✓ | ✓ | —（只有路徑） | ✓ | ✓ |
| 停止回答；協定之內的錯誤；失敗的回答與重試 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 訊息直接送進進行中的回合 | —（還不能） | —（只有離線測試） | —（還不能） | —（還不能） | —（只有離線測試） |
| 下一回合接續自己的 session | ✓ | ✓ | ✓ | ✓ | ✓ |
| 設定中的版本與「可使用」，用假端點 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 設定頁的模型連線乾跑測試（沙箱唯讀實跑、暫停時仍可測試、未設定端點錯誤） | — | — | — | — | ✓ |
| 沒有模型來源時還不能用 | ✓ | — | — | — | — |
| 從設定頁的卡片安裝 | — | 提供 Git Bash 並在安裝後更新卡片（模擬） | 安裝失敗與取消（用假的 npm） | — | — |
| 成員的模型（端點的）與推理強度 | ✓（沒有推理強度） | ✓（`off`） | ✓ | ✓ | ✓ |
| 在五個組成的團隊中：依序回答、編輯模式的變更、工具庫、各 CLI 存放 session 的資料夾 | ✓ | ✓ | ✓ | ✓ | ✓ |
| 在 Windows 上透過 `.cmd` 啟動器啟動 | ✓（npm 給程式的） | — | ✓（npm 給 Node 腳本的） | — | ✓（npm 給 Node 腳本的） |
| 它在 AgentsView 中的 session，放在對話的討論串底下 | — | ✓（由 Harness Relay 記下） | — | — | — |

預覽面板與 agent 使用的 CLI 無關。上述檔案與草稿情境使用 Claude Code，平行 worktree 另加入 Codex。

兩個分支入口與獨立議題截止點在三個系統上都會用 Codex 的假 CLI 驗證，涵蓋所有選用的瀏覽器；交給 CLI 的 session 內容由離線協調器測試檢查。

## 它們花的時間

CI 會檢查端對端測試花了多久（[`scripts/e2e-budget.ts`](../scripts/e2e-budget.ts)，讀 Playwright 的 JSON 結果），以免測試不知不覺越跑越慢：

- **接近時間上限**：每個 job 跑完後，在每個系統上，通過了、但用掉自己時間上限 70% 以上的測試都會列為警告，job 的摘要裡還有最慢的十個。較慢的執行器會讓它們逾時（Teams 登入的測試在 Windows 上曾以上限的 88% 通過，後來就在那裡逾時）：讓它們變快，或給它們需要的時間。這從不讓 job 失敗。
- **預算**：workflow 的最後一個檢查（**End-to-end passed**）為每個系統與 Node.js，把整套測試在 Chromium 上的測試時間（各分段，每個測試最後一次嘗試）加總成分鐘數，和那個系統的預算（`BUDGET_MINUTES`）比較。看整套測試，是因為各段是按測試數量分的，在任何地方加一個測試都會讓其他測試換到另一段。超過時，在 Linux 上檢查會失敗，因為它的執行器每次花的時間差不多；Linux 的整套測試無法計算時（缺了一段的結果，或沒有在 Chromium 上跑的測試）也會失敗；在 macOS 與 Windows 上只報告，因為它們的執行器差異太大。因為正當理由讓測試變慢的改動，要在同一個 commit 裡提高預算並說明原因。

讓每個測試保持快的做法：除非測試需要，只安裝 Claude Code（見上方）、伺服器只打包一次，以及一個回合的 git 程序數，`test/workspace.test.ts` 會數它。

## 平台與瀏覽器

追問分派情境可在各支援系統與瀏覽器執行，[專案](#專案)也一樣（手機測試用 Playwright 的 Pixel 7，含觸控；用瀏覽器自己的觸控在圖上滑動只在 Chromium 中執行，透過它的 DevTools 協定送出）。

- 在[首席 agent 在團隊之外的協助](#首席-agent-在團隊之外的協助)裡，以開源 agent 當首席的測試只在 Harness Relay 自己的沙箱能運作的地方執行（macOS，以及裝了 bubblewrap、socat 與 ripgrep 的 Linux）。
- [安裝 Git](#安裝-git) 在各測試平台模擬伺服器回應，測試缺少 Git 與 Windows Git Bash 的流程。
- [`.github/workflows/e2e.yml`](../.github/workflows/e2e.yml) 會在每個候選版本發佈前（發佈 workflow 會呼叫它；正式版本一定在它最新的候選版本發佈之後），以及每個碰到它們依賴的檔案的 pull request 上（`scripts/ci-scope.ts`：只改文件、單元測試、桌面 app 或網站首頁的 pull request 不會跑，維護者開的（`MAINTAINERS`）也不跑，他們的改動由候選版本那次執行測試；手動執行一定會跑），推送到 `main` 時不跑，以 Node 24（唯一支援的主版本）在 Ubuntu、macOS 與 Windows 上用 Chromium 執行所有 spec：每一種都分成四個 job，各跑四分之一的測試（Playwright 的 `--shard=1/4` 到 `4/4`），讓每個 job 都能充裕地在 45 分鐘上限內完成。手動執行可以選擇其他瀏覽器；在本機則用 `E2E_BROWSERS=chromium,firefox,webkit`（[`playwright.config.ts`](../playwright.config.ts)）。在 Ubuntu 上它會安裝 Harness Relay 自己的沙箱需要的東西（bubblewrap、socat 與 ripgrep，以及讓 `/usr/bin/bwrap` 能建立 namespace 的 AppArmor 設定檔），在 Ubuntu 上先執行沙箱自己的檢查（`scripts/sandbox-check.ts`），並在那裡設定 `E2E_REQUIRE_RELAY_SANDBOX=1`，讓需要沙箱的測試失敗而不是跳過。
- 開源 agent 只在 macOS 與 Linux 上（Linux 需要 bubblewrap、socat 與 ripgrep）以完全存取以外的權限執行：在 Harness Relay 自己的沙箱不支援的 Windows 上，它們只能以完全存取執行，Linux 上的 OpenCode 也是。在那裡，與權限有關的測試會跳過它們並說明原因，其他測試以完全存取執行它們，而 [Harness Relay 自己的沙箱](#harness-relay-自己的沙箱)會檢查權限低於完全存取的對話不會啟動它們。在沒有這個沙箱的 Mac 或 Linux 電腦上，需要它的測試會跳過並說明原因（`E2E_RELAY_SANDBOX`，由 `global-setup.ts` 判斷一次）。
- 在 CI 上（`E2E_SYSTEM_CLIS=1`），每個 CLI 自己的測試在 Linux 上十一個都跑，在 macOS 與 Windows 上只跑 Harness Relay 在那裡的執行方式和 Linux 不同、而且它的假 CLI 看得出差別的 CLI（`support/clis/<cli>.ts` 的 `testedOn`，那裡寫了原因）；在其他系統上會跳過並說明在哪裡執行。**macOS**：五個開源 agent（Harness Relay 自己的沙箱在那裡由 Seatbelt 構成，OpenCode 只在那裡以完全存取以外的權限執行，還有 OpenHands 的終端機開關），以及代表有登入的六個 CLI 的 Claude Code，它們的假 CLI 在那裡做的事和在 Linux 上一樣。**Windows**：有登入的六個（Claude Code 沒有沙箱設定、Codex 沒有權限設定檔、Grok 的 `workspace` 設定檔、Antigravity 的家目錄以 `USERPROFILE` 傳給它、Copilot 的資料夾以 junction 連進來、Muse Code 的登入用複本，以及它的 PowerShell），OpenCode 與 Goose（用它們自己的 shell），以及 OpenHands（它的 PowerShell 終端機）；Cline 與 Pi 不在其中，它們在那裡只能以完全存取執行，和在 Linux 上以完全存取執行時一樣（[在 Windows 上是腳本的 CLI](#在-windows-上是腳本的-cli) 仍會在那裡啟動它們）。在本機沒有設定這個變數時，每個 CLI 的測試在每個系統上都跑；手動執行 workflow 並勾選 **every_cli**，macOS 與 Windows 上也會十一個都跑。
- OpenHands 在 macOS 上要在完全存取以外執行，需要沙箱裡的終端機：測試的伺服器會打開它的開關，而關掉開關的測試只在 macOS 上執行。
- OpenCode 在完全存取以下、經由沙箱對 gateway 連接埠的開放使用 Harness Relay 自己的工具，這個測試只在 macOS 上執行，也就是 OpenCode 能在完全存取以下執行的地方。
- [開源成員模型連線乾跑測試](#開源成員模型連線乾跑測試)中實際於沙箱執行的乾跑成功測試只在 Harness Relay 自己的沙箱能運作的平台執行（`needsRelaySandbox('pi')`：macOS，以及裝了 bubblewrap、socat 與 ripgrep 的 Linux），在 Windows 上會跳過；未設定模型來源的自訂模型錯誤、320–1280px 響應式版面（中英文）與 ≥44px 觸控目標測試在各平台皆會執行（觸控測試在 Firefox 跳過）。
- [在 Windows 上是腳本的 CLI](#在-windows-上是腳本的-cli)只在 Windows 上執行。
- [使用者自己執行的指令](#使用者自己執行的指令)只在 macOS 與 Linux 上執行它的指令（`/bin/sh`）；在 Windows 上，它唯一的測試檢查卡片說明那裡不能執行。
- [背景工作](#背景工作)在 Windows 上略過（沒有 `/bin/sh`；在 Windows 上背景工作只在 WSL2 裡執行，對這些測試來說那就是 Linux），只有新伺服器的那個測試會執行，檢查這一列說明不能使用；低於完全存取的測試只在 Harness Relay 自己的沙箱能運作的地方執行（macOS，以及裝了 bubblewrap、socat 與 ripgrep 的 Linux）。
- [團隊檢查](#團隊檢查)裡，未通過指令的測試和 hook 的測試在 Windows 上略過（那裡還不能執行指令檢查和 hook），在 Harness Relay 自己沙箱裡執行的兩個測試（一輪之後的指令，以及套用平行模式結果時的指令）只在那個沙箱能用的地方執行（macOS，以及裝了 bubblewrap、socat 和 ripgrep 的 Linux）。
- 在[安裝 CLI](#安裝-cli)中，Grok 的卡片在 macOS 與 Linux 上提供官方 bash 腳本，在 Windows 上提供它的 PowerShell 安裝程式；假的 npm 在每個系統上都照 npm 的方式安裝（macOS 與 Linux 上是連結，Windows 上是 npm 給程式的 `.cmd` shim）。
- 選擇資料夾視窗的測試只在 Linux 上執行：Linux 從 PATH 找它的視窗，假的視窗可以替代；macOS 與 Windows 以完整路徑開啟自己的視窗。
- 「對話沒有的資料夾碰不到」在 Windows 上跳過 Grok，因為它在那裡沒有沙箱（[各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md)）。
- Copilot 在 macOS、Linux 與 Windows 上都以完全存取以外的權限執行，就像它自己的沙箱一樣：它的假 CLI 遵守這次執行的設定給的政策，所以它的測試不需要執行測試的電腦上有沙箱。
- [要使用者做的步驟](#要使用者做的步驟)的手機測試在 Firefox 中跳過，因為 Firefox 沒有手機模擬；[用 / 挑技能](#用--挑技能)、[主動提議探索](#主動提議探索)、[重點閱讀](#重點閱讀)與[太複雜而無法排版的回答](#太複雜而無法排版的回答)的手機測試與[搜尋設定](#搜尋設定)的觸控平板測試也是。
- [密鑰與固定指令](#密鑰與固定指令)：三個固定指令的測試在 Harness Relay 自己的沙箱不能執行的地方會略過（Windows；CI 上沒有 bubblewrap 的 Linux 會失敗，`E2E_REQUIRE_RELAY_SANDBOX=1`），漏掉卡片的測試在 Windows 上略過：那裡不執行固定指令，Harness Relay 也就不會要卡片。
- [在手機上](#在手機上)在 Firefox 中跳過；其中用瀏覽器自己的觸控的測試只在 Chromium 執行（觸控透過它的 DevTools 協定送出）。
- Chromium 啟動時開著平滑捲動（`--enable-smooth-scrolling`，`playwright.config.ts`），和動畫開著的電腦一樣：GitHub 的 Windows runner 把動畫關了，Chromium 在那裡會讓每次平滑捲動都瞬間完成，[在手機上](#在手機上)就看不到團隊狀態列滑回失敗的成員。
- 在 Linux 上，瀏覽器用它當作 sans-serif 的字型畫 UI，和 CI 的 runner 一樣，不管這台電腦自己的 fontconfig 怎麼處理 UI 字型清單裡其他系統的字型名稱（[`support/fonts.conf`](support/fonts.conf)，當作 `FONTCONFIG_FILE` 給它，你自己設了的話就用你的）。否則，把 `-apple-system` 或 `Segoe UI` 對應到自己字型的電腦（例如把 Inter 設成預設字型的容器），會讓[在手機上](#在手機上)與[成員如何輪流發言](#成員如何輪流發言)量的輸入框上方那幾行文字偏離中間幾個像素。
- [修改對話的團隊](#修改對話的團隊)的新增成員卡測試，只在支援捲動驅動動畫的瀏覽器（Chromium、WebKit）檢查清單的陰影，因為其他瀏覽器沒有陰影：在 Firefox 中只檢查其餘部分。
- [複製與分享](#複製與分享)中透過 API 讀取剪貼簿的兩個測試只在 Chromium 執行，「沒有 gh」在 Windows 上跳過，分享頁的下載測試則在 WebKit 中跳過：Playwright 下的 WebKit 不會下載連結打開的任何東西（在沒有框架的頁面、以附件送出也一樣）。
- [檔案與修改](#檔案與修改)中附加資料夾的測試，在 WebKit 只檢查送出標籤的下載檔名而不下載，因為 WebKit 在 Playwright 下不會下載連結開啟的任何東西；WebKit 的資料夾選擇器會自己略過名稱以點開頭的資料夾，所以它的標籤可能只列出略過了 `node_modules`；空資料夾那一步在 WebKit 也會跳過。
- [回報問題](#回報問題)中讀取郵件連結的四個測試，在沒有 Navigation API 的瀏覽器中跳過；它的兩個觸控測試在 Firefox 中跳過，因為 Firefox 沒有手機模擬。
- [接手瀏覽器](#接手瀏覽器)在 Windows 上用 Playwright 的 Chromium 啟動對話的瀏覽器，而不是系統的 Chrome 或 Edge：它們在那裡的測試伺服器自己的家目錄下啟動不了（那裡沒有 AppData 資料夾）。

本機預覽情境使用 loopback 主機名稱，並把瀏覽器縮成手機寬度。WebKit 的本機驗證採用已兌換的票券、專屬隨機主機名稱及同 origin 的 Fetch Metadata。Linux CI 另啟用需 Docker 的面板測試：npm 的建置與後端、`Dockerfile` 應用程式、WebSocket 應用程式、終端機程式，以及 compose 應用程式。

## 沒有測到的部分

追問案例會驗證測試對話的實際發言成員和畫面上的回答者；模型的回答品質不在測試範圍內。

- **專案（程式裡叫 task group）的大部分情況。** 端對端測試有兩個，走過建立專案（新專案，從首頁的 ▾，或從群組轉成）、帶提醒的移進移出、成員的訊息與卡片（用 Claude Code 的假 CLI）、看板、訊息送達，以及改回一般群組；第三個走過專案資料夾、以「替我核准」在那裡工作而團隊在自己 worktree 裡的對話、成員的分享，以及使用者從修改卡的分享。離線測到的（`test/task.test.ts`、`test/task-api.test.ts`、`test/orchestrator-task.test.ts`、`test/task-web.test.ts`）：區塊的解析與每個區塊做了什麼（用標題或 id 找線、做不到的事與原因）、不在專案時區塊保留為文字、一個回合在什麼時候被告知什麼（任務有變才給、最新的訊息、離開的對話只告知一次）、首席 agent 從不把對話分類或建議移進移出專案、每個路由的伺服器檢查、刪除專案，以及哪些移動要提醒（`taskMove()`）。離線也測到：失敗的回覆什麼都不送、只寫給任務的回覆算有發言、自動任務開的對話和新議題不會加入專案而線底下的分支會加入，以及首席 agent 從不被要求把對話分到專案。專案資料夾離線測到的（`test/project-folders.test.ts`、`test/task-api.test.ts`、`test/orchestrator-task.test.ts`）：資料夾的檢查、對話帶著舊資料夾的檔案移進來、每次執行讀不到什麼、因密鑰或衝突被拒絕的分享，以及把專案的變更帶進對話的資料夾。端對端沒有測到：用觸控拖曳（那裡用對話的 ⋯ → **移到…**）、從群組或專案的 ⋯ 重新命名或刪除、分支對話框的說明，以及專案資料夾的這些：看板的**分享到專案**與它的拒絕和仍然分享、移進有資料夾的專案的對話、把專案的變更帶進另一個對話的資料夾，以及在資料夾功能之前建立的專案的**設定專案資料夾**；也沒有測真的 CLI 的沙箱是否讓執行讀不到其他對話的資料夾（它們和其他受保護路徑一樣交給 CLI）。
- **在背景時的重點閱讀。** 只有頁面位於前景時（`document.visibilityState`）對話才算讀過；Playwright 的頁面一直在前景，所以頁面在背景的情況由 `test/focus.test.ts`（`recordsRead()`）與 `bend/focus.bend` 涵蓋。
- **新 CLI session 收到的複製紀錄。** 瀏覽器測試驗證選定的對話紀錄；協調器與提示詞測試檢查歷史紀錄的界線、新 session id，以及哪些問題仍待回答。

- **伺服器環境變數裡的金鑰，每個 CLI 拿到哪些的大部分。** 端對端測試列出 Claude Code、Codex 與 Grok 被擋下的金鑰，檢查 Claude Code 與 Grok 的執行，並把一個金鑰傳給 Claude Code（沒有檢查 Codex 的執行）。離線測試（`test/agent-env.test.ts`）涵蓋：六個有登入的 CLI 各自保留自己的金鑰、Codex 保留它的 `config.toml` 指定的、開源 agent 維持原樣、預設以外的帳號、GitHub 與雲端的 token 和網址類的變數從不擋下，以及清單在重新啟動後仍保留。
- **交接的視窗，以及完全存取以下的畫面串流。** 沒有 spec 會開出顯示在執行 Harness Relay 的電腦上的視窗（它以無頭模式開啟，`RELAY_HEADLESS_WINDOWS`），也沒有在視窗中通過 CAPTCHA：它的啟動參數與環境變數、在哪裡提供，以及交接的票在 `test/handover.test.ts`，並在 Mac 上手動試過（視窗開在那個網頁、`chrome://` 頁面與檔案會被送回、新分頁會被關閉、視窗關閉後登入的 session cookie 還在）。spec 也沒有在面板中回答新主機的詢問、真正的輸入法組字（它們直接插入文字）、貼上，或會把瀏覽器當成自動化瀏覽器的網站。
- **WSL2 裡的背景工作。** CI 不在 WSL2 裡跑端對端測試，桌面 app 在那裡的檢查（`--smoke-test-wsl`）也不啟動背景工作。[`jobs.spec.ts`](specs/jobs.spec.ts) 和在 Harness Relay 自己的沙箱裡的工作管理者，是在 GitHub 的 Windows runner 上手動試的（2026 年 12 月 2 日：WSL 3.0.5、Ubuntu 24.04），分別在 interop 開著與照桌面 app 設定的發行版裡（[沙箱 → 已測試的範圍](../docs/sandboxing.zh-TW.md#已測試的範圍)）。
- **真正的 Cua 電腦，以及安裝 Cua。** spec 用的是假的 `cua`；安裝 Cua 要從 GitHub 下載發行版，`test/computer.test.ts` 則改用替身壓縮檔。真正的電腦用 HTTP API 與介面手動試過：在 Linux arm64 上（Docker，gVisor 改用 runc），由真正的 Claude Code 與 Codex 操作（開終端機、輸入並執行指令、可編輯模式下的核准），也從卡片在面板中接手交接；在 Apple silicon 的 macOS 上，由 Cua 自己的 Linux 虛擬機建立電腦；在 Parallels 裡的 Windows 11 on Arm 上，從設定安裝了 Cua，但沒有虛擬化時它的 WSL 2 執行環境無法啟動，真正的 Claude Code 收到這個結果後說明了原因。設定頁下載桌面映像檔用真正的 `cua` 0.31.2 在 Linux x64 的 Docker 上試過：從 cua 的記錄讀出的進度一直到映像檔的 1,401 MB，接著記錄下來，之後的 `sb create linux` 沒有再下載；在 macOS 和 Windows 上由同一次下載準備 Cua 自己的 Linux 虛擬機，則沒有試過。移除 Cua 用真正的 `cua` 試過：在 Linux arm64 上，Cua 的家目錄裡還有另一個沙箱時（它和它用的映像檔都保留下來），以及沒有時（先刪除電腦，再從 Docker 移除 Cua 的輔助容器與映像檔，之後從頭重新安裝 Cua 並建立電腦）；在 macOS 上還留著另一個伺服器的電腦，所以 Cua 的 Linux 虛擬機保留下來。spec 沒有試過慢速連線下面板的畫面，以及手機在畫面上的觸控。經過 Harness Relay 代理的 Cua 自己的檢視器（cua-spacesd 的頁面，Cua 0.31.2）在 Apple silicon 的 macOS 上手動試過，用 Playwright 操作 Chromium：觀看時，點擊和在終端機裡打的字都沒有送到；接手後分頁重新載入，在裡面打的指令執行了；交還後它重新載入回到觀看，打字又送不到，在不讓它重新載入的分頁裡也一樣，代理結束了它的串流。升到 Cua 0.31.7 與退回，用真正的 `cua` 在 Apple silicon 的 macOS（Cua 的虛擬機）與 Linux arm64（Docker，gVisor 改用 runc）上手動試過：設定頁在 0.31.2 上**更新**並把它保留在 `cua.previous`、建立並使用電腦（macOS 上由真正的 Claude Code 操作：截圖、指令、上傳、下載、開網頁）、面板、關機與喚醒、經過代理串流的 Cua 檢視器（macOS）、電腦開機時**退回**、那台電腦在 0.31.2 下喚醒並使用（檔案都在），以及再次**更新**並保留 0.31.2；Windows 上沒有試，那裡的虛擬機沒有給 Cua 的 WSL 執行環境虛擬化。升到 Cua 0.31.22 在 2026 年 12 月 13 日用同樣的方式試過，在 Apple silicon 的 macOS（Cua 的虛擬機，gVisor）與 Linux arm64（Docker，gVisor 改用 runc）上，透過 HTTP API，agent 的工具則直接呼叫 `cua mcp`：設定頁在 0.31.7 上**更新**並把它保留在 `cua.previous`、下載桌面映像檔、建立電腦（macOS 上 10 秒，Linux 上 6 秒）、用過它的每個工具、把檔案傳進去再拿回來、面板的畫面、接手與輸入、經過代理串流的 Cua 檢視器（macOS）、關機與喚醒（macOS 上 4 秒，Linux 上不到半秒，開著的程式都還在）、容器被停止後重新啟動（macOS：7 秒，從頭開機，檔案都在）、從設定刪除，以及電腦開機時**退回**（Linux）；Windows 上沒有試。Harness Relay 旁邊的電腦（`RELAY_COMPUTER`）在這裡只用假的 `cua` 測；Docker 映像檔旁邊真正的 Cua 桌面由 `scripts/docker/check.ts --offline` 在 Docker workflow 裡測（[用 Docker 執行 → 測試過什麼](../docs/docker.zh-TW.md#測試過什麼)）。
- **會議筆記的大部分。** spec 檢查「結束並整理」對話框與「匯入逐字稿」檔案上傳，不涵蓋即時錄音：錄音、轉文字與語者分離需要麥克風、螢幕與語音模型，離線測試做不到。改在離線測試中涵蓋（`test/meetings.test.ts`、`test/orchestrator-team.test.ts`）：每種格式與語言的整理提示、對話還沒有團隊時只由首席成員整理（不設計團隊、以它的 CLI 命名；已有團隊、設計等待確認、對話忙碌或首席 agent 無法執行時不會；執行沒開始時復原），以及不論摘要怎麼送出（排進佇列、由設計的團隊整理、回答問題之後、按「繼續」、重新啟動之後）對話都依摘要改名，但不蓋過使用者取的標題。
- **長期記憶的大部分。**端對端測試檢查記下、提供、擱置、還原、釘選與整理記憶，新安裝時就是開啟的，以及關閉記憶。以下情況在離線測試中涵蓋（`test/memory.test.ts`、`test/orchestrator-memory.test.ts`）：修正與 forget、等使用者確認的記憶（需確認）、使用者自己的記憶不讓 agent 改動、只適用一個資料夾的記憶、每個 session 只提供一次、自動整理與它的變更遵守的規則。
- **發布到真的 Render 與 Neon**：spec 用的是它們 API 的替身；以及透過 UI 發布後端、`Dockerfile` 或含 PostgreSQL 的 compose 檔（Neon 專案、用 `psql` 執行的初始化腳本、改寫的環境變數），這些由 `test/publish.test.ts` 用替身與真的 git 測試，`test/publish-initdb.test.ts` 用假的 Docker 測試（真的 `psql` 已手動試過）。
- **主動提議探索的大部分。** 端對端測試檢查新安裝時就是開啟的、關掉再開啟它、立即找、附原因標為沒興趣、從收件匣探索、不先問就探索，以及讀取使用者自己的一段 Claude Code 對話。以下在離線測試中涵蓋（`test/suggestions.test.ts`、`test/outside-history.test.ts`、`test/orchestrator-suggestions.test.ts`、`test/suggestions-web.test.ts`、`test/alerts.test.ts`、`test/cli-version.test.ts`）：自己執行的查看（累積足夠的新內容、一天最多一次）、關閉時停止進行中的查看、查看失敗、等待中提議的上限、其他每個 CLI 的讀取器（Codex、Grok、Antigravity、Copilot、Muse Code 與開源 agent：各自把對話放在哪裡、讀什麼、略過什麼）、依執行回報的 session id（`cli_sessions`）略過 Harness Relay 自己的執行，以及什麼都不標記的 CLI 依對話的時間略過、CLI 的資料庫旁邊不留下 `-wal` 或 `-shm`、遮掉的密鑰、探索對話使用的資料夾、推播通知，以及頁面自己的提示音與通知。真正的首席 agent 提議的主題值不值得探索，這裡沒有測試。
- **密鑰與固定指令的大部分。** 端對端測試只用 Claude Code 的 fake 提供密鑰、儲存試跑並分享固定指令、從待送出匣送出一次執行、從卡片和待送出匣核准改過的程式碼、確認會發布的指令的試跑、在卡片上停止執行中的指令（目前為止的輸出收起來），以及建立只執行指令的提議自動任務（自動任務到時間執行指令的部分，連同它的說明與核准，在離線測試裡）：區塊是伺服器讀的純文字，所以每個 CLI 的回覆讀法都一樣。只有回覆漏掉、再問 agent 一次補上的卡片，是用每個 CLI 在完整權限下測（Windows 上不測，那裡不會要卡片）；補問後仍缺的部分（Harness Relay 自己的密鑰卡片、沒有指令的腳本的提示，以及只告訴 agent 一次）、pass 記號、補問那次執行被停止，以及不補問的自動化執行，由離線測試涵蓋（`test/orchestrator-handoffs.test.ts`），哪些檔案算這種腳本也是（`test/handoff-gaps.test.ts`）。離線測試涵蓋：區塊的各種寫法與哪些留作文字、遮蔽、儲存區（`test/handoffs.test.ts`），執行的沙箱、環境、密鑰檔與續期的值、執行中回報的內容、以 0 結束的執行被擋下的主機（以及卡片上的警告），以及在真的儲存庫上的鎖定（`test/fixed-commands.test.ts`），鎖定失效、自動任務的固定指令和它的各種結果（`test/orchestrator-handoffs.test.ts`），以及路由（`test/handoffs-api.test.ts`）。任何 agent 自己的沙箱都讀不到執行中的密鑰檔，靠的是轉接器（`agentProtectedReads()`），沒有在端對端測試裡試過。
- **步驟卡片的大部分。**端對端測試只用 Claude Code 的假 CLI 給步驟：區塊是伺服器讀取的純文字，所以每個 CLI 的回覆都以同樣的方式讀取。離線測試涵蓋：區塊的各種寫法與留作文字的情況（`test/steps.test.ts`）、平行與接力模式、只有步驟的回覆、旁邊的提問標記、重新啟動後的勾選與送不出去的回答（`test/orchestrator-steps.test.ts`）、路由拒絕的請求（`test/steps-api.test.ts`），以及分享頁面、複製與對話紀錄中的步驟（`test/steps-web.test.ts`）與 AgentsView 中的步驟（`test/agentsview.test.ts`）。
- **用 `/` 挑技能的大部分。**[`skills.spec.ts`](specs/skills.spec.ts) 在有團隊的對話裡挑內建的 doctor，桌面與手機各一次，在自己設定的團隊、新對話與既有對話的自動任務裡挑兩個工具庫的技能（自動任務儲存時的設計會確認，再執行一次），在新自動任務與新專案裡各挑一個。CLI 自帶的技能（假 CLI 一個都不列）、還沒有團隊的對話、接力執行各回合中的多個技能、確認為自己設定的團隊替訊息做的設計（端對端測試是拒絕它）、拒絕自動任務的設計或對話在等待時被拒絕儲存、首席成員沒分配或沒有成員在該 CLI 上的技能、佇列有訊息或有成員在等回答時選單不開、團隊忙起來時已選的技能等著、編輯或重試帶技能的訊息，以及它提問時的略過問題，改由離線測試涵蓋（`test/skills.test.ts`、`test/orchestrator-skills.test.ts`）。
- **實機手機與正式網域。** 訊息複製測試在桌面瀏覽器使用 iPhone 的瀏覽器識別字串。要確認原生 App 貼上時選擇哪種剪貼簿格式，需要 iPhone 或 iPad 實機。遠端模式則用手機寬度與測試用 HTTPS 設定驗證。手機本身、DNS、憑證與代理仍需在部署環境中確認。真實 Docker 另有獨立檢查 `npx tsx scripts/preview-runtime-check.ts`，也在 Linux CI 執行。
- **完全存取下團隊做出的容器自動開始。** spec 試了自動開始的網頁，以及在完全存取以外會等待的 Dockerfile；完全存取下哪些模式會自動開始，由 `test/webPreview.test.ts` 測試。
- **Windows 與 macOS CI 上的容器預覽。** 它們的真實 Docker 測試在 Linux CI 與手動（macOS 上用 OrbStack）執行；經 Windows 具名管道的 Engine API 尚未試過。其他地方用模擬的串流測試面板的終端機。
- **團隊檢查的大部分。**端對端測試檢查編輯器、受保護路徑、指令與 hook，需要 CLI 時用 Claude Code 的替身。以下情況由離線測試涵蓋：commit 格式、平行模式成員的 worktree、停下來問使用者的一輪、首席 agent 審閱讀到結果、沒人看著的自動任務那一輪、範本的清單複製進對話、改到設定而擋下的指令、重新檢查時在背景執行指令，以及套用平行模式結果時在檢查樹裡（連進依賴）執行的指令，都在離線測試裡（`test/orchestrator-checks.test.ts`、`test/checks.test.ts`、`test/checkCommands.test.ts`），各 CLI 寫入受保護檔案也是（檢查讀的是磁碟，不管是誰寫的）。指令能開的兩個開放（macOS 的所有本機連接埠、Linux 的所有 Unix socket）只有手動試過，因為 `scripts/sandbox-check.ts` 不會執行檢查的指令。
- **每個 CLI 在兩個對話同一個資料夾時的情形，以及之後的事。**端對端測試讓 Codex 在團隊自己的 worktree 裡執行；每個 CLI 都能在 worktree 裡寫入，由[平行模式](#檔案與修改)的測試涵蓋。那裡的團隊檢查、首席 agent 審閱、倒回時丟掉它、多個資料夾、巢狀的 repository，以及自動任務在那裡的執行，由離線測試涵蓋（`test/orchestrator-workspace.test.ts`、`orchestrator-folders`、`orchestrator-checks`、`orchestrator-review`、`orchestrator-schedule`）。
- **實際安裝 Git。** 對話框測試模擬缺少 Git 與安裝程式的回應。`test/git-install.test.ts` 用替代程序確認各平台的安裝方式。
- **其他 CLI 的「直接送進進行中的回合」。**只有 Claude Code 與 Codex 的假 CLI 會把訊息收進進行中的回合；Grok 的 `x.ai/interject`、Antigravity 再送的 `session/prompt`、Goose 的 `_goose/unstable/session/steer` 與 Pi 的 `steer` 只在離線測試裡（`test/steer.test.ts`，共用 ACP 回合的 hook 在 `test/acp-turn.test.ts`），協調器在各模式的規則（平行模式要嘛全部、要嘛都不送）則用它的假 runner 測（`test/orchestrator-steer.test.ts`）。還沒有任何真正的 CLI 在測試裡收過這樣的訊息，實機測試也還沒有。
- **互動指令的大部分。**端對端測試從卡片啟動指令、隱藏輸入、回答它的密碼小幫手、取消它，並送出它的輸出。以下改由離線測試涵蓋（`test/interactive.test.ts`、`test/orchestrator-handoffs.test.ts`、`test/handoffs-api.test.ts`）：區塊的規則、工作目錄（從不替使用者選好；列出它的設定檔、hooks 和安裝的程式，多了別的或其中有改變時拒絕啟動）、自動化執行提議的卡片與別的對話的卡片、時間上限、資料夾的密鑰遮蔽、拒絕小幫手的問題，以及伺服器停止時留下的執行。真正的登入（`gcloud`、`npm login`）、`sudo -A`，以及透過小幫手的 ssh 與 git，都沒有端對端試過。
- **真正的首席 agent 判斷什麼是安全的（「替我核准」）。**假的首席 agent 依指令核准或標記；審查讀到什麼、何時不送審、時間限制、同時執行幾個，以及自動任務的執行，都在離線測試中涵蓋（`test/approvalReview.test.ts`、`test/orchestrator-approve.test.ts`、`orchestrator-schedule`）。真正的模型會怎麼決定，沒有測試。
- **版本太舊而不能執行的 CLI，大部分情況。** 端對端測試讓 Codex 的假程式變舊，檢查設定、側邊欄與它的回合。改在離線測試涵蓋（`test/cli-version.test.ts`、`test/providers.test.ts`、`test/usage.test.ts`、`test/cli-install-web.test.ts`）：版本的比較、最低版本與驗證過的版本及使用指南的對照、每個程式只讀一次版本、其他每個 CLI 的執行都一樣被拒、它的用量、模型、登入與登出都不去問，以及 Harness Relay 自己安裝的那份的**更新**。在太舊的 CLI 上按**安裝**或**更新**會真的下載它，所以沒有 spec 這麼做；真正的 Codex 0.27.0，以及從卡片安裝新版的 Codex，是手動試過的。
- **CLI 本身。**假 CLI 檢查的是 Harness Relay 這一端的協定；[實機測試](#實機測試)會手動試用真正的 CLI。CLI 改變它的輸出時，由轉接器測試錄下來的訊息（`test/claude.test.ts`、`test/codex.test.ts`、`test/grok.test.ts`、`test/antigravity.test.ts`、`test/copilot.test.ts`、`test/muse.test.ts` 與開源 agent 的測試，後面這些重播從真正的 CLI 錄下的訊息）以及在 app 中試用真正的 CLI 發現；那些錄音是 adapter 當初所依據的版本，所以 CLI 的新版本要用 `scripts/cli-check.ts` 對真正的 CLI 手動檢查（[開發者指南「檢查 CLI 的新版本」](../docs/developer-guide.zh-TW.md#檢查-cli-的新版本)）。真的 CLI 是否只把 gateway 的權杖（HTTP MCP server 的 header）留在記憶體中，要用 `scripts/mcp-headers-check.ts` 手動檢查，不在這裡：假 CLI 只顯示 Harness Relay 把它放在 header 裡、不在任何參數中。
- **CLI 自己的沙箱。**Claude Code、Codex、Grok、Copilot 與 Muse Code 的假 CLI 是從 Harness Relay 給它們的設定，推算它們 CLI 的沙箱會允許什麼（Copilot 的從這次執行的設定推算，並且像 Copilot 那樣，用這些設定給的政策回答 `/sandbox policy`）；只有包住開源 agent 的 Harness Relay 自己的沙箱是真的。真正的 CLI 在完全存取以外不會寫到對話的資料夾之外，由實機測試（`live/sandbox.spec.ts`）試用。
- **AgentsView 本身。**它是 [`sessions.spec.ts`](specs/sessions.spec.ts) 中的替身伺服器，只回應 Harness Relay 的請求，從不讀 session 檔。真正的 AgentsView 是否在 Harness Relay 的執行留下 session 的地方讀到各 CLI 自己的 session、用的是不是 Harness Relay 連結的 id（包括 Copilot 的 `session-state` 與 Muse Code 的資料資料夾，在各 CLI 平常的家目錄，以及透過使用者說明中專用 AgentsView 的 `config.toml`），並把它們放在討論串底下，是用 AgentsView 0.46.1 手動試過的（Copilot 與 Muse Code 也用 copilot 1.0.109 與 muse 1.4.18 透過它們的 adapter 在 Linux 與 Windows 上寫的 session 試過）。
- **GitHub 對 gh 的真正登入。** 分享對話框的登入跑的是假的 `gh`，它印出一組代碼後等測試核准；gh 真正的裝置登入只用手動檢查過（沒有終端機時它會印出代碼與 `github.com/login/device`，不會開瀏覽器），沒有經過 GitHub 的核准。
- **真正的 GitHub 與網站上的分享頁。**測試從儲存庫的 `site/` 與測試自己的 gist 打開分享頁，都用真正的網址但由測試攔截：GitHub 原始檔主機與 API 本身（它們的快取與限制、改了名稱的帳號）和發布出去的網站沒有測，WebKit 中的下載也沒有；分享頁曾用使用情境的分享在 Chromium、Firefox 與 WebKit 中對真正的 GitHub 手動試過。gistpreview.github.io 上的連結（分享頁出現之前的分享）沒有打開。分享連結的 Worker 在測試裡透過它的 handler（`handle()`）執行，不是在 Cloudflare 上，也沒有請真正的連結預覽（Apple、Slack、社群網站的）來讀：曾在這台電腦上提供 handler，用 macOS 的 LinkPresentation 手動畫出預覽。
- **長時間追蹤的目標。**執行失敗後的重試（5、30、120 分鐘）、被重新啟動中斷的執行，以及排程本身的時間，是在單元測試中用假時鐘測的（`test/orchestrator-tracking.test.ts`）；端對端測試只用**立即執行一次**跑一次追蹤目標的排程。
- **真實 OAuth 服務帳號。** 常用 App 透過服務替身測試授權與權杖交換。Teams 的瀏覽器測試會透過本機 Graph PowerShell 替身直接讀取資料，並在使用者確認後發文。單元測試也涵蓋 Drive 與 Teams 的讀取工具，以及既有 Slack 授權的更新。瀏覽器使用 Microsoft 登入與 Graph 的替身，以及 Google OAuth 頁面與 Docs API 的替身（[用 OAuth 登入的帳號](#用-oauth-登入的帳號)）；裝置代碼、貼上網址、被拒或過期的登入、權杖代理的更新、帳號移除後才回來的更新，以及透過 Graph 和用權杖透過 Google 的 CalDAV 使用的行事曆工具（對 Google 登入與 CalDAV 的替身），在 `test/oauth.test.ts` 中測試；透過 XOAUTH2 的郵件工具、郵件觸發與 IDLE、被拒的權杖的更新、為郵件登入的權限範圍、Google 的漸進式同意與 Gmail，在 `test/oauth-mail.test.ts` 中測試。在瀏覽器裡，透過登入的郵件只有登入與測試（沒有 agent 讀信或寄信），而且是以純 TCP 連到替身。這些測試不登入真的帳號：真的 Google 帳號（它的行事曆，以及 Gmail 接受它的權杖）是手動試過的，見架構文件的已知限制；Microsoft 的還沒有。
- **真正需要登入的 MCP 伺服器，以及它們登入的其他方式。** [需要登入的 MCP 伺服器](#需要登入的-mcp-伺服器)只對替身登入，而且只把權杖交給 Claude Code 的假 CLI（每個 CLI 怎麼拿 HTTP 伺服器的標頭，是[除了 prompt 之外交給各 CLI 的東西](#除了-prompt-之外交給各-cli-的東西)測的）。探索的其他形式（well-known 網址、OpenID 的中繼資料、challenge 的權限範圍）與它失敗的情形、各種拒絕（沒有 S256 的 PKCE、沒有註冊、別的資源或伺服器路徑上層的中繼資料、別的發行者、連到別台電腦的純 http、不要求登入的伺服器）、不在這台電腦上的伺服器（只連網際網路上的位址，用替身查詢位址，並固定連到查過的位址）、RFC 9207 的 `iss`、對兩個替身的混淆攻擊（冒充伺服器的中繼資料指向另一台授權伺服器的頁面：先經過確認，它的授權碼也絕不會送到冒充的權杖端點）、為另一個重新導向網址或在更新拒絕用戶端後重新註冊、用戶端密碼（登入、更新與撤銷時用 Basic 或放在表單）、貼上網址、沒有更新權杖的登入、其他原因的更新失敗、十分鐘以內的權杖、沒有拿到伺服器或用 Antigravity 的成員、主機規則、太大的回應或太長的權杖、撤銷失敗、登入取代舊登入時撤銷舊的更新權杖、移除伺服器或改網址、探索進行中時的等待上限，以及重新啟動，都在單元測試中測試（`test/mcp-oauth.test.ts`、`test/orchestrator-mcp-oauth.test.ts`）。
- **觸發的檢查頻率、行事曆來源、CI 執行，以及團隊自己寫的檔案。** [自動任務](#自動任務)用**立即檢查**來檢查，GitHub 只透過假的 `gh`（它的 pull request；從不連到真的 gh 與 GitHub）；每 2 分鐘一次、失敗後放慢、重新啟動後保留的狀態、團隊在資料夾裡寫的檔案（不會再啟動一次執行），以及兩個檔案樣式以外的多件要等的事（不同來源一起、各自的錯誤與放慢、同一次檢查送出兩則訊息、IMAP IDLE 只要求其中一件），在 `test/orchestrator-watch.test.ts` 中用假時鐘測試，IMAP 的部分（UIDVALIDITY、條件、一次很多封）在 `test/watch.test.ts`，即將開始的行程（對 CalDAV 行事曆替身，也包括會展開重複行程的，以及透過 OAuth 的）、失敗的 CI 執行（對 gh 的替身），以及還在寫的檔案在 `test/watch-sources.test.ts`，IMAP IDLE（在資料夾中等待的連線、重新開始與重新連線）在 `test/idle.test.ts`，沒有端對端測試。
- **真實服務帳號與郵件伺服器 TLS。** 單元測試使用本機未加密的 IMAP、SMTP 與 CalDAV 替身。若 STARTTLS 回應後還跟著其他資料，會在啟動 TLS 前拒絕（`test/connectors.test.ts`）。找得到 Chromium 時，瀏覽器工具會使用真的 Chromium 測試（`test/browser.test.ts`）。端對端測試透過 Claude Code 的假 CLI 經由 stdio 呼叫 `mail_send`，Codex、Copilot 與 OpenCode 則經由本機 HTTP 呼叫。Claude Code 的假 CLI 也會透過郵件、行事曆、瀏覽器、Google Drive、GitHub、Obsidian、Notion 與 Heptabase 工具讀取資料。Google 文件與 Slack 案例則涵蓋確認後寫入。確認流程使用本機替身或暫存筆記庫，不需要真實的雲端帳號。
- **Muse Code 在暫存資料夾中的行為。** 真正的 Muse Code 的沙箱讓它的指令寫入暫存資料夾（`/tmp`、macOS 的 `/private/var/folders`）；它的假 CLI 不會這樣，因為測試的資料夾都在暫存資料夾裡，否則寫到工作區之外的每個檔案都會不經詢問就寫入。
- **CLI 真正的方案用量。**[方案用量](#方案用量)用替身的回答檢查 Harness Relay 這一邊；真正 CLI 的回答由 `test/usage.test.ts` 中從它們錄下的回答涵蓋（Antigravity 的照 agy 1.5.8 的型別，以及 agy 1.5.14 對一個額度都還沒用的 Google AI Pro 帳號的回答），沒有 live 測試問真正的 CLI。未登入時替身 agy 會立刻以錯誤回答 `/usage`，真正的則會在 stderr 要求登入並等待（單元測試的替身會這樣做）。錯誤訊息與面板的 zh-TW 文字由 `test/usage-web.test.ts` 涵蓋，不在這裡。
- **捲到對話最後的平滑捲動。**[捲動對話](#捲動對話)檢查箭頭把對話帶到哪裡，以及減少動態效果時立刻到達，不檢查平滑捲動途中的樣子。在最後展開訊息的某個部分、底下又多了內容時出現的箭頭，只有 `test/chat.test.ts` 測到；手機上的對話是用程式捲動，不是用手指。
- **使用導覽各張圖的樣子。**[使用導覽與主題](#使用導覽與主題)檢查歡迎圖的各個部分、尺寸、動畫與最後的狀態，以及每個主題都有一張沒有文字、最後會靜止的圖；它在淺色與深色、兩種語言、桌面與手機上的樣子，以及逐格的動畫，則是用眼睛確認的。
- **首頁 logo 動畫的流暢度。**[首頁](#首頁)檢查它只動 `transform` 與 `opacity`、只播一次；它由 Chrome 的 compositor 執行、頁面畫好之後不再重新排版或繪製，則是在 Chrome 的 trace 中手動確認的。團隊設計卡片上、組隊完成前不停旋轉的 logo 也一樣（[新對話與首席 agent 的團隊](#新對話與首席-agent-的團隊)檢查它沒有任何元素同時有兩個 `transform` 動畫，那樣 Chrome 兩個都不會交給 compositor）：它不再每一格都重新計算樣式，是手動量測的（Chrome 的 `RecalcStyleCount`，兩圈旋轉放在同一個元素上時每秒約 60 次）。app 的載入標示（`LogoSpinner`）也一樣：[agent 回答前做了什麼](#agent-回答前做了什麼)檢查只有它軌道的旋轉在動；同時十個時，頁面重新計算樣式的次數和沒有時差不多、也不重新排版，是手動量測的（兩秒內的 `RecalcStyleCount` 與 `LayoutCount`）。
- **推播通知與系統本身的通知。**[通知與提示音](#通知與提示音)用替身記錄它們；推播需要真正的推播服務（Google、Apple 的…），所以伺服器這一端（訂閱、加密、簽章、送出與保留什麼）由單元測試涵蓋（`test/push.test.ts`、`test/alerts.test.ts`、`test/push-api.test.ts`），頁面這一端由 `test/alerts-web.test.ts` 涵蓋，service worker 的處理程序則以替身的 `self` 由 `test/sw.test.ts` 涵蓋；瀏覽器向推播服務訂閱、真正的推播送到手機，則沒有任何測試走過。
- **OpenCode 與 Goose 的 token 和費用。** Harness Relay 從這兩個 CLI 自己的 SQLite 資料庫（`opencode.db`、`sessions.db`）讀取，它們的假 CLI 不保存這些資料庫，所以在這裡它們的回覆不顯示用量；轉接器的測試（`test/opencode.test.ts`、`test/goose.test.ts`）會對照真正 CLI 寫法寫成的資料庫跑完整的回合。
- **開源成員模型連線乾跑測試的大部分邊界情境。** [`open-dry-run.spec.ts`](specs/open-dry-run.spec.ts) 以 Pi 的假 CLI 驗證真實沙箱 UI 流程；完整涵蓋五位開源成員（`opencode`、`goose`、`cline`、`openhands`、`pi`）、自訂端點、回覆與錯誤訊息的金鑰遮蔽、同成員單一執行緒 409 鎖定、取消、逾時、`shutdown()` 與 `clearRunTmp()` 清理 `dryRunCwdRoot()` 則由離線單元測試 `test/open-dry-run.test.ts` 與 `test/bend-verify.test.ts`（對照 `bend/open_dry_run.bend`）完整涵蓋。
- **真正的首席 agent 會指出什麼。** 假首席 agent 的審閱總是標出第一則回覆開頭的幾個字；真正的模型給的 highlight 與下一步值不值得讀，這裡沒有測。它的 prompt，以及怎麼檢查它的回答（回覆裡沒有的引用會被拿掉、不認得的類型、上限），在單元測試中（`test/reviewer.test.ts`、`test/orchestrator-review.test.ts`）。
- **真正手機上的滑動。**[在手機上](#在手機上)大部分的滑動觸控事件是從頁面本身送出的，所以瀏覽器不會跟著捲動；有一個測試送出 Chromium 自己的觸控，瀏覽器會判斷點到哪裡並跟著捲動，但沒有測試有手機自己的手勢或觸控處理：從螢幕最邊緣開始的滑動（手機可能留給「返回」用），以及 Android 的 Chrome 從手指移動多遠開始送出移動事件（約 8dp；手指底下可捲動的區塊在它第一次移動時量），都沒有測試。手機自己的資料夾選擇器也沒有：測試讓瀏覽器帶著手機的 user agent，但選擇器仍是 Chromium 或 WebKit 自己的，所以哪些手機瀏覽器會有**資料夾…**，只在 `test/attachments-web.test.ts` 依它們的 user agent 檢查。
- **真正安裝沙箱需要的元件。**[沙箱需要的元件](#沙箱需要的元件)由測試代替伺服器回答：不會執行任何套件管理工具、sudo、pkexec 或 AppArmor。`test/sandbox-setup.test.ts` 涵蓋 Harness Relay 執行的東西（固定的腳本、它的環境變數、取得系統管理員權限的方式），並用 apt-get 與 apparmor_parser 的替身真的執行那個腳本；套件與桌面 app 的 Node.js 則在 Linux 與 macOS 上，透過打包好的桌面 app 與 `npm start` 的對話框真的裝過（[各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md#由-harness-relay-安裝它們需要的東西)）。
- **從設定頁真正的安裝。**[安裝 CLI](#安裝-cli) 用的是假的 npm 安裝與更新，不會連到 npm 套件庫、官方腳本或 uv，也不會連到 nodejs.org：PATH 上沒有 npm 時把 Node.js 官方版本放進 CLI 資料夾、再安裝 Claude Code、Codex 或 Copilot，由 `test/cli-install.test.ts` 涵蓋，它們的程式用那份 Node 啟動，由 `test/winLaunch.test.ts` 與 `test/process.test.ts` 涵蓋，並在 macOS、Linux 與 Windows 上手動試過。`test/cli-install.test.ts` 用假的電腦涵蓋 Harness Relay 交給它們的東西（參數、環境變數、資料夾，Windows 上的也有），每個 CLI 真正的安裝則在 Linux 上手動試過（Windows 的安裝程式還沒在 Windows 電腦上試過）。在 Windows 上，更新時若還有程式從資料夾執行中，Harness Relay 會重試幾秒再把資料夾移到旁邊，這一點沒有測到：`test/cli-install.test.ts` 在 macOS 與 Linux 上測了移不到旁邊時什麼都不改。
- **桌面 app 自己的選單。**[語言](#語言)檢查 app 視窗裡的頁面（user agent 裡有 Electron）會把它的語言告訴伺服器；app 本身（Electron）不在這裡執行。伺服器轉送什麼、app 記住什麼，由 `test/app.test.ts`、`test/desktop-supervisor.test.ts` 與 `test/desktop-app.test.ts` 測試，選單換語言則在 app 裡手動確認過。
- **端點模型的上下文長度在執行中的作用。** [設定](#設定) 測儲存時會讀取它、並以使用者填的優先；各轉接器據此寫入的內容（OpenCode 的 `limit` 與清理、Goose 的 `context_limit` 與環境變數、Pi 的 `contextWindow` 與壓縮、OpenHands 的 condenser、Codex、Claude Code、Grok 與 Copilot 的設定）由轉接器自己的測試檢查，因為假 CLI 不會壓縮。測試伺服器預設的端點 `e2e` 是沒經過模型檢查就設定的，所以它的執行拿不到上下文長度。
- **成員自己的上限在執行中的作用、首席 agent 依形狀回答，以及以 interrupt 停止 Claude Code。** 團隊編輯器的上限欄位由範本與團隊的測試檢查，但沒有假 CLI 會依上限或 JSON 形狀行動：各轉接器傳出的內容（`--max-budget-usd`、`--max-ai-credits`、`GOOSE_MAX_TURNS`、`steps`、`--json-schema`、`outputSchema`）與 Claude Code 在結束程序前的 interrupt 由單元測試涵蓋（`test/orchestrator-budgets.test.ts`、各轉接器的測試）。透過 Grok、Antigravity、Goose 與 Pi 的引導也由單元測試涵蓋（`test/steer.test.ts`）；只有 Claude Code 與 Codex 的假 CLI 會在回合中接收訊息。
- **「檔案」面板大部分的拒絕情況。** spec 測試了儲存時檔案已有較新版本、有任務在資料夾寫入時儲存，以及新檔案用了不合法的名稱；其他的在離線測試中涵蓋（`test/fileEdit.test.ts` 用真的資料夾，`test/files-edit-api.test.ts` 透過 HTTP）：路徑上的連結、`.git`、伺服器保留不給的檔案或 Harness Relay 的資料資料夾、成員的 worktree 與不允許可編輯模式的資料夾（列表的 `writable`）、唯讀檔案、某個系統不能用的名稱、超過上限的檔案，以及不是來自介面的請求。刪除只從列表試了一個檔案和一個資料夾；拒絕刪除根目錄、`.git`、保留不給的檔案、途經的連結資料夾、包含 Harness Relay 資料的資料夾、worktree 與有任務寫入的資料夾，以及連結只刪連結本身，都在同樣兩個檔案中離線測試。兩者都沒有測試其他程式在儲存或刪除最後一次檢查與改名或移除之間的瞬間改動資料夾，也沒有測試 Windows 上被其他程式開著的檔案（刪除時會回報只刪掉一部分）。
- **拖放的資料夾。** Playwright 無法拖放資料夾（它做出的 `DataTransfer` 只能放檔案），所以 spec 透過迴紋針的資料夾選擇器附加資料夾；一批一批讀取拖放資料夾的 entry、不進入 `.git` 或 `node_modules`、超過 1,000 個檔案就停止、讀不到檔案時失敗，都在離線測試中涵蓋（`test/attachments-web.test.ts`），伺服器對資料夾路徑的檢查也是（`test/attachments.test.ts`）。拖放的資料夾還在讀取時的標籤，以及送出會等它讀完，都沒有測試。自動任務附加的資料夾同樣在離線測試中涵蓋：保存與計算（`test/store.test.ts`）、透過 HTTP 儲存（`test/app.test.ts`），以及每次執行時寫出（`test/orchestrator-schedule.test.ts`）。
- **首席 agent 的草稿在固定回覆之外的部分**：假的首席 agent 對範本、團隊檢查、排程和群組建議都回固定的草稿，所以每個 prompt 告訴它什麼（要讀的專案、使用者時區的時間、帳號、分支家族），以及它可能寫錯的草稿（用不了的規則、沒設定的帳號、已過的時間、和現有群組同名），都在 `test/checksDraft.test.ts`、`test/scheduleDraft.test.ts`、`test/grouping.test.ts`、`test/planner.test.ts` 與 `test/orchestrator-drafts.test.ts` 裡；在分類群組的同一次執行裡替對話命名，以及使用者期間打的標題，也在那裡。
- **成員長名稱出現的每一處。** 兩個長名稱測試檢查它們走到的畫面上每段含名稱的文字，但只在英文、320px：其他寬度和中文是手動量的；幾個測試沒走到的地方（自動化提到不在團隊裡的人時團隊設計的提醒、專案看板）只看過它們的 CSS。
- **慢手機上的上限，以及畫出長回答要多久。** 沒有 spec 在比測試電腦慢的裝置上跑（worker 會量每台裝置的速度），也沒有量頁面畫出長回答語法樹的時間。`test/markdownGate.test.ts` 檢查每次讀取的上限、超過上限時停下並換掉 worker、讀取的順序，以及留下的語法樹；`test/markdown.test.ts` 檢查畫出的語法樹與 react-markdown 畫同一段文字的結果相同。
- **還沒有 spec 走過的功能**：成員的回合在方案額度重置（幾小時後）再接著做，以及伺服器停止後依持久紀錄接續的執行（`test/durable-runs.test.ts` 把時鐘往前撥來涵蓋）；背景工作在團隊工作時留在佇列裡的叫醒、超過連續叫醒次數（這時對話交還給使用者，**交還給你**）、從卡片停止的工作，以及刪除對話或伺服器停止時停止對話的工作（`test/orchestrator-jobs.test.ts` 用替身工作涵蓋，`test/jobs.test.ts` 涵蓋執行器本身）；agent 從「設定 → 進階 → 實驗室」呼叫 `run_code`，以及它 RLM 模式的子模型（沒有假 CLI 會呼叫它：`test/runCode.test.ts` 跑它真的 runner，並透過真的 gateway 發出呼叫，`test/llmQuery.test.ts` 測子模型的請求，`test/cliSubModel.test.ts` 測透過 CLI 的問題，`scripts/cli-check.ts` 的 `toolless` 情境測真的 CLI 沒有工具的執行，`scripts/sandbox-check.ts --only run-code` 在真的沙箱裡跑 runner）；同時在第二個瀏覽器裡看通知收件匣（伺服器這一端由 `test/inbox.test.ts` 與 `test/inbox-api.test.ts` 測試，頁面這一端由 `test/inbox-web.test.ts` 測試）；實體麥克風與下載的引擎一起執行語音轉寫（自動任務的瀏覽器測試使用合成音訊與固定的轉寫結果）；分享的回答所連結的檔案，以及上傳回報的截圖（兩者都用 git 推送到 gist，假的 `gh` 沒有代替這部分）；作業系統金鑰儲存區中的 API key（測試會關掉它，所以 key 加密存在資料庫）；從設定登入 Antigravity、Copilot 與 Muse Code（它們自己的登入流程，以及 Codex 與 Grok 真正的 OAuth／裝置碼授權流程；Copilot 的裝置登入由 `test/providers.test.ts` 測試），以及真正的 Codex 拿到 `codex login --with-api-key` 的 key 之後做了什麼；Copilot 沙箱的政策和這次執行設定的不一樣時，完全存取以外拒絕啟動（由 `test/copilot.test.ts` 測試）；Muse Code 詢問指令要不要連網（它的假 CLI 在沙箱中會為 `e2e:approve=publish` 詢問，但沒有 spec 送出這個指令），以及對話的權限改變或伺服器重新啟動後，Muse Code 的成員開新的 session（由 `test/muse.test.ts` 測試）；AgentsView 中首席 agent 與分類對話的 session 連結、設定網址後才送出的對話，以及 Harness Relay 為 Goose 以外開源 agent 記下的成員 session（全部由 `test/agentsview.test.ts` 測試，Goose 的另有 spec 試過）；Claude Code 以外每個 CLI 的 subagent，以及 Codex、Grok、Copilot 與 Pi 對自己這次執行的附註（只有 Claude Code 的假 CLI 會送出：各轉接器的測試播放它的 CLI 的訊息，`test/codex.test.ts`、`test/grok.test.ts`（用替身等一個背景 subagent，以及它喚醒 Grok 的那一輪）、`test/copilot.test.ts`、`test/pi.test.ts`）；Pi 和 Muse Code 的團隊 hook（它們的假 CLI 不會呼叫：`test/pi.test.ts` 跑 Pi 真的 gate，`test/muse.test.ts` 測 Muse Code 的設定和答案，`scripts/cli-check.ts` 的 hook 情境則用真的 CLI）；連不含 git 忽略的檔案都太大的 ZIP；真的影片，或 WAV 以外格式的音檔播放出來（測試的 `.mp4` 不是影片，能播哪些格式由瀏覽器自己決定）；以及桌面 app 視窗裡登入之後的部分（它自己的檢查 `desktop/scripts/smoke.ts` 與 `desktop/scripts/check-package.ts` 會開一個這些假 claude、codex 與 grok 的唯讀對話，讓每一個回答一個問題，在打包好的伺服器上與打包好的 app 裡都會跑：CI 在 Linux 與 Windows 上，發佈前則在每個系統上；那裡預覽的 **在新視窗開啟** 以 Electron 的 user agent 和替身 `window.open()` 測試，視窗的防護把預覽網址交給預設瀏覽器則在 `test/desktop-app.test.ts`）。其中有些有單元測試，在 [`test/`](../test/) 裡，列在開發者說明的[測試](../docs/developer-guide.zh-TW.md#測試)。

## 實機測試

[`live/`](live/) 裡是第二套測試，`npm run test:e2e:live`，設定是 [`playwright.live.config.ts`](../playwright.live.config.ts)：真正的 CLI，用你自己的登入，跑在真正的模型上，所以會花一點費用，也從不在 CI 上執行，不算在上面的數量裡。它預設試用全部十一個 CLI，環境沒有提供某個測試需要的東西時（一個端點，或各 CLI 自己的雲端模型所需的 `E2E_LIVE_CLOUD=1`），那個測試就會跳過：在 Mac 上，有一個端點時是三個檔案、46 個測試，再加上雲端模型時是 54 個（每個 `E2E_LIVE_MODEL_<CLI>` 再多一個；什麼都沒設定時列出 19 個，全部跳過）。它們涵蓋：每個 CLI 用在「團隊設定」中選的端點模型、在設定中把 CLI 的預設模型設為某個端點的模型、有登入的六個 CLI 自己的雲端模型（Claude Code、Codex、Grok、Antigravity、Copilot 與 Muse Code 的）、成員用的端點被刪除、替端點手動輸入的模型、原生 Windows 上權限低於完全存取的開源 agent、雲端與本機模型一起組成的團隊、每個 CLI 用它的 shell 在對話的兩個工作目錄中各寫一個檔案（用端點的模型，有登入的六個也用它們自己的模型）、Antigravity 在指令被拒絕時結束它的回合，以及啟動前先詢問專案自己的 MCP 伺服器、Copilot 同樣在指令被拒絕時結束回合，以及啟動前先詢問專案自己的 hook，還有每個 CLI 在完全存取以外都不會寫到對話的資料夾之外。執行方式見開發者說明的[實機測試](../docs/developer-guide.zh-TW.md#實機測試)。

## 相關文件

- [開發者說明 → 端對端測試](../docs/developer-guide.zh-TW.md#端對端測試)：它們如何運作、fixture、假 CLI 與它們的 `e2e:` 指令，以及如何撰寫測試。
- [開發者說明 → 測試](../docs/developer-guide.zh-TW.md#測試)與[持續整合](../docs/developer-guide.zh-TW.md#持續整合ci)：單元測試與 CI workflow。
- [參與開發 → 測試](../CONTRIBUTING.zh-TW.md#測試)：測試的規則。
- [使用者說明](../docs/user-guide.zh-TW.md)：這些情境走過的功能，以使用者的角度說明。
- [架構](../docs/architecture.zh-TW.md)：伺服器如何做到它們檢查的事（[CLI 轉接器](../docs/architecture.zh-TW.md#cli-轉接器)、[權限對應](../docs/architecture.zh-TW.md#權限對應)、[安全性](../docs/architecture.zh-TW.md#安全性)）。
- [各平台的作業系統沙箱](../docs/sandboxing.zh-TW.md)：為什麼對話沒有的資料夾各 CLI 都碰不到，以及哪裡做不到。
- [開源 agent](../docs/open-agents.zh-TW.md)：它們的模型來源、權限，以及它們的假 CLI 在其中執行的 Harness Relay 的沙箱。
- [用手機連線](../docs/remote-access.zh-TW.md)：[在手機上](#在手機上)代表的使用情境。
- [開發者說明 → 實機測試](../docs/developer-guide.zh-TW.md#實機測試)：第二套測試，用真正的 CLI。
- 程式碼：[`playwright.config.ts`](../playwright.config.ts)、[`fixtures.ts`](fixtures.ts)、[`global-setup.ts`](global-setup.ts)、[`support/`](support/)（`relay.ts`、`app.ts`、`clis.ts` 與 `clis/` 裡各 CLI 的資料、`fake-cli.ts`、`sandbox.ts`）、[`fake-cli/`](fake-cli/) 與 [`specs/`](specs/)。
