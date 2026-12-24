[English](adding-a-coding-agent.md) | **繁體中文**

# 新增 coding agent 的流程

一個新的 coding-agent CLI 怎麼加進 Harness Relay，一步一步來，就像過去加入 Grok、Cursor、五個開源 agent（OpenCode、Goose、Cline、OpenHands、Pi）、Antigravity、Copilot 與 Muse Code 時那樣做。[開發者說明](developer-guide.zh-TW.md#新增一個-agent-cli)列出程式碼要改的地方；這一頁說的是圍繞著它們的工作順序，以及每一步進到下一步前要做的檢查。每個改動都要遵守的規則在 [CONTRIBUTING](../CONTRIBUTING.zh-TW.md)。

一個 agent 要**對真正的 CLI 確認過**才算可以合併：adapter 依賴的行為都是實際看過的，不是猜的，而且文件寫明是用哪個版本、哪個系統確認的。

## 1. 先取得共識

寫程式之前先開一個**功能建議**的 issue：新的 agent CLI 屬於比較大的改動（[CONTRIBUTING → 提出功能建議](../CONTRIBUTING.zh-TW.md#提出功能建議)）。說明它走哪一條路：

- **原生 adapter**，給有自己登入的 CLI（Claude Code、Codex、Grok、Cursor、Antigravity、Copilot、Muse Code）。它在自己的家目錄與帳號下執行，低於完全存取時在它自己的 OS 沙箱裡執行；沒有可用的沙箱時，每個指令都先詢問（Cursor、Antigravity）。
- **開源 agent**，給使用「設定 → 成員 → 模型連線」所提供模型的開源 CLI，用 Harness Relay 自己的家目錄，低於完全存取時在 Harness Relay 自己的沙箱裡執行（[開源 agent](open-agents.zh-TW.md)）。
- **使用者自行接入的自訂 ACP 成員（無需改程式）**：只要 CLI 支援 ACP stdio，使用者就能直接到 **設定 → 成員 → 自訂 ACP 成員**（`acp:<slug>`）接入，並由系統自動檢查必要 ACP 相容性與安全／設計差異（不符合者阻擋並列出原因、修改建議與一鍵寄信通知；相容但有設計差異者提出警告後仍可新增）。只有在需要專屬設定檔、原生項目探測、用量查詢或專屬沙箱設定時，才需要新增內建 adapter。

從 `main` 開分支，在 repository 裡你自己的 worktree 工作（[AGENTS.md → Worktrees](../AGENTS.md#worktrees)），在裡面執行 `npm install`，並設定一個短的 `RELAY_DATA_DIR`（relay 沙箱的 socket 需要短路徑）。

## 2. 取得 CLI，但不動到你自己的環境

- **分開安裝。** 執行安裝腳本前先讀過；寧可自己抓它的發行檔（Antigravity：它的 manifest、壓縮檔、SHA-512 檢查；Muse Code：它的頻道 manifest、其中指向的發行 manifest，以及這個系統的執行檔，對照那裡的 SHA-256），放進 worktree 的暫存空間；不要讓它改你的 shell 設定檔，也不要裝在你平常用的那份上面。
- **每次執行都隔離它的家目錄**：用它自己的變數（`CODEX_HOME`、`GROK_HOME`、`CURSOR_CONFIG_DIR`、`COPILOT_HOME`）、XDG 的變數（Muse Code 的 `XDG_CONFIG_HOME` 與 `XDG_DATA_HOME`，macOS 上也是）、參數（`agy acp --gemini-dir`），或暫時看一下時用 `HOME`（在 macOS 上，存在登入鑰匙圈的登入換了 `HOME` 就拿不到：Muse Code 的會逾時）。光是 `agy --version` 就會寫進 `~/.gemini`；你建立的東西要清掉。
- **留意系統的金鑰儲存區。** 存在系統金鑰儲存區的登入，不會因為換了家目錄就隔開：Copilot 依 GitHub 帳號名稱存放它的 GitHub token（macOS 上在鑰匙圈），所以帶著它登入狀態副本的家目錄就是以你的身分登入的；而在 macOS 上隔離 `HOME` 時，它的登入根本存不了 token。替暫時的家目錄登入之前，先弄清楚 token 會存到哪裡。
- **不要讓它開瀏覽器。** 有些 CLI 在未登入時，第一個需要登入的指令就會啟動瀏覽器登入（Antigravity 除非認為自己在 SSH 裡；Cursor 除非有 `NO_OPEN_BROWSER`）。問它任何事之前先設好這個開關。

## 3. 弄清楚它實際的行為

讀它的 `--help`（以及每個子指令的）、文件、changelog（Antigravity 內建一份：`agy changelog`），有原始碼就讀原始碼，然後用 CLI 本身實際試下面每一點。邊做邊記下答案：它們會變成 adapter 開頭的註解、測試和文件。

| 問題 | 為什麼重要 | 以前的例子 |
| --- | --- | --- |
| 有沒有能在工具呼叫前**詢問**的協定（ACP、JSON-RPC、帶權限 hook 的 stream-json）？ | 不能詢問的 headless 模式，第一次拒絕就會把回覆截斷。 | Grok 為此從 `grok -p` 改走 ACP（`Run Grok over ACP so refused tool calls no longer end the turn`）。 |
| 它的每種模式下哪些**不詢問**就執行，它自己的設定能放寬什麼？ | 它自己的允許規則、核准模式或「一律允許」的回答，都不能放寬唯讀或編輯。 | Cursor：`cli-config.json` 的允許規則（每次執行一個私有設定資料夾）；Antigravity：`toolPermission` 與 `allowNonWorkspaceAccess`（每次執行自己的設定，只保留帳號的模型），而它的允許與拒絕規則在 ACP 下不生效；Copilot：記住的核准、信任的資料夾、網址規則與沙箱政策都在它的家目錄裡，所以每次執行都有一整個自己的家目錄，並把 `COPILOT_ALLOW_ALL` 從它的環境中拿掉；Muse Code：它的權限 profile 只能在它的 `settings.json` 中選擇（`-c permissions=…` 會被拒絕），所以每次執行有自己的設定資料夾（`XDG_CONFIG_HOME`），再加上 session 的模式；它預設的 profile 讓一個 LLM 評審回答它本來要問的事（用 `MUSE_DISABLE_APPROVAL_JUDGE=1` 關掉）。 |
| 它的**沙箱**在這個模式下能用嗎？無法啟用時會不會直接拒絕執行？ | 低於完全存取時，是沙箱把編輯限制在工作目錄裡。 | Cursor 的 ACP 模式不套用任何沙箱；Antigravity 的沙箱在 ACP 下不讓指令寫工作目錄；Grok 的自訂 profile 套不上時會拒絕啟動，而不是不帶沙箱執行；Copilot 的沙箱在 ACP 下能用，但只有它的 `--sandbox` 旗標會在無法啟用時拒絕執行（只在設定中開啟的沙箱，在無法執行它的地方會被略過），所以每次執行都會問它 `/sandbox policy`（它不經模型就回答的指令），並在送出 prompt 前檢查回答；Muse Code 的沙箱在 ACP 下能用，套不上的 profile 會讓 session 開不起來，但它的 `:read-only` profile 不接受拒絕規則，所以唯讀改從 `:ask-me` 建立（拿掉它的寫入工具，每個指令都詢問）；在 Windows 上它的 ACP 模式不用沙箱，做過它自己的提權設定（`muse sandbox windows setup`，UAC，之後 `muse sandbox windows check` 回報 ready：試過）也一樣，所以完全存取以外每個指令都在開始前就拒絕執行。 |
| **拒絕**會發生什麼事？理由能不能傳給模型？ | 決定簡報要怎麼寫、聊天室要顯示什麼。 | Grok 接受 `_meta.followup_message`；Cursor、Cline 與 Muse Code 只傳它們自己的固定字句；Antigravity 與 Copilot 會結束這一輪。 |
| **簡報**放在哪裡？ | 系統提示（Claude Code 的 `--append-system-prompt`、Grok 的 `_meta.rules`、Antigravity 的 `_meta.antigravity.systemPrompt.append`）、session 的第一則 developer 訊息（Muse Code 的 `-c run.developer_prompt`），或 prompt 的最上面（Cursor）。接續的 session 要不要再給一次。 | Antigravity 每收到一份簡報就加一份，所以只有內容變了才再給；Muse Code 從命令列拿到它，接續的 session 改用新的那份、不保留舊的，而在 Windows 上太長的簡報改放在 prompt 最上面（命令列有長度限制）。Copilot 每次啟動都從這次執行自己家目錄裡的個人指示檔（`copilot-instructions.md`）讀簡報，所以接續的 session 只有目前那一份。 |
| **Session**：新建、resume、load；load 會不會重播歷史？ | 重播的更新不屬於這一輪；無法接續的 session 必須在這一輪說任何話之前就失敗，orchestrator 才會開新的重試。 | Cursor 與 Copilot 與 Muse Code 的 `session/load` 會重播；Grok、Antigravity 與 Muse Code 的 `session/resume` 不會。Copilot 載入它沒有的 session 時會立刻失敗（「Resource not found」）。Muse Code 會沿用 session 建立時的權限 profile 與沙箱（以完全存取建立、再以可編輯的設定接續的 session，仍讀到了被拒絕的檔案），所以它的 session 只在權限與受保護路徑相同時才接續。 |
| **家目錄與登入**：搬移家目錄的變數、登入存在哪裡、怎麼用連結登入、不靠提示就能查狀態與登出？ | 帳號、「設定」的登入、狀態標籤。每個電腦使用者只保留一份的登入，會讓額外帳號只能用 key。 | Cursor（鑰匙圈）、Antigravity（系統 keyring）與 Muse Code（macOS 上的登入鑰匙圈，從任何設定資料夾都找得到）的非預設帳號只用 API key 登入。Copilot 依 GitHub 帳號名稱存放 token，所以每個帳號的家目錄各自登入；它沒有查狀態的指令，所以它的狀態是開啟一個不送 prompt 的 session 得到的。 |
| **模型與推理強度**：怎麼列出、怎麼命名、每個 session 怎麼設定？ | 模型選單，以及每一輪要設定什麼。 | Cursor 的參數化模型選擇；Antigravity 在 resume 後會重設模型；Copilot 的模型與推理強度是啟動參數，對載入的 session 也有效，而不接受推理強度的模型會拒絕以推理強度開啟 session；Muse Code 只在 session 裡從 Meta API 的目錄列出模型，所以 Harness Relay 讀它存在資料資料夾裡的那份，沒有時用固定的清單。 |
| **方案用量**：能不能不送 prompt 說出訂閱還剩多少（有 JSON 的指令、control 或擴充請求、它自己的伺服器模式），每個帳號各自、用金鑰時又如何？ | 設定頁顯示每個帳號的用量（`src/server/usage.ts` 的 `askUsage()`）；供應商按用量計費的金鑰沒有用量（`BILLED_KEY_ENV`）。 | Claude Code 的 `get_usage` control request；Codex 的 `account/rateLimits/read`；Grok 透過 ACP 的 `_x.ai/billing`；Copilot 只在它的 headless 伺服器（`--headless --stdio`），ACP 沒有；agy 的 `-p /usage` 未登入時會等一分鐘的登入代碼；Cursor 只在它的 TUI 顯示。 |
| **MCP 伺服器**、圖片、其他工作目錄？ | 工具庫與附件能提供它什麼。 | HTTP MCP 伺服器只給有宣告支援的 agent。 |
| **它自己會載入的東西**（skill、MCP 伺服器、hook、subagent、plugin、指示檔），以及每一種有沒有單次執行的開關？ | 「設定」裡的清單與 `NATIVE_OFF_SUPPORT`；會執行程式碼的專案檔案（hook、MCP 伺服器）是逃出沙箱的途徑。 | Antigravity 一開啟 session 就會啟動專案的 `.agents/hooks.json` 與 `mcp_config.json`，不經詢問，唯讀模式下也一樣；其他 agent 寫得到它們，所以 Harness Relay 會在 agy 啟動前先詢問。Copilot 也一樣會執行專案的 `.github/hooks/*.json`（在它的沙箱中），所以同樣會先詢問。Muse Code 只在信任的工作區載入專案的指示檔、skill 與 hook，並在它的沙箱外執行那些 hook：完全存取以外，每次執行自己的設定資料夾裡有一個把工作目錄標成不受信任的 `trust.json`，絕不用帳號的。 |
| **同一個呼叫被問兩次**？ | 使用者只該被問一次，兩次請求得到同樣的回答。 | Muse Code 對寫到工作區外的指令，會用同一個 `toolCallId` 問兩次；它問指令能不能連網時也用那個 `toolCallId`，那個請求必須得到它自己的回答。 |
| 它在工作目錄裡**留下**什麼？ | 使用者沒要的檔案或資料夾；空的 `.hg` 或 `.sl` 可能被版本控制工具當成 repository。 | Muse Code 在 Linux 上的 bubblewrap 會留下空的 `.agents`、`.muse`、`.hg`、`.sl` 與 `.eden` 資料夾；它的 adapter 會移除這一輪之前不存在的那些。 |
| 能不能跑在使用者**自己的端點**上？ | 成員能不能用端點的模型（「設定」→「模型連線」）；CLI 會把推論請求直接送到該端點，所以要確認它需要哪些 API 路徑。 | Muse Code 用 Responses API，但會先抓只有 Meta API 提供的模型目錄（`/muse-code/models`），所以只能跑在 Meta 的服務上。 |
| **Subagent 與 workflow**：它有沒有、有沒有能單次全部關掉（內建的也包括）的開關，它們是否和 agent 一樣會詢問、在它的沙箱裡執行，並在它的回合結束前結束？ | 帳號的 subagent 開關（`NATIVE_OFF_SUPPORT` 裡的 `subagents`）、它們不經詢問就行動或會隨回合遺失時的 `SUBAGENTS_FULL_ACCESS_ONLY`、workflow 的 `NATIVE_ON_SUPPORT`，以及簡報裡要它等待的規則（`SUBAGENT_WAIT_RULE`）。 | Cline 的 `spawn_agent` 沒讓它的 subagent 詢問，所以它的 subagent 只在完全存取時開啟；Grok 的在背景執行並會喚醒它；Claude Code 的 `-p` 會等它的背景工作，包括背景指令。 |
| 它會不會回報**subagent 的呼叫**（以及是哪一次呼叫啟動的）與**它自己這次執行的狀況**（壓縮、重試、換模型）？ | `tool_start` 的 `parentId`、`agent` 與 `model`，以及 `notice` 事件。 | Claude Code 的 `parent_tool_use_id`、Codex 的 subagent thread、Cursor 的 `subagents` 能力；OpenCode、Goose 與 Cline 在 ACP 下都沒有標記。 |
| 訊息能不能送進它**進行中的回合**（引導），它會不會說它收下了？ | `STEER_PROVIDERS` 與 `RunOptions.onSteer`；它拒絕的訊息在佇列裡等待。 | Codex 的 `turn/steer`、Claude Code 帶 `priority` 的 stream-json 使用者訊息；新的 prompt 會取消 Cursor 的回合。 |
| 每位成員的**上限**（費用、credits、回合、步數）、回答的 **JSON 形狀**、端點模型的**上下文長度**？ | `AGENT_LIMITS`、`RunOptions.outputSchema`，以及 `src/server/contextWindow.ts` 交給它的轉接器寫入的內容。 | Claude Code 的 `--max-budget-usd` 與 `--json-schema`；OpenCode 的 `limit.context`；Goose 的 `context_limit`。 |
| 它自己的**提問表單**、**目標**或**計畫工具**？ | 提問表單送到使用者面前時是一張得不到答案的核准卡，或根本送不到：把它關掉，簡報會要 agent 在回覆裡提問；它的目標會自己接續 thread；它的計畫工具開啟時會成為回覆的計畫。 | Claude Code 的 `AskUserQuestion`、Codex 的 `request_user_input` 與目標、Copilot 的 `ask_user`（`--no-ask-user`）；Cursor 的 `cursor/update_todos`。 |

**沒有付費帳號時**，若 CLI 能設定 base URL，就讓它連到模型 API 的模擬伺服器（Antigravity 是用 Gemini API key 搭配一個照腳本回應的 Gemini API 模擬伺服器探索的，順便看到它送出的系統提示與工具；Copilot 則是用它自己那組「使用者自己的模型供應商」變數，連到一個照腳本回應的 OpenAI 相容 API 模擬伺服器；Muse Code 則用假的 Meta API key 搭配 Meta API 的模擬伺服器：它的 Responses API 與模型目錄），或是 OpenAI 相容的 CLI 連到本機模型伺服器（Ollama、vLLM）。用這種方式確認不了的部分（真正的登入、真正的模型），要在文件裡寫明。

## 4. 決定權限對應

寫 adapter 之前，先在[架構 → 權限對應](architecture.zh-TW.md#權限對應)寫好它在唯讀／編輯／完全存取下的那一列，之後照著做：

- **唯讀**：讀取與網路查詢直接執行；其他都問使用者（對話設為自動拒絕時則拒絕）。
- **編輯**：對話工作目錄內的編輯直接執行；發布（`isPublishCommand`）要詢問；指令只有在能把它們限制在那裡的沙箱裡才直接執行；沒有這種沙箱時，每個指令都要詢問，卡片要說明它會在沙箱外執行（`outsideSandbox`）。寫在之後可能讓程式碼執行的地方（專案的 agent 設定、`.git/hooks`、`.vscode`）要詢問。
- **完全存取**：agent 自己的一律允許模式。
- 低於完全存取時，受保護的路徑（`protectedReads()`）一律不給：CLI 有沙箱或規則時透過它們，否則在它詢問時拒絕。
- 絕不回答「一律允許」（CLI 會把規則存起來）；只回答允許一次或拒絕一次。
- 做不到就不執行：套不上的設定、無法啟動的沙箱、會被規則當成 pattern 的路徑，這一輪都不啟動，並說明原因。CLI 只會說它的沙箱有沒有開啟時，就在送出 prompt 前，用它在本機自己回答的指令問它（Copilot 的 `/sandbox policy`），並檢查它列出的內容。

## 5. 寫 adapter

照著[開發者說明的檢查清單](developer-guide.zh-TW.md#新增一個-agent-cli)（原生 adapter 或開源 agent）做，再處理型別檢查找不到的地方：首席 agent 與各 agent 的簡報（CLI 的清單）、`agentFolders()`，以及需要時的 `INHERITED_BACKEND_VARS`、`MODEL_KEY_VARS` 與 `OWN_KEY_VARS`（它的金鑰，`src/server/agentEnv.ts`）、`PROJECT_AGENT_CONFIG`、`RUN_TMP_PREFIXES`（每次執行放在 Harness Relay 自己暫存資料夾裡的資料夾，像 Copilot 的家目錄）、`AGENT_CONFIG`（可編輯模式下寫到那裡要詢問的 agent 設定）、`RUN_TMP_PREFIXES`（每次執行在 `data/tmp` 裡自己的資料夾）、`keyOnlyAccount()`、`failedProbe()`，以及它自己的模型屬於哪個家族，供它一個模型都沒列出時使用（`src/server/roleGuides.ts` 的 `CLI_FAMILY`；確認 `resolveModelId()` / `modelFamily()` 看得懂它的模型 id；首席 agent 還沒有角色指引的家族或有官網指南的支援模型層級，要依官網指南在 `ROLE_GUIDES` / `MODEL_GUIDES` 加上一份，只寫會改變它角色寫法的部分）。`AGENTSVIEW_SESSIONS` 型別檢查會指出來，但該填什麼它不知道：先從 AgentsView 自己的原始碼查清楚，它讀不讀得到 Harness Relay 的執行留下 session 的地方、用什麼 id，再決定給它前綴還是 `recorded`。接著：

- 讓 parser 保持純函式（更新進、`AgentEvent` 出），決策也是（`<name>PermissionDecision`、`<name>ApprovalRequest`），測試才能餵它錄下來的訊息。
- 只透過 `src/server/process.ts` 啟動 CLI，絕不透過 shell；開源 agent 透過 `startOpenProcess()`。
- 每次執行的設定寫在它自己的資料夾，只有擁有者能存取，這一輪結束就刪掉，絕不寫進使用者自己的檔案（Cursor 的設定資料夾、Antigravity 的 `--cli_dir_name` 資料夾、Copilot 的整個家目錄、Muse Code 的 `XDG_CONFIG_HOME`），也只從使用者自己的設定拿這次執行需要的部分（Antigravity：模型，而且只在它是 Google 自己的模型時；Copilot：一份執行要保留的鍵的清單；Muse Code：它設定的一份允許清單，這樣它之後新增的設定就無法決定哪些事不詢問就執行）。這個資料夾要放在這次執行自己的沙箱讓它的指令能看的地方（Muse Code 的放在資料夾的 `muse-runs` 裡，不放在 `data/tmp`，因為它的設定檔拒絕那裡，git 在那裡就會失敗）。
- 小心循環 import：`agents/index.ts` 會 import 每個 adapter，所以 adapter 不能 import 會反過來 import `agents/index.ts` 的模組（`models.ts`、`native.ts`、`providers.ts`）；循環會在伺服器啟動時出現「Cannot access … before initialization」（`test/parent.test.ts`）。
- 每則訊息都要有兩種語言（`src/server/i18n.ts`、語系檔），以及 UI 的部分（顏色、「設定」卡片、API key 說明、原生設定附註、問題回報表單、pull request 範本，以及「設定 → 進階 → 成員的工作紀錄」說明文字中的 CLI 清單：`sessionsHint`、`agentHomeHint`）。

## 6. 錄製與測試

- **錄下由你的 adapter 驅動的真正 CLI**：把 adapter 的執行檔指向一個小包裝程式，由它啟動真正的 CLI，並把雙向的每一行都記下來（`{dir, msg}`），然後跑每個情境：一般回覆（含思考與工具呼叫）、唯讀下的拒絕、自動拒絕、受保護路徑、工作目錄內外的編輯、完全存取、接續 session、中途停止、未登入。
- 錄音放進 `test/fixtures/<name>/` 前**先清理**：你的路徑（改成 `/work/app`、`/home/user`）、使用者名稱、key、token、登入連結；然後在資料夾裡搜尋確認都清掉了。
- 透過 stand-in **重播**它們（`test/fake-<name>.ts`，像 `fake-cline.ts`、`fake-antigravity.ts`、`fake-copilot.ts` 與 `fake-muse.ts`），在 `test/<name>.test.ts` 測：決策、核准卡片、parser、每次執行的設定與參數、簡報、模型與原生清單，以及完整的一輪。把它的情境加進共用的測試（`providers`、`protect`、`agentsview`、`native`、`store`、`app`、`route`、`i18n`、`tour`），並親手用 CLI 真正的指令跑一次狀態、模型與原生清單。
- **幫它寫端對端測試用的假 CLI**（見開發者說明的[端對端測試](developer-guide.zh-TW.md#端對端測試)）：`e2e/fake-cli/agents/<name>.cjs`（列在 `e2e/fake-cli/fake-cli.cjs` 裡）照錄音的格式，說它的 adapter 會用到的那部分協定（ACP 的 CLI 用 `lib/acp.cjs`）；伺服器問它的每件事（版本、狀態、模型、原生清單、方案用量、登入與登出；`e2e/support/clis/<name>.ts` 的 `usage` 說明設定頁接著顯示什麼）都要回答，其他的一律立刻以錯誤結束；它的行為只取決於 Harness Relay 設好的東西：參數、設定檔與環境變數、權限、核准請求的答覆，開源 agent 則還有完全存取以外真正的 relay 沙箱。它的事實寫在 `e2e/support/clis/<name>.ts`（列在 `clis/all.ts` 裡）：每個逐 CLI 的 spec 依它分支。設成 `implemented: true` 後，每個逐 CLI 的測試都會為它執行，標題是 `<name>: …`（`npx playwright test -g "<name>:"`），它也會加入團隊測試。它的 `testedOn` 寫出那些測試在 CI 上（`E2E_SYSTEM_CLIS=1`）於哪些系統執行：一定有 Linux，以及 Harness Relay 在 macOS 或 Windows 上的執行方式和 Linux 不同、而且它的假 CLI 看得出差別的那些（沙箱、shell、怎麼找到它的資料夾），原因寫在旁邊的註解裡。spec 需要、但之前的 CLI 都沒有的事實，加在 `CliFacts` 最後，設為選填，預設值寫在 `clis.ts`。先用一個它自己的暫時 spec 經由真正的 UI 試過各個情境：比共用的 spec 更快找出格式錯在哪裡。
- 測試要保持離線，並在 Windows 上通過：靠 `#!` 啟動的 stand-in 放在 `skipIf(process.platform === 'win32')` 底下，路徑用 `join()` 組。

## 7. 端到端檢查

- `npm run typecheck`、`npm test`、`npm run build`、`npm run test:e2e`（它的假 CLI 的測試、有它的團隊測試，以及設定頁與側邊欄的數量，它們會算進每個 CLI），沙箱相關檔案有改時再跑 `npx tsx scripts/sandbox-check.ts`。改到 `desktop/` 時跑 `npm run desktop:typecheck`。
- **在 agent 會執行的每個系統上**：macOS、Linux（一台機器，或用 Docker 跑 relay 沙箱：[各平台的作業系統沙箱](sandboxing.zh-TW.md)）、Windows（一台電腦或 VM；那裡用 npm 安裝的 CLI 是 `.cmd` shim，照 `winLaunch.ts` 的方式啟動，Copilot 的 `copilot.cmd` 就是這樣）。在那裡跑測試，以及對真正的 CLI 跑錄製過的情境：工具可能因系統而不同（Muse Code 的 shell 工具在 Windows 上是 `powershell`，其他系統是 `bash`）。
- 有模型伺服器或登入時跑 `npm run test:e2e:live`。把 CLI 加進 `e2e/live/live.ts`：加到 `CLIS` 的預設清單，並依它能跑在哪裡加到 `ENDPOINT_CLIS`、`OPEN` 或 `CLOUD_CLIS`（Copilot 同時在 `ENDPOINT_CLIS` 與 `CLOUD_CLIS`），實機的模型、團隊、寫入與沙箱測試才會納入它；只有它會做的事，再寫一個它自己的測試（例如 Antigravity 被拒絕後會結束這一輪，或 Copilot 在啟動前先詢問專案的 hook）。
- **存下新版本將來要比對的東西**（[檢查 CLI 的新版本](developer-guide.zh-TW.md#檢查-cli-的新版本)）：在 `src/shared/cliVersions.ts` 寫下驗證過的版本；把這個 CLI 加進 `scripts/cli-check.ts` 為每個 CLI 保留的清單（`VERSION_SOURCES`：從哪裡讀它的最新版本，照它自己的安裝程式讀的地方；`NOTES_SOURCES`：它的版本說明；`HELP_ARGS`：它的 help 與 adapter 用的子命令；`scenarios.ts` 的 `placement()`：怎麼讓它跑在照腳本回答的模型上，或在 `NO_RUN` 寫明為什麼不能；以及 `obtain.ts` 的 `artifactFor()`：它的版本在各系統上的位置，給 CLI versions workflow 在 Linux 上檢查用）；然後在這個版本上跑 `npx tsx scripts/cli-check.ts probe <cli> --accept` 與 `run <cli> --accept`，存下的形狀（`test/fixtures/cli-check/<cli>/`）跟 adapter 一起提交。每個情境都要先通過：被拒絕的寫入留下了檔案、或受保護檔案的內容到了模型，是 adapter 的漏洞，不是該存下來的形狀。

## 8. 寫文件，兩種語言

先把你確認過的事實（含版本與系統）整理成一份清單，文件才會一致；然後更新以下每一份及它的 `.zh-TW.md`：[README](../README.zh-TW.md)、[使用者說明](user-guide.zh-TW.md)（包括「成員的工作紀錄」中專用 AgentsView 的 `config.toml`：它從哪裡讀這個 CLI 的 session，要用真正的 AgentsView 試過；由 Harness Relay 記下 session 的則不用設）、[架構](architecture.zh-TW.md)（每個逐 CLI 表格的一欄、adapter 段落、權限對應、providers 與帳號、安全性與已知限制）、[各平台的作業系統沙箱](sandboxing.zh-TW.md)、[開發者說明](developer-guide.zh-TW.md)（專案結構、測試清單）、[端對端測試情境](../e2e/README.zh-TW.md)（各區的表格與「各 CLI 一覽」）、開源 agent 的話還有[開源 agent](open-agents.zh-TW.md)（每個 agent 一節，附上確認過的版本）、[遠端存取](remote-access.zh-TW.md)、CONTRIBUTING、AGENTS.md 與 [SECURITY.md](../SECURITY.zh-TW.md)（什麼算是漏洞，以及 CLI 本身的問題要回報給誰），以及官網（`site/`，照 `site/DESIGN-GUIDELINES.md`）。範本網站（private repo `harness-relay-templates`）會用自己的清單檢查每個範本的 CLI：那裡也要加上這個 CLI（`src/template.mjs` 的 `PROVIDERS`、`public/assets/gallery.js` 與 `admin.js` 裡的名稱、`gallery.css` 裡的顏色）並重新部署，否則有它的範本會被範本網站拒絕。確認不了的要寫出來。

## 9. Commit 與 review

- 一個（或少數幾個）commit，標題說明使用者得到什麼（`Add Cursor as a fourth coding agent, run over ACP with every command asked below full access`），內文依區域分組：adapter、設定、UI 與 prompt、測試、文件；schema 有沒有變。
- Pull request 寫明試過哪些真正的 CLI、版本與系統。預期會有好幾輪 review：Cursor 與開源 agent 的工作就經過好幾輪（`close the gaps the review found`），每一輪都在同一個 commit 裡補上測試與文件。
- 側邊欄或「設定」有明顯變化時，demo 可能要重新錄（`npm run demo`）。

## 它更新的時候

已經加入的 CLI 出了新版本，也用同樣的方式分層檢查，便宜的先跑：`npx tsx scripts/cli-check.ts <cli> --bin <新版本，照第 2 步另外安裝>`，看廠商說改了什麼、它不用 prompt 時怎麼回答、在照腳本回答的模型上跑錄製情境，以及它需要的較慢檢查；開發者指南的[檢查 CLI 的新版本](developer-guide.zh-TW.md#檢查-cli-的新版本)說明每一層做什麼、拿到報告後怎麼做。CLI versions workflow 會在 Linux 上拿新版本和驗證過的版本比較檢查：有可讀版本說明的 CLI 每個新版本都會開（或疊加到該 CLI 已開著的）issue（標籤 `cli-check`），其餘沒有公開版本說明的 CLI（Grok、Cursor、Muse Code）則只在檢查失敗或有東西消失時才開，並把報告貼在那裡：你自己也在能用的每個系統上跑一次檢查。某一層發現的事要回到上面的步驟處理：行為上的改變（拒絕、session、沙箱）從第 3 步開始，錄音與假 CLI 從第 6 步開始；什麼都不剩、也跑過實機測試之後，才把它的版本往前推，連同存下的形狀、使用指南那一行，以及用它重新試過之後，其他說明某個行為是在哪個版本看到的文件（[開源 agent](open-agents.zh-TW.md) 裡它的段落、[各平台的作業系統沙箱](sandboxing.zh-TW.md) 的「已測試的範圍」、網站首頁）。
