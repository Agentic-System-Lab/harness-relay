[English](README.md) | **繁體中文**

# 提案

Harness Relay 還沒有的功能的設計。這個資料夾裡的東西都還沒實作，除了各提案狀態寫明已完成的部分：app 現在的樣子以[架構](../architecture.zh-TW.md)和[開發者說明](../developer-guide.zh-TW.md)為準。

| 提案 | 狀態 | 摘要 |
| --- | --- | --- |
| [排程與事件觸發的執行](triggers.zh-TW.md) | 第一步（排程）與第二步（webhook，屬於排程）已完成，第三步做成排程的選項；排程也可以追蹤目標，以及在某件事發生時啟動（新郵件、即將開始的行程、pull request 或失敗的 CI、檔案；可以等一件或好幾件；由 Harness Relay 自己檢查）；各有自己 webhook 的具名觸發器尚未開始 | 對話自己開始一輪：依排程，或在本機程式回報事件時。 |
| [用 OAuth 登入的帳號](oauth.zh-TW.md) | 核心已完成，含 Microsoft 365 與 Outlook.com 的行事曆（Graph）、Google 日曆（用權杖的 CalDAV）、Microsoft 365、Outlook.com 與 Gmail 的郵件（IMAP 與 SMTP 加上 XOAUTH2），另有各自授權的 Google Drive 讀取、Google 文件編輯，以及工具庫中遠端 MCP 伺服器自己的登入 | 這些服務與需要登入的 MCP 伺服器共用一個登入介面：權杖會自動更新並存在憑證儲存區，由行事曆與郵件工具以及郵件觸發使用，並交給每一回合的 MCP 伺服器。 |
| [agent 之間共用的記憶](shared-memory.zh-TW.md) | 尚未開始 | agent 建議要記下的筆記，由使用者決定是否加進工具庫的記憶；依專案分的記憶；匯入各 CLI 自己記住的東西。 |
| [網站預覽與 Generative UI](preview-and-generative-ui.zh-TW.md) | [應用程式預覽](app-preview-runtime.zh-TW.md)已實作；互動式回覆已獨立為 [Generative UI 整合設計](generative-ui.zh-TW.md) | 在聊天旁的面板試用 agent 做的網站，並把錯誤交回給 agent；回覆裡的互動 UI 見獨立提案。 |
| [Generative UI 整合設計](generative-ui.zh-TW.md) | 已實作（宣告式 `relay-ui` 18 種元件、零 JS 純 AST 反應式試算、零連網沙盒 `relay-html` 與右側展開面板、Bend 2 形式驗證 `bend/generative_ui.bend`），開關位於「設定 → 進階 → 工具庫 → 互動式回覆」（預設開啟） | 讓十二個 CLI 的回覆以三層漸進式介面動態呈現：宣告式原生元件（指標、比較矩陣、可篩選排序表格、分頁、原生 SVG 圖表、決策卡）、零 JS 純 AST 反應式試算、以及零連網沙盒互動畫布（可展開至右側面板）。 |
| [agent CLI 自己的功能](agent-cli-features.zh-TW.md) | 第 1 到 8 步已完成，依各 CLI 自己的 schema、隨附程式碼與執行檔實作（還沒有實際執行過）；Cline 的 subagent 在完全存取以外也關閉；Antigravity 與 Muse Code 的背景工作沒有等待（它們不回報何時結束）；Copilot 的 AI credits 有計入但沒有顯示。第 9 步（把已檢查的版本往前移）與實際測試仍待完成 | 十二個 CLI 本身做得到、Harness Relay 還沒用上的：受管理且看得到的 subagent 與 workflow、端點模型的 context window、計畫、提問、引導執行中的回合、結構化回答與預算。 |
| [每種應用程式都用同一種方式預覽](unified-app-preview.zh-TW.md) | 第 1 到 3 步已完成（`Dockerfile` 應用程式、終端機、compose），含 agent 的說明；Relay 自己的 builder 與只允許 registry 的 proxy，以及自動產生的建置仍未完成 | 任何語言都用同一種方式預覽：專案宣告的 `Dockerfile` 或 compose 檔，應用程式提供 HTTP 時顯示網頁、沒有時顯示終端機，資料庫之類的服務放在無法對外連線的網路上。 |
| [Office 文件](office-documents.zh-TW.md) | 尚未開始；一份調查（2026-11-22） | 透過 Graph 處理 OneDrive 與 SharePoint 裡的 Word、Excel、PowerPoint，Claude 的 Microsoft 365 connector，macOS（Office for Mac、Pages、Numbers、Keynote）與 Windows 的桌面 app，以及 Linux；有哪些官方 MCP 伺服器（Work IQ、Apple 的 iWork）。 |
| [發布預覽過的應用程式](app-publish.zh-TW.md) | 第 1 與第 2 步已完成（Render 靜態網站與 web service、PostgreSQL 改用 Neon 並執行初始化腳本、更新、取消發布）；尚未用真的帳號試過；其他雲端業者未開始 | 使用者試過的預覽，用同一份快照、經由私人 GitHub 儲存庫，一鍵發布到使用者自己的 Render 與 Neon 帳號。 |
| [只有使用者能做的步驟](user-handoffs.zh-TW.md) | 已完成密鑰卡、固定指令（試跑、待送出匣、自動任務）、互動指令、交出瀏覽器（視窗、畫面串流）、檔案面板的編輯，以及步驟卡；要一直執行的程式和接收外部 webhook 還沒做 | 用卡片提供密鑰，值不進聊天也不給 agent；Relay 帶著密鑰執行固定指令（試跑、定時執行，或在待送出匣核准後執行）；以及由使用者接手的步驟：互動指令和瀏覽器。 |
| [會議筆記](meetings.zh-TW.md) | 第 1 步（本機會議筆記：右側會議面板、精簡會議卡、跨頁錄音條、雙聲道＋可選畫面截圖、whisper.cpp 轉寫、`meeting_transcript` 工具與桌面端 loopback）已完成；第 2 至 5 步（行事曆會議連結、平台逐字稿匯入與 Teams 會議聊天）未開始；附互動原型 [`design/preview/meetings.html`](../../design/preview/meetings.html) | 像 Grok Bot 的會議功能那樣替 Meet、Zoom 與 Teams 通話做筆記，但不用 bot：從「新對話 ▾ → 新會議筆記」、對話頂列、收件匣行事曆通知或專案進入，以右側會議側邊面板（即時逐字稿、我的速記、會議背景）搭配左側精簡會議卡與跨對話全域錄音條在本機以 whisper.cpp 轉寫，會中隨時「問團隊」，結束後銜接成果卡、待送出匣決定卡、專案看板卡片與自動任務；接著是會後讀平台逐字稿與 Teams 會議聊天。 |
| [跨數天的任務](multi-day-runs.zh-TW.md) | 部分完成（一輪之內的 A1、A4：2026-12-09；A1 的用量上限重置、A7、B1、B3 與重新啟動的缺口：[持久執行](durable-runs.zh-TW.md)，2026-12-12）；一份盤點（2026-11-24） | 現在能不能讓 agent 穩定地跨數天執行任務（自動任務加上追蹤目標、重試、重啟恢復），以及還有什麼會讓這種任務停下、漏掉 run 或變差：額度用完和登入失效沒有處理、重試與恢復的缺口、卡住的 turn、全新 session 送出的完整歷史、只增不減的資源；以及建議的處理順序。 |
| [持久執行](durable-runs.zh-TW.md) | 已完成（2026-12-12，schema 71 到 74） | 每次執行一筆紀錄，不論是什麼開始的，重新啟動後由同一條路徑恢復；比程序活得久的計時器（用量上限的重置、事件的重試、被擋住的背景工作結束、提醒、被略過的模型）；卡住的 CLI 的看門狗；只處理一次的訊號；縮短全新 session 的長歷史；每次執行的日誌。Temporal 提供的東西，建在 Harness Relay 自己的資料庫上，不用 Temporal Server，也不重播；它取代了六個機制，它們各自用自己的方式保存執行的一部分。 |
| [可攜的 harness](portable-harness.zh-TW.md) | 尚未開始；一份調查（2026-11-29）。調查中發現的「Claude Code 不經詢問就執行專案自己的 hook、`apiKeyHelper` 與 `.mcp.json` 伺服器」已修正：低於完全存取時會先問 | Harness Relay 該不該整合 [agentic-stack](https://github.com/codejunkie99/agentic-stack)（放在專案裡的 `.agent/` 資料夾，裝著記憶、skill 與 hook）：不建議，它的記憶與 hook 和 Relay 的沙盒、快照衝突。改為借用它的做法：匯入 Agent Skills 資料夾與長期記憶；一份可以放進 git 帶著走的 Relay 設定包，裝著範本、工具庫、記憶與檢查；並寫成 `AGENTS.md` 與 `.agents/skills`，讓 Relay 之外的 CLI 也能用。 |

## 這個資料夾的用法

- 一個提案一個檔案，兩種語言都要有（`<name>.md` 和 `<name>.zh-TW.md`），一起修改。
- 提案要寫清楚：現在有什麼、缺什麼、建議的設計、不採用的做法和原因、還沒決定的問題。
- 提案的某一部分做出來時，在同一個 commit 裡把那部分寫進架構文件和開發者說明（兩種語言），並更新這裡的狀態。全部做完或決定不做時，刪掉該檔案，並在 commit 訊息裡說明。
