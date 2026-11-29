[English](portable-harness.md) | **繁體中文**

# 可攜的 harness：與 agentic-stack 整合，或借用它的做法

> **狀態：尚未開始；一份調查（2026-11-29）與建議。** 見[提案](README.zh-TW.md)。

這份調查回答兩個問題：

1. Harness Relay 能不能直接跟 [agentic-stack](https://github.com/codejunkie99/agentic-stack) 整合？
2. 如果不行，能不能借用它的做法，讓使用者的 agent 設定方便帶著走：換一台電腦、分享給隊友，或在 Harness Relay 之外直接用 CLI 時也能用？

調查依據有兩個：

- agentic-stack `main` 的 `11a75e16`（2026-10-12）。GitHub 上最新的 release 是 v0.19.1；`CHANGELOG.md` 把 0.20.0 記在 2026-10-11，但 GitHub 上還沒有它的 release（`gh repo view`，2026-11-29 查詢）。
- Harness Relay 分支 `design-followups` 的 `b2263571`。文中的行號都以這個 commit 為準。第四節寫的修正，是之後在 `research/agentic-stack` 分支上做的 `84c5b4d6`。

文中講 Harness Relay 的部分是讀程式碼和文件得來的，沒有實際裝 agentic-stack 跑過。

## 一、結論

**不建議直接整合，建議借用它的做法。** 具體來說：

- **不建議**把 agentic-stack 當成相依套件，也不建議讓 Harness Relay 去管理專案裡的 `.agent/`。理由有五個，第五節細說：
  1. 它的記憶靠 agent 在工作目錄裡寫檔。這和 Harness Relay 的權限、沙盒、快照與平行模式都衝突。
  2. 它的 Claude Code hook 會執行 `.agent/` 裡的 Python，而 hook 在 Claude Code 的沙盒之外執行。調查時發現 Relay 會在每一種權限下直接執行這些 hook（包括唯讀），而且不先問，所以 agent 改寫那些 Python 檔，就等於在沙盒外執行它寫的程式。這個問題已經在本分支修正（見第四節）：Relay 現在會先問，允許後這一輪也不能修改 hook 指名的檔案。但那些 Python 檔再匯入的 `.agent/memory/*.py`、`.agent/tools/*.py` 不在保護範圍內。
  3. 它的 `.agent/` 和 Antigravity 自己的專案設定資料夾同名。
  4. 它的權限檢查沒有接到任何地方：沒有 adapter 把它註冊成 hook，它自己的 Python 迴圈也沒有呼叫它。
  5. 它的編排、排程、審查和儀表板，Harness Relay 都已經有自己的版本。
- **建議**借用它的核心想法：「harness 本身不帶知識，知識放在可以用 git 管理的檔案裡，每個 CLI 只需要一層薄薄的轉接」。具體分三件事做：
  1. **讀得進來。** 工具庫能匯入 Agent Skills 格式的 skill，包括 `.agent/skills` 這類以點開頭的資料夾；長期記憶能從 Markdown 或 JSONL 匯入，匯入的筆記要經使用者確認。
  2. **帶得出去。** 新增「Relay 設定包」：把團隊範本、工具庫、記憶和團隊檢查匯出成一個資料夾，可以放進 git，再到別台電腦或給別人匯入。設定包不含密鑰的值，匯入時也不會執行任何東西。
  3. **離開 Relay 也能用。** 使用者按下按鈕後，把設定包寫成各 CLI 自己讀的檔案（`AGENTS.md`、`.agents/skills/`），寫到使用者選的資料夾。

## 二、agentic-stack 是什麼

agentic-stack 是一個放進專案的 `.agent/` 資料夾，加上一組安裝腳本。授權是 Apache-2.0。記憶工具和 hook 只用 Python 標準函式庫；它自己的 Python 迴圈（`harness/llm.py`）才用到 `anthropic`、`openai` 套件。GitHub 上約 2,300 顆星（`gh repo view`，2026-11-29）。它想做到的是「換 harness 也不會失去 agent 學到的東西」。

**記憶**有四層，都是 `.agent/memory/` 底下的檔案：

| 層 | 內容 |
| --- | --- |
| `working/` | 目前的任務 |
| `episodic/` | 每次工具呼叫的 JSONL 紀錄 |
| `semantic/` | 經過審查的 lessons（`lessons.jsonl`，再產生 `LESSONS.md`） |
| `personal/` | 使用者偏好（`PREFERENCES.md`、`PROFILE.md`） |

- 夜間的 `auto_dream.py` 把相似的紀錄分群，整理成「候選 lesson」。它只做機械式的整理，不呼叫模型。
- 候選 lesson 由 agent 用 `graduate.py` / `reject.py` 決定要不要收下，而且一定要寫理由。
- v0.20 另外加了 Markdown 的 episodes / cases / foresight 軌道，以及一個 stdio MCP 伺服器 `memory_mcp.py`，提供 `mem_context`、`mem_search`、`mem_save_turn`、`mem_save_fact` 四個工具。

**skill** 放在 `.agent/skills/<name>/SKILL.md`：

- 有一份一直放進 context 的 `_index.md` 和 `_manifest.jsonl`。完整的 SKILL.md 只在 `triggers` 對上任務時才讀，也就是 progressive disclosure。
- 它的 frontmatter 只有 `name`、`version`、`triggers`、`tools`、`constraints` 等欄位，**`.agent/skills` 裡的 16 個 skill 都沒有 `description`**。[Agent Skills 規格](https://agentskills.io/specification)規定 `name` 和 `description` 是必填，自訂欄位要放在 `metadata` 底下。

**protocols** 有三個檔案：

- `permissions.md`：允許 / 需要核准 / 禁止三份清單。
- `agents.json`：可以派工作的 CLI 和它們的指令，例如 `claude -p {prompt}`、`codex exec {prompt}`。
- `delegation.md`：交給 subagent 時的規則。

**adapter** 是每個 harness 一份 `adapter.json`。它列出要寫進專案的檔案，以及檔案已存在時怎麼處理：

| Harness | 寫進專案的東西 |
| --- | --- |
| Claude Code | `CLAUDE.md`，以及 `.claude/settings.json`：SessionStart、UserPromptSubmit、PostToolUse、Stop、SessionEnd 五個 hook，都執行 `python3 "$CLAUDE_PROJECT_DIR/.agent/…"`；Stop 還會跑 `auto_dream.py` |
| Codex | `AGENTS.md`，以及 `.agents/skills` → `.agent/skills` 的連結 |
| Copilot CLI | `AGENTS.md`、`.github/instructions/`、`.github/hooks/agentic-stack.json`（postToolUse、sessionEnd），以及 `.github/skills` 連結 |
| Cursor | `.cursor/rules/*.mdc`，另加它自己的 subagent 與 skill |
| OpenCode | `AGENTS.md`、`opencode.json`（`instructions` 與 `permissions`） |
| Pi | `AGENTS.md`、`.pi/extensions/memory-hook.ts`，以及 `.pi/skills` 連結 |
| Antigravity | `ANTIGRAVITY.md` |

**其他**：

- `plan.py`：DAG 編排，用 `agents.json` 的指令開子程序。
- `evolve.py`：「有關卡的自我演化」。
- `proactive.py`：用 cron 驅動的 campaign。
- 資料層儀表板，以及「資料飛輪」的匯出。
- `sync.py`：把 `.agent/memory` 等路徑 commit 之後 `pull --rebase` 再 `push`。
- transfer wizard：把記憶打包成一行 curl，帶到別的環境。

**權限其實沒有被強制執行。** `pre_tool_call.py` 先看工具 schema 的 `blocked_targets` 和 `requires_approval`，再拿 `permissions.md`「禁止」清單裡每一條規則中長度超過 3 的字，去比對工具呼叫的描述，對中兩個以上就擋下（`.agent/harness/hooks/pre_tool_call.py:21-42`）。但沒有任何 adapter 把它註冊成 PreToolUse 這類 hook。它自己的 Python 迴圈雖然在 `harness/seats.py:69-71` 定義了呼叫它的 action seat，`conductor.py:25-27` 卻只用了 memory、planning、capability 三個 seat。所以 `permissions.md` 在哪裡都只是寫給 agent 看的文字。

## 三、兩邊對照

agentic-stack 的大部分功能，Harness Relay 已經有自己的版本。差別在東西放在哪裡：agentic-stack 放在專案的檔案裡；Harness Relay 放在自己的資料庫裡，每一回合再交給各個 CLI。

| agentic-stack | Harness Relay 現在 | 差別 |
| --- | --- | --- |
| 指令檔（`CLAUDE.md`、`AGENTS.md`、`.cursor/rules`） | 各 CLI 自己讀工作目錄的指令檔（`src/server/native.ts:436-453, 877-889, 1386-1409, 1470-1478`）；工具庫的記憶在每回合放進 briefing（`src/server/prompt.ts:444-450`） | Relay 的記憶只在 Relay 裡有用 |
| skill（`.agent/skills`，以及給各 CLI 的連結） | 工具庫只記下 skill 資料夾的絕對路徑；每回合在 briefing 列出名稱、說明和路徑，叫 agent 自己去讀（`src/server/tools.ts:291-301`、`src/server/prompt.ts:456`） | Relay 不複製 skill；要靠 `description` 讓 agent 知道什麼時候該用 |
| 記憶的四層、候選 lesson、審查 | 長期記憶（實驗室功能，預設關閉，`src/server/memory.ts:50`）：agent 在回覆裡寫 `<remember>` / `<forget>`，存進 SQLite 的 `memories`；釘選的筆記每回合都放進 briefing，其他依字詞比對召回（`src/shared/memory.ts`）；由首席成員在背景整理。開啟「成員新記下或修正的記憶，要我保留後才使用」時（預設關閉，`memory.ts:50`），新筆記是 `pending`，等使用者決定（`src/shared/types.ts:641`） | Relay 的記憶在資料庫，不在專案裡，也沒有匯入或匯出；使用者確認是可選的 |
| `memory_mcp.py`（stdio MCP） | 工具庫可以加 stdio MCP 伺服器，但沒有 `cwd` 欄位，路徑要寫絕對路徑（`src/server/tools.ts:557-607`） | 見第四節 |
| PostToolUse 紀錄、`pre_tool_call` | 團隊檢查的 hook：工具呼叫之前和之後各跑一個指令，用於 Claude Code、Codex、Copilot、Muse Code、Pi（`HOOK_PROVIDERS`，`src/shared/types.ts:1829`）；低於完全存取時在 Relay 自己的沙盒裡跑，沒有網路，完全存取時不在沙盒裡，唯讀時不跑（`src/server/checkCommands.ts:22-26`） | Relay 的 hook 是用來檢查的，不是用來記錄的 |
| `plan.py`、`agents.json`、persona | 協調器：輪流方式、自動組隊、首席成員設計團隊、團隊範本 | 重疊 |
| loop 的 verifier / checker | 團隊檢查、首席成員的審閱 | 重疊 |
| campaign、cron | 自動任務、追蹤目標 | 重疊 |
| 資料層儀表板 | AgentsView、設定裡的方案用量 | 重疊 |
| `permissions.md` | 四種權限、各 CLI 的 OS 沙盒、Relay 自己的沙盒、待送出匣 | Relay 的強得多 |
| `sync.py`、transfer | **沒有**：設定、工具庫、記憶、範本都沒有匯出或匯入 | **這是 Relay 真正缺的** |

## 四、今天把 agentic-stack 裝進 Relay 用的專案，會發生什麼事

以下依程式碼和文件推論；Claude Code 的兩列另外用真的 CLI（claude 2.1.332）試過。

| 部分 | 會發生什麼 |
| --- | --- |
| `CLAUDE.md`、`AGENTS.md`、`.cursor/rules` | 各 CLI 照常自己讀。Grok 只在信任的資料夾讀；Muse Code 只在完全存取時讀；Pi 用 `--no-approve` 執行，不讀專案的 `.pi/` 和 `.agents/skills`（`docs/open-agents.md:369`）。 |
| Claude Code 的 `.claude/settings.json` hook | 修正前：Relay 沒有限制 Claude Code 讀哪些設定檔，所以這五個 hook 在每一種權限都會執行，包括唯讀，不會先問，而且在 Claude Code 的沙盒之外（`docs/sandboxing.md:540`）。實測（claude 2.1.332）還發現，專案的 `apiKeyHelper` 與 `.mcp.json` 伺服器也會這樣在啟動時執行。**本分支的修正**（`claudeProjectGate()`，`src/server/agents/claude.ts`）：低於完全存取時，Claude Code 啟動前 Relay 會先問使用者，卡片列出每個檔案和其中的 hook、`apiKeyHelper` 等項目。允許後照常載入，這一輪也不能修改它們。拒絕，或這一輪不能問（首席成員、設為自動拒絕的對話）時，以 `--setting-sources user` 執行，不載入專案自己的任何 Claude Code 設定，包括 `CLAUDE.md`、規則和 skill，並在對話中說明。完全存取時照舊執行。 |
| hook 執行的 Python 檔（`.agent/harness/hooks/*.py`、`.agent/memory/auto_dream.py`） | Relay 內建的保護是 `PROJECT_AGENT_CONFIG`，只用在 Relay 自己的沙盒（開源 agent）和 Copilot。所以在「允許修改檔案」或「替我核准」下，Claude Code、Codex、Grok、Cursor、Muse Code 都能寫 `.agent/`；Antigravity 在工作目錄裡的寫入由 Relay 問使用者（`docs/sandboxing.md:67`）。修正前，Claude Code 自己就能改這些檔案，而 PostToolUse 在同一回合裡、每次符合的工具呼叫之後，就會在沙盒外執行改過的程式；這是 agentic-stack 帶進來的新路徑。**修正後**：「本對話都允許」綁定的指紋涵蓋 hook 指令指名的檔案（`claudeHookFiles()`），檔案一變就再問一次；允許的這一輪也不能寫入它們（`Edit` 拒絕規則與沙盒的 `denyWrite`）。`scripts/cli-check.ts` 用真的 Claude Code 試過：拿掉這些規則時，允許的那一輪改得了 hook 指名的 script，加上後改不了。**還沒涵蓋的**：這些檔案再匯入或執行的檔案。agentic-stack 的 `claude_code_session.py` 會匯入 `.agent/memory/`、`.agent/tools/` 裡的模組，agent 改了它們，下一次 hook 仍會在沙盒外執行。使用者可以自己把 `.agent/**` 加進團隊檢查的保護路徑（`src/server/writeGuard.ts`），各 CLI 會在做得到的範圍內拒絕寫入。 |
| Copilot 的 `.github/hooks/agentic-stack.json` | 低於完全存取時，Relay 會先問使用者才讓 Copilot 啟動（`src/server/agents/copilot.ts:970-1043`）。只裝 agentic-stack 的 Claude Code adapter 也會觸發這個詢問，因為 `.claude/settings.json` 定義了 hook（`copilot.ts:970-975`）。「本對話都允許」綁的是 `.github/hooks` 整個資料夾和 hook 設定檔內容的指紋，不包含 hook 在別處執行的程式（`docs/architecture.md:505`），所以 `.agent/…/copilot_cli_post_tool.py` 改了也不會再問。不過這些 hook 在 Copilot 的沙盒裡執行，而且 Copilot 不能寫它啟動時已存在的 `.agent`（`copilot.ts:671`；macOS 上擋不住把上一層資料夾改名的指令，`copilot.ts:70-75`）。 |
| `.agent/` 是 Antigravity 的設定資料夾 | Relay 把 `.agent` 當成 Antigravity 的專案設定（`AGY_ROOTS`，`src/server/agents/antigravity.ts:242-273`、`src/server/native.ts:1438`）。所以裝了 agentic-stack 之後，Antigravity 今天就會讀 `.agent/rules/*.md`（`native.ts:1475`）；它會不會也載入 `.agent/skills`，沒有查證。低於完全存取時，`.agent` 裡有 `mcp_config.json`、`hooks.json`、`plugins` 或 `plugins.json`，Relay 會先問使用者才啟動它（`antigravity.ts:245`）。agentic-stack 現在沒有建立這些檔案，但兩邊共用一個資料夾，互相干擾已經開始了。另外，agentic-stack 給 Antigravity 的 `ANTIGRAVITY.md`，依 Relay 對 Antigravity 讀哪些檔案的了解（`native.ts:1470-1478`），不會被讀到。 |
| 開源 agent（OpenCode、Goose、Cline、OpenHands、Pi）寫 `.agent/memory/` | 不行。在「允許修改檔案」或「替我核准」下，`.agent` 在 Relay 自己沙盒的唯讀清單裡（`PROJECT_AGENT_CONFIG`，`src/server/relaySandbox.ts:762-793`）。在 Linux 上，`.agent` 不存在時沙盒會在那裡放 `/dev/null`，所以也建不出來（見 `src/server/checkCommands.ts:40-58` 的 `PHANTOM_NAMES`）。 |
| 唯讀模式 | agent 不能照 `CLAUDE.md` 的要求寫記憶。修正後，唯讀時 Relay 一樣會先問；允許後，Claude Code 的 hook 仍會寫 `.agent/memory/`，因為 hook 不受權限限制。 |
| 平行模式 | 每位成員在自己的 worktree 工作，各自寫各自的 `.agent/memory/`。套用一位成員的結果是套上一份 patch（`src/server/workspace.ts:1811-1823`），所以其他成員的記憶變動就丟掉了；要是也套用他們的結果，記憶檔多半會衝突。工作目錄的 diff 和團隊檢查的「誰改了什麼」也會混進記憶檔的變動。 |
| 同一回合有好幾位 Claude Code 成員 | 每位成員的 Stop 都會跑一次 `auto_dream.py`。它用 `fcntl` 鎖檔（`.agent/memory/auto_dream.py:23-52`），所以 POSIX 上不會壞檔；Windows 上沒有鎖，只能盡力而為。 |
| 工具庫匯入 `.agent/skills` | 指向專案根目錄時找不到，原因有兩個：`scanSkills` 會跳過以點開頭的資料夾（`src/server/tools.ts:273`），而且只往下找兩層（`tools.ts:280`），到不了 `.agent/skills/<name>`。直接指向 `.agent/skills` 才能匯入。這些 skill 沒有 `description`，briefing 只會列出名稱和路徑（`prompt.ts:456`），agent 看不出什麼時候該用哪一個。 |
| 把 `memory_mcp.py` 加進工具庫 | 要寫絕對路徑，而且只會指向一個專案的 `.agent`。在 Claude Code、Copilot 下，本機的 MCP 伺服器在沙盒外執行（`docs/sandboxing.md:540, 543`），Cursor、Antigravity 根本沒有沙盒（`docs/sandboxing.md:149, 541-542`）；Codex 沒有查證。所以同樣有「agent 改了程式、之後在沙盒外執行」的問題。 |
| `plan.py` 在成員的回合裡開 `claude -p`、`codex exec` | 開出來的 CLI 承襲成員的環境，所以同一種 CLI 多半就用同一個帳號。在 macOS 和 Linux 上，Relay 停止成員時會連它的整個 process group 一起停掉（`src/server/process.ts:149-152, 332-346`）。但 Relay 看不到它的轉錄、token 用量，也沒替它做權限對應：低於完全存取時，它只受成員那個 CLI 的沙盒限制（Copilot 的沙盒讓指令連得上網路；Cursor、Antigravity 允許執行的指令沒有沙盒，`docs/sandboxing.md:67, 535`）。 |

## 五、為什麼不直接整合

1. **寫在工作目錄裡的記憶，和 Relay 的模型衝突。** Relay 的權限、快照、diff、平行 worktree 和團隊檢查，都把工作目錄當成「任務的產出」。記憶檔放在那裡，會讓使用者看到的變動變得很吵；開源 agent 和 Copilot 不能寫它；平行模式會互相覆蓋。要支援它，就得替每個 CLI 開一個例外的寫入路徑，而那個路徑同時放著 hook 會執行的程式。
2. **它會擴大一個已知的沙盒缺口。** Claude Code 的 hook 本來就在沙盒外執行，而 agentic-stack 把 hook 執行的程式放在 agent 寫得到的地方。本分支的修正讓 Relay 先問使用者、用指紋綁定 hook 指名的檔案，並在允許的那一輪保護它們；但 hook 程式再匯入的模組仍不在保護範圍內。要完全擋住，得把 `.agent/harness`、`.agent/tools`、`.agent/memory/*.py` 加進每個 CLI 的保護路徑，可是這樣 agent 也不能跑 `learn.py` 之類會寫入的工具。比較好的做法是從設計上就不讓「agent 寫得到、又在沙盒外執行」的東西進來，而不是一個一個補洞。
3. **資料夾名稱和 Antigravity 撞在一起**（見第四節）。
4. **重疊太多。** 編排、排程、審查、儀表板、權限，Relay 都有自己的版本，而且跟 Relay 的帳號、沙盒、待送出匣綁在一起。agentic-stack 的版本是給「沒有 Relay」的情況用的。
5. **相依和平台。** 需要 Python 3；鎖檔只在 POSIX 上有；skill 不符合 Agent Skills 規格；專案還在快速變動（v0.20 還沒出 release）。

agentic-stack 有、Relay 沒有的，其實只有一件事：**設定和知識是放在檔案裡、可以搬走的**。換電腦、給隊友，或在 Relay 之外直接用 CLI 時，都帶得走。這件事值得借用。

## 六、建議的設計

### 原則

- **知識的主本放在 Relay。** 匯出成檔案是為了「帶走」，不是讓 agent 在任務裡邊做邊改。這延續[共用記憶](shared-memory.zh-TW.md)的目標：agent 寫的東西沒有使用者同意不能進去，而且 Relay 從不寫入 CLI 自己的記憶資料夾。
- **用現成的格式。** skill 用 Agent Skills 規格；指令用 `AGENTS.md`；其他用 JSON 和 Markdown。不自創 agentic-stack 那種四層結構。
- **匯入時不執行任何東西。** 會執行程式的項目（MCP 伺服器的指令、檢查與 hook 的指令）要讓使用者看過指令、自己勾選，預設不勾。
- **密鑰只帶名字。** 值留在憑證儲存區（`secrets.ts`）。匯入後由使用者在卡片上重新填，跟[只有使用者能做的步驟](user-handoffs.zh-TW.md)的密鑰卡一樣。

### 第 1 步：讀得進 Agent Skills 格式的資料夾

- `scanSkills` 指向一個專案時，也把一份固定清單裡的資料夾當成起點來找：`.agent/skills`、`.agents/skills`、`.claude/skills`、`.github/skills`。其他以點開頭的資料夾照舊跳過。
- 沒有 `description` 時，拿 SKILL.md 正文的第一段來用，並在工具庫的 skill 列上標出「沒有 description」，讓使用者知道 agent 可能用不好它。
- 測試：`test/tools.test.ts` 加上點資料夾和沒有 description 的情況。

### 第 2 步：長期記憶的匯入與匯出

- 匯出：所有筆記（或篩選後的）寫成 JSONL，含文字、範圍、釘選和狀態，以及一份可以直接讀的 Markdown。
- 匯入的來源：
  - 自己匯出的 JSONL。
  - 一般的 Markdown 清單，一個項目一則筆記。
  - agentic-stack：只取 `semantic/lessons.jsonl` 裡已接受、沒被撤回、沒被取代的 lesson，再加上 `personal/PREFERENCES.md` 與 `PROFILE.md`。
- 不論有沒有開啟「要我保留後才使用」，匯入的筆記一律是 `pending`，在長期記憶的清單裡等使用者決定。超過 `MEMORY_LIMITS` 的部分會略過，並說明略過了多少。
- 筆記的 `cwd` 是這台電腦的絕對路徑。匯出時改寫成「相對於某個 git 儲存庫的根目錄」，用 remote URL 辨識是哪個儲存庫；匯入時再對到這台電腦上的資料夾，對不到的就當成「所有資料夾」，或讓使用者自己指定。

### 第 3 步：Relay 設定包（匯出與匯入）

設定包是一個資料夾，可以直接 commit 進 git：

```text
relay-pack/
  pack.json            # 格式版本、建立時間、包含哪些部分
  templates/<id>.json  # 團隊範本：成員、定位、輪流方式、每位成員的 CLI 種類與模型家族、工具
  skills/<name>/…      # skill 的內容（複製進來，Agent Skills 格式）
  mcp.json             # MCP 伺服器：指令或 URL、參數，以及環境變數和 header 的名字（沒有值）
  memory/all.md        # 工具庫的記憶，一份給所有 agent
  memory/<cli>.md      #   每個 CLI 各一份
  notes.jsonl          # 長期記憶（第 2 步的格式）
  checks.json          # 團隊檢查預設與 Hooks
```

- **不包含**：CLI 帳號與登入、API key 和其他密鑰的值、模型連線的 key、對話、資料夾 `data/` 裡的任何東西、自動任務的 webhook token。自動任務要不要放進來是待決問題。
- **匯入**時逐項列出，讓使用者勾選，跟「整理群組」的建議一樣。
  - 跟現有設定同名的項目，標出差異。
  - 範本裡用到這台電腦沒有的 CLI 或帳號時，照範本編輯器現在的做法改用可以用的程式並告知使用者（`src/web/locales/zh-TW.ts:251`）。
  - skill 複製到資料夾 `data/` 裡 Relay 自己管的位置，工具庫再記下那個位置。
- 位置：設定 → 進階，一個新的「設定包」區塊。HTTP API 是 `POST /api/pack/export` 與 `POST /api/pack/import`（先預覽、再套用，兩步），都在 `/api/` 底下。

### 第 4 步：寫成各 CLI 自己讀的檔案

讓設定包在 Relay 之外也能用：使用者按下按鈕後，把設定包寫進使用者選的資料夾。

- 寫進 `AGENTS.md` 的一個段落，用標記包起來，只改段落內的內容。內容是工具庫的記憶，加上釘選的長期記憶。
- skill 寫進 `.agents/skills/<name>/`。
- 需要的話，加一個 `CLAUDE.md`，內容只有 `@AGENTS.md`。

規則：

- 寫入前先給使用者看 diff。
- 只在使用者按下時寫，只寫那個資料夾。
- 不寫 hook，也不寫 MCP 伺服器的設定，因為那些會執行程式。
- 不寫 CLI 的家目錄和記憶資料夾。

### 第 5 步（之後再說）：專案裡的設定包

讓一個儲存庫帶著自己的設定包（例如 `.relay/`），給同一個專案的隊友共用。前提是：

- 先把 `.relay` 加進 `PROJECT_AGENT_CONFIG`，以及每個 CLI 的保護路徑，讓 agent 不能寫它。
- 載入前像 Copilot 的專案 hook 一樣，問使用者並用內容的指紋綁定。
- 專案設定包裡的 MCP 伺服器一律不載入，因為它們在 Claude Code、Copilot 下會在沙盒外執行專案裡的程式，在 Cursor、Antigravity 下則完全沒有沙盒。

## 七、不採用的做法

- **把 agentic-stack 放進 Relay，或替專案安裝它。** 理由見第五節。
- **讓 agent 在任務裡直接寫記憶檔到工作目錄**，無論是 agentic-stack 的 `.agent/memory/` 還是自己的 `.relay/memory/`。和快照、平行模式、權限都衝突。Relay 的 `<remember>`，加上可以開啟的使用者確認，已經涵蓋這個需求。
- **提供 `memory_mcp.py` 那種讓 agent 自己存記憶的 MCP 工具。** [共用記憶](shared-memory.zh-TW.md)把 `remember` MCP 工具延後了，理由之一是工具呼叫會在使用者決定之前就回傳。另外，本機的 MCP 伺服器在 Claude Code、Copilot 下會在沙盒外執行，在 Cursor、Antigravity 下則完全沒有沙盒。
- **agentic-stack 的 `permissions.md` 關鍵字檢查。** 比 Relay 的權限與沙盒弱。
- **用 agent 的指令做 git 同步**（`sync.py` 那種自己 push 的做法）。設定包只是一個資料夾，要不要放進 git、怎麼同步，由使用者自己決定。
- **把 skill 連結進各 CLI 的原生 skill 資料夾**（例如 `.agents/skills` → `.agent/skills`）。Relay 現在用 briefing 交付 skill，所以所有 CLI（包括沒有原生 skill 的）都拿得到。用連結的話，每個 CLI 的讀取規則都要再處理一次，連結也可能指到工作目錄之外。

## 八、待決問題

1. 「可攜」最需要的是哪一種：換電腦、給隊友，還是在 Relay 之外用 CLI？這決定第 3 步和第 4 步誰先做。
2. 自動任務要不要放進設定包？它們綁著帳號、資料夾和觸發來源（郵件帳號、GitHub），換一台電腦多半要重設。
3. 第 1 步要不要特別支援 agentic-stack 的 `triggers`，例如把它併進 description，還是只照 Agent Skills 規格？
4. 長期記憶的 `cwd` 用 remote URL 辨識儲存庫，可是沒有 remote 的儲存庫怎麼辦？
5. 第 5 步的專案設定包要不要做？做的話，跟 `AGENTS.md`、`.claude/` 這些 CLI 自己的檔案怎麼分工？
6. ~~Claude Code 會在每一種權限下執行專案 `.claude/settings.json` 的 hook，而且不先問。~~ 已在本分支修正（`claudeProjectGate()`，見第四節），範圍也擴大到 `apiKeyHelper`、`.mcp.json` 伺服器，以及專案的 skill、subagent 與指令。還沒決定的是：hook 程式再匯入的檔案要不要也算進指紋，例如指紋涵蓋 hook 指名的檔案所在的整個資料夾？

## 九、今天就想一起用的話

- 只把 agentic-stack 的 skill 加進工具庫：直接指向 `.agent/skills`，再替每個 SKILL.md 補上 `description`。
- 低於完全存取時，Relay 會在 Claude Code 啟動前先問。不想讓這些 hook 執行就拒絕：這一輪不載入專案自己的任何 Claude Code 設定，包括 `CLAUDE.md`。或者在設定裡把 Claude Code 帳號的「設定檔與 plugin 裡的 hook」關掉，改由 Relay 的長期記憶記東西；這個開關對這個帳號的每一種權限都有效，但 `.mcp.json` 伺服器等其他項目仍會先問。
- 把 `.agent/**` 加進團隊檢查的保護路徑，讓 agent 不能改 hook 會執行的程式。
- 不要用平行模式跑裝了 agentic-stack 的專案。
- 不要在成員的回合裡跑 `plan.py`、`sync.py`。
- 想把 agentic-stack 的 lesson 帶進 Relay，現在只能手動把 `LESSONS.md` 的內容貼進工具庫的記憶。
