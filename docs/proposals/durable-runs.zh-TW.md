[English](durable-runs.md) | **繁體中文**

# 持久執行

> **狀態：已完成（2026-12-12），schema 70。** Temporal 給 workflow 的東西裡，對 Harness Relay 有用的那些（每次執行一筆紀錄、比程序活得久的計時器、只處理一次的訊號、卡住的 worker 的看門狗、縮短的歷史、發生過什麼的日誌），建在 Harness Relay 自己的 SQLite 資料庫與排程器上，不用 Temporal Server，也不重播。它取代了六個機制，它們各自用自己的方式保存執行的一部分狀態。程式碼：`src/server/durableRuns.ts`、`src/shared/durable.ts`、`src/server/heartbeat.ts`、`src/server/continueAsNew.ts`；證明：`bend/durable.bend`、`LAWS.bend` 與 `PROOF.bend`（第 10 節）。見[提案](README.zh-TW.md)與[跨數天的任務](multi-day-runs.zh-TW.md)：這裡解決了後者的 A1（用量上限的重置）、A4 剩下的缺口、A7、B1（卡住的回合）與 B3（全新 session 的完整歷史），並緩解了 A3（提醒使用者自動任務在等）。

## 1. 為什麼

Harness Relay 早已自己手工做出半個持久的執行環境。最糟的是這一半散在六個地方，每個都用自己的方式保存執行的一部分：

| # | 在哪裡 | 保存什麼 | 出了什麼問題 |
| --- | --- | --- | --- |
| 1 | `conversations.resume`（`RunResume`，schema 67） | 執行的回合進行到哪裡，連同自動接續了幾次、停止是否乾淨 | 只有團隊的回合：在團隊檢查、修正或首席成員審閱時停止的執行，或接下來輪到佇列的執行，都會遺失；追蹤目標的執行與設計團隊的執行什麼都不保存 |
| 2 | `schedules.tracking.inFlight`、`tracking.retry` | 追蹤目標的排程進行中的執行、它的重試 | 第一條恢復路徑之外的第二條（`Scheduler.recover()`），在另一張表、以另一個順序；重新啟動後的重試可能輸給這段期間錯過的時間 |
| 3 | `conversations.pause` | 在等使用者的執行 | 沒有任何東西提醒任何人；執行一旦暫停，就沒有自己的狀態 |
| 4 | `turnRecovery.ts`、`passedOver` | 重試之間的等待、被略過十分鐘的模型 | 在記憶體中：重新啟動就忘了失敗過的模型；方案的用量上限直接讓執行失敗，不論它多快就會重置 |
| 5 | 回合的時間上限 | 預設 24 小時 | 卡住的 CLI 唯一的限制：不再回應的 CLI 會佔住它的對話一整天 |
| 6 | `JobManager` 的背景工作喚醒 | 在暫停送出的佇列裡等待的背景工作結束，每 30 秒再看一次 | 在記憶體中（`jobWakeRetries`）：重新啟動就忘了；沒有東西防止一個背景工作的結束喚醒團隊兩次 |

除了這六個，自動任務的事件或 webhook 呼叫，它的執行失敗時就直接遺失（A7）；全新的 session 不論對話多長，都會收到整段對話（B3）。

## 2. 從 Temporal 拿了什麼、沒拿什麼

Temporal Server 是一個獨立的服務（一個 Go 伺服器加一個資料庫），由 worker 依事件歷史，以確定的方式重播 workflow 的程式碼。Harness Relay 是一個本機程序（桌面 app、`npm start`、Docker、WSL2），它的工作是一組在真實資料夾裡產生副作用的 CLI，即時串流，執行中可以引導與核准。重播不適用：CLI 的一輪既不能重播，也不能變成確定的；為可重播的程式碼管理版本，也會拖慢協調器的每一次修改。所以這裡保留 Harness Relay 的模型（明確的狀態，每一步都存下，下次啟動時讀回來），只拿 Temporal 的基本元件：

| Temporal | 這裡 |
| --- | --- |
| workflow 的一次執行與它的狀態 | `durable_runs`：每次執行一筆紀錄，不論是什麼開始的，它的狀態與階段由 `canTransitionRunStatus()` 與 `canAdvancePhase()` 檢查 |
| 持久的計時器（`workflow.sleep`） | `durable_timers`，排程器每幾秒看一次，每個只觸發一次 |
| activity 的 heartbeat timeout | `TurnHeartbeat`：`turnHeartbeatMinutes` 內什麼都沒說的 CLI 會被停下，它的回合再試一次 |
| 訊號，含去重 | `durable_signals`：事件觸發條件找到的東西、webhook 的呼叫、背景工作的結束，在處理之前先記下，依 key 區分，在上限內重試 |
| Continue-As-New | 縮短全新 session 的歷史：最舊的訊息變成摘要，最新的照原樣 |
| 事件歷史 | `run_events`：每次執行經過的日誌，只供閱讀；不從它重播任何東西 |

## 3. 設計

每個事實一個擁有者，每個決定一條路徑，所有計時器一個分派者。

### 3.1 執行紀錄（`durable_runs`）

每次執行從開始到結束都有一筆紀錄，不論是什麼開始的：使用者的訊息、「繼續」、重試、回答、自動任務設定的時間、它的 **立即執行一次**、它的事件觸發條件或 webhook、背景工作的結束、團隊檢查的修正、專案任務的喚醒（`origin`）。它保存：

- **`status`**：`running`、`waiting_user`（有成員在問使用者）、`sleeping`（用量上限），之後是 `completed`、`failed` 或 `aborted` 之一，此後不再改變（`isTerminalRunStatus()`）。
- **`phase`**：`planning`（首席成員設計團隊）、`turns`、`checks`、`auto_fix`、`lead_review`、`done`。只會往前，絕不回到 `planning`。
- **`checkpoint`**（`DurableCheckpoint`），停止時不能遺失的東西：回合進行到哪裡（`resume`：`RunResume`，和以前一樣）、排程還依賴它時，它是追蹤目標的排程的哪一次執行（`tracking`，以前的 `tracking.inFlight`）、開始它的訊號、它的結尾正要做的那一步（`answerNext`、`autoFixNext`）、它何時從休眠醒來，以及它的語言。
- **`resumes`** 與 **`clean`**：重新啟動連續自動接續了它幾次，以及上一次停止時是否沒有 CLI 還在執行（以前在 `RunResume` 裡）。

一個對話最多只有一次還沒結束的執行：新的執行會結束其他的（`createRun()`：在等使用者的算 `completed`，當作已回答；執行中或休眠中的算 `aborted`，當作被取代），連同它們的計時器。執行結束時，它的狀態只在一個地方決定（`endRunRecord()`）。

### 3.2 一條恢復路徑

啟動時，在排程器第一次查看之前，`Orchestrator.resumeInterrupted()` 讀出每一筆仍是 `running` 的紀錄，由 `recoveryStep()`（`src/shared/durable.ts`，在 `bend/durable.bend` 中證明）決定它怎麼處理：

| 步驟 | 何時 | 會怎樣 |
| --- | --- | --- |
| `settle` | 這段期間對話被拿去做別的事，或沒有剩下要做的 | 紀錄以 `aborted` 結束 |
| `wait_user` | 有成員在問使用者 | 紀錄等待回答（`waiting_user`） |
| `retry_tracked` | 追蹤目標的排程的執行，排程仍依賴它 | 排程現在就重試它（`retryTracked(…, restarted)`），排在這段期間錯過的時間之前 |
| `hand_back` | 還有回合，但連續重新啟動的次數用完了 | 一則說明請使用者按「繼續」 |
| `resume_session`、`resume_fresh` | 還有回合，也還有重新啟動的次數 | 執行在自己的紀錄裡接著做，先計數；乾淨停止之後在成員自己的 session，當掉之後在新的 session |
| `answer`、`auto_fix`、`drain_queue` | 它的回合已經結束，結尾正要開始確認過的團隊、修正或佇列裡等待的訊息，且還有重新啟動的次數 | 開始那一次執行 |

`Scheduler.recover()` 和另外那條進行中執行的路徑都拿掉了：追蹤目標的排程的執行和其他執行一樣，是一筆紀錄。

### 3.3 計時器（`durable_timers`）

一張表，一個分派者：`Scheduler.durableTimersTick()` 取走每個到期的計時器（`claimTimer()`：只一次、絕不提前、取消後絕不觸發），交給 `Orchestrator.handleDurableTimer()`，用設定它的那一方的語言。`dedupe_key` 讓每個用途只有一個計時器。

| 種類 | 由誰設定 | 做什麼 |
| --- | --- | --- |
| `usage_reset` | 在方案的用量上限上用完重試與模型的回合（3.4） | 喚醒休眠中的執行 |
| `signal_retry` | 執行失敗的事件或 webhook 呼叫（3.6） | 再送一次同樣的事件 |
| `queue_retry` | 在會自己放行的佇列裡被擋住的背景工作結束 | 擋住的情況結束後送出，每 30 秒看一次，最多 60 次 |
| `pause_reminder` | 在有自動任務的對話裡，有成員問使用者 | 4 小時後留一則說明，只一次：回答之前，自動任務的時間都會略過 |
| `model_cooldown` | 被略過的模型（`passOver()`） | 不觸發任何東西：選模型的回合會讀它（`cooling()`），所以重新啟動不再忘記它 |

回合重試之間的等待仍留在回合裡（10 秒到 2 分鐘，`waitOrStop()`）：重新啟動反正會中斷這一輪，執行再經由 3.2 接著做。追蹤目標的排程的重試仍是排程自己的時間（`tracking.retry` 與 `nextRunAt`），它自己的路徑本來就會保存。

### 3.4 在用量上限中休眠

成員的一輪因方案的用量上限失敗、已經沒有重試，也沒有其他模型或帳號可換，而它的 provider 說得出用完的時段何時重置（`ProviderUsage`，一個到了 100% 且有 `resetsAt` 的時段）時，執行會休眠而不是失敗：它的紀錄變成 `sleeping`，在重置時間再加一分鐘設一個 `usage_reset` 計時器，回覆會說明何時接著做。到了那時（中間重新啟動過也一樣），它會從回合進行到的地方接著做，仍是同一次執行，一輪失敗的成員先發言。以下情況絕不休眠：其他種類的錯誤、已停止的執行、重置時間不明、已經過去或在 7 天以後（`usageResetWakeAt()`）、追蹤目標的排程的執行（由它的排程重試）或團隊設計。這段期間使用者送出的訊息會取代它，並取消喚醒。

### 3.5 回合的看門狗（`TurnHeartbeat`）

成員的 CLI 的每個事件都算是它還活著的跡象。`turnHeartbeatMinutes`（預設 15，`RELAY_TURN_HEARTBEAT_MIN`，0 表示關閉）內什麼都沒說的 CLI 會被當成卡住：這次嘗試會被停下，這一輪照平常的方式重試（當作 `connection` 錯誤）。CLI 有工具呼叫正在進行時（建置、跑測試、subagent，可能很久都不說話）絕不觸發，有核准或接手瀏覽器在等使用者時也不會（`heartbeatExpired()`）。永遠不結束的工具呼叫，仍由回合的時間上限限制。

### 3.6 訊號（`durable_signals`）

從外部開始執行的東西，在處理之前先記下：事件觸發條件找到的東西、webhook 的呼叫、背景工作的結束。一個 key（`job:<id>`）讓一個背景工作的結束不會喚醒團隊兩次。它的經過：`pending`，有執行接下它時變成 `delivered`，之後那次執行順利就是 `completed`，失敗就重試：事件或 webhook 呼叫在 2 分鐘與 10 分鐘後再送一次（`signal_retry`），總共 3 次，不論有沒有執行接下，每次都算一次，之後是 `dead_letter`，並留一則說明請使用者按 **立即執行一次**。當下就被拒絕的 webhook 呼叫（團隊在忙）算已處理：呼叫的程式收到了 409，會再呼叫。背景工作的結束絕不送兩次（它的訊息已經在對話裡）。

### 3.7 全新 session 的歷史（Continue-As-New）

開全新 session 的成員（新加入的成員、換了模型、當掉之後）以前會收到整段對話。超過 `freshHistoryMaxChars`（預設 200,000，`RELAY_FRESH_HISTORY_MAX_CHARS`，0：整段對話）時，`compactFreshHistory()` 讓最新的訊息照原樣送出（在上限的 70% 以內；最後一則不論多長；整個上限容得下時，最多到最新的 8 則），較舊的則給成一個 `<carry_over_snapshot>` 區塊，直接從訊息本身整理，不另外問模型：一開始的要求、那一段裡最新的使用者訊息、追蹤中的目標與它最新的 5 則進度、改過的檔案、最新 10 則回覆的第一行，以及還沒處理的問題與步驟，和 prompt 裡的每個區塊一樣當成資料跳脫。成員把它們全部算作看過，所以它在自己 session 裡的下一輪只會拿到新的內容。接續的 session 絕不縮短：它已經有這段對話了。

### 3.8 執行日誌（`run_events`）

每次執行的經過，邊進行邊附加：開始、各階段、暫停、休眠、接著做、結束；每一輪的開始、重試、換模型、失敗、看門狗；計時器與訊號。只供閱讀（不從它重播任何東西），而且絕不記訊息或錯誤的文字：只有名稱、種類、次數與 id。每個對話保留最新的 500 筆、最新的 50 次已結束的執行；用過的計時器與已處理的訊號保留 30 天。

### 3.9 之前與之後

| # | 之前 | 之後 |
| --- | --- | --- |
| 1 | `conversations.resume`，只有團隊的回合 | 執行紀錄的 `checkpoint.resume`、`resumes` 與 `clean`；每個階段與來源都有紀錄，在回合之後停止的，下次仍會開始接下來的步驟 |
| 2 | `tracking.inFlight` 與 `Scheduler.recover()` | 執行紀錄的 `checkpoint.tracking`，和任何執行一樣由 `recoveryStep()` 恢復；排程只保留它的重試時間 |
| 3 | `conversations.pause` | 仍是暫停所保存內容的唯一存放處；紀錄說明執行在等（`waiting_user`），`pause_reminder` 計時器在對話裡說一次 |
| 4 | 記憶體中的 `passedOver`；用量上限讓執行失敗 | `durable_timers` 中的 `model_cooldown` 紀錄；重置時間已知的用量上限會休眠到那時（`usage_reset`） |
| 5 | 只有回合的 24 小時上限 | 上限之內再加上 `TurnHeartbeat` |
| 6 | 記憶體中的 `jobWakeRetries` | `queue_retry` 計時器；背景工作的結束是一個訊號，只處理一次 |

## 4. 資料庫（schema 70）

第 70 版的遷移新增 `durable_runs`、`durable_timers`、`durable_signals` 與 `run_events`，每一張都隨對話刪除。它搬移舊版本停止時還在進行的東西：每個有效的 `conversations.resume` 變成一筆 `running` 紀錄（它的 `resumes` 與 `clean` 搬到紀錄上），每個 `tracking.inFlight` 變成它所在對話的一筆 `running` 紀錄，帶著它的 `tracking`；然後兩者都清掉。這樣，被舊版本停下的執行會和原本一樣接著做。

## 5. HTTP API

兩個唯讀的路由，和其他路由一樣需要登入：

- `GET /api/conversations/:id/durable`：對話目前的執行、最近的執行、待觸發的計時器、最近的訊號與它的日誌（`DurableConversationView`）。
- `GET /api/conversations/:id/runs/:runId/events`：一次執行的日誌；屬於其他對話的執行回 404。

沒有開始、取消或喚醒任何東西的路由：只有協調器會改這些紀錄。

## 6. 證明（Bend 2）

`bend/durable.bend` 為這些決定建模，`LAWS.bend` 寫出它們，`PROOF.bend` 證明它們（第 10 節）；`test/bend-verify.test.ts` 在每個輸入上拿編譯後的模型對照 `src/shared/durable.ts`。證明了：

- 結束的執行（`completed`、`failed`、`aborted`）絕不再改變；`done` 是最後的階段，`planning` 絕不再回來。
- 恢復：這段期間被拿去做別的事的對話會結束它的執行；在等使用者的絕不自己接著做；追蹤目標的排程的執行交給它的排程；到達上限，以及上限為 0 時，回合交還給使用者；等著的步驟絕不在超過上限後執行；沒有剩下要做的執行會結束；當掉之後成員開新的 session，乾淨停止之後接續原本的。
- 計時器只觸發一次、絕不提前、取消後絕不觸發。
- 執行只為用量上限休眠，停止後絕不休眠，只為上限內即將到來的重置休眠。
- 看門狗在關閉時、等使用者時或工具呼叫期間絕不觸發。
- 已處理或已放棄的訊號絕不再處理；訊號絕不超過上限重試；還沒到上限的失敗訊號會重試。
- 歷史只為全新 session、只在開啟時、只在超過上限時縮短；符合這些時一定縮短。

## 7. 不做的事

- **沒有 Temporal Server，也不重播**，原因見第 2 節。
- **日誌還沒有介面**：紀錄經由那兩個路由讀取。之後可以在對話中用一次執行的面板顯示它們。
- **提醒是對話裡的一則說明**，不是另外的通知：成員提問本來就會和以前一樣通知使用者。
- **休眠中執行的團隊檢查會等它醒來**：檢查在執行結束時才跑，和任何執行一樣。如果這段期間使用者的訊息取代了它，跑的是新執行的檢查。
- **永遠不結束的工具呼叫**仍只受回合的時間上限限制：看門狗不管工具呼叫。
- **追蹤目標的排程的執行不會**在用量上限中休眠：它的排程的重試與下一次時間已經會處理。
