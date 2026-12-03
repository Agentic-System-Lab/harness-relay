[English](generative-ui.md) | **繁體中文**

# Generative UI 整合設計：讓團隊回覆更動態與智能

> **狀態：已實作（三層核心架構、十二個 CLI 完整支援與 Bend 2 形式驗證）。** 本提案設計已於 `feat/generative-ui` 分支實作完成：功能開關位於「**設定 → 進階 → 工具庫 → 互動式回覆**」（預設開啟，環境變數 `RELAY_GENERATIVE_UI=off` 可預設關閉），已通過離線 12 CLI 整合測試、本機已登入 CLI（Codex、Grok、Cursor、Antigravity）實測，以及 Bend 2 形式驗證（`bend/generative_ui.bend`、`LAWS.bend`、`PROOF.bend` 與 `test/bend-verify.test.ts`）；詳見[架構](../architecture.zh-TW.md)、[開發者說明](../developer-guide.zh-TW.md)與[使用者說明](../user-guide.zh-TW.md)。可搭配互動式原型 [`design/preview/generative-ui.html`](../../design/preview/generative-ui.html) 瀏覽設計。

## 目錄

1. [為什麼要做（現況與斷點）](#1-為什麼要做現況與斷點)
2. [核心設計原則與範圍](#2-核心設計原則與範圍)
3. [系統架構總覽（三層漸進式呈現）](#3-系統架構總覽三層漸進式呈現)
4. [第一層：宣告式原生 UI（`relay-ui`）](#4-第一層宣告式原生-uirelay-ui)
5. [第二層：安全反應式狀態（零 JS 即時互動）](#5-第二層安全反應式狀態零-js-即時互動)
6. [第三層：沙盒互動畫布（`relay-html`）](#6-第三層沙盒互動畫布relay-html)
7. [智慧呈現與串流體驗（避免雜訊與破版）](#7-智慧呈現與串流體驗避免雜訊與破版)
8. [多成員協作、暫停、分支與分享整合](#8-多成員協作暫停分支與分享整合)
9. [UI/UX 規範（對齊設計語言 v1）](#9-uiux-規範對齊設計語言-v1)
10. [安全模型與威脅對照](#10-安全模型與威脅對照)
11. [形式驗證（Bend 2 不變式）](#11-形式驗證bend-2-不變式)
12. [資料結構、資料庫與 HTTP API](#12-資料結構資料庫與-http-api)
13. [分階段實作路線圖](#13-分階段實作路線圖)
14. [考慮過的其他做法與待決問題](#14-考慮過的其他做法與待決問題)
15. [測試策略](#15-測試策略)

---

## 1. 為什麼要做（現況與斷點）

### 現在有什麼

Harness Relay 目前已建立相當完整的結構化卡片與預覽管線：

- **回合後處理與專用卡片**（`src/server/orchestrator.ts`）：成員回覆結束後，依序抽出 `<remember>` / `<forget>`（`takeMemory`）、`<schedule>`（`takeSchedule`）、`<task-*>`（`takeTask`）、`<secret>` / `<command>` / `<interactive>`（`takeHandoffs`）、`<progress>`（`takeProgress`）、`[ASK_USER]`（`takeAsk`）與 `<steps>`（`takeSteps`），轉為 `MessagePart` 持久化於 SQLite，並在串流期間由 `MessageItem.tsx` 以 `without*` 系列函式隱藏未閉合標籤。
- **靜態視覺與應用程式預覽**：回覆支援 GFM Markdown、本機圖片與影片（經 `/media` 端點）、```` ```mermaid ````（靜態 SVG `<img>`）、成果卡（`ResultCard.tsx`），以及完整的容器化與靜態 **App 預覽**（`src/server/appPreviews.ts`、`previewContainer.ts`、`previewRuntime.ts`）。
- **提問暫停與單獨回覆機制**：`[ASK_USER]` 與 `<steps>` 會標記 `msg.asked = true` 並建立 `conversation.pause`（`RunPause`）；在平行模式下，使用者回答某位成員的 `<steps>` 卡片時，`StartOptions.answers` 只喚醒該成員，其餘提問者繼續等待（`askingReplies()`）。
- **右側側邊面板槽位**：檔案、App 預覽與電腦面板共用可拖曳寬度的右側面板（`--preview-width` 與 `PanelDivider.tsx`），手機自動轉全螢幕並統一用 `DialogClose`「關閉」。

### 缺什麼（為什麼回答還不夠「動態與智能」）

1. **資訊密度高時仍是文字牆**：比較三家報價、分析效能數據、拆解多方案利弊、解釋財務試算時，成員只能輸出長篇 Markdown 與靜態表格，使用者難以篩選、排序、切換視角或即時試算參數。
2. **決策與澄清仍靠打字**：`[ASK_USER]` 只能讓成員把選項寫成純文字條列，使用者必須讀完再手動輸入「選方案 B，預算改 5000，不要深色模式」；`<steps>` 只適用於外部操作清單，不適用於方案選擇或參數表單。
3. **缺少輕量即時互動中介層**：目前介於「純靜態 Markdown」與「開一個完整專案並啟動 App 預覽（Docker / 獨立 origin）」之間是空白的。唯讀對話、快速提問（如新對話範例膠囊「規劃東京行程」「解釋複利」）無法直接呈現可操作圖表、互動試算或動態視覺解說。
4. **多成員回覆難以一目了然地對照**：圓桌、平行與首席成員審閱（`LeadReview`）常產出多面向的結構化洞察，但缺乏一致的指標卡、對照矩陣與漸進折疊容器。

---

## 2. 核心設計原則與範圍

### 目標

- **十二個 CLI 一律適用、唯讀模式也能用**：透過純文字協定與寬容解析，不依賴特定廠商的 function calling schema 或 MCP UI 擴充，Claude Code、Codex、Grok、Cursor、Antigravity、Copilot、Muse Code 與五個開源 agent 都能以相同方式產出動態 UI。
- **先用原生、再進畫布、複雜才開預覽**：優先使用零腳本、完全遵守設計語言 v1 的宣告式原生元件（`relay-ui`）；需要自訂互動模擬或客製視覺時，才落入無網路不透明 origin 的沙盒畫布（`relay-html`）；多檔案完整應用程式仍走既有 App 預覽。
- **不取代既有安全與業務卡片**：待送出匣（Outbox）、權限核准（Approval）、密鑰卡（`<secret>`）、固定指令（`<command>`）、互動指令（`<interactive>`）、外部步驟（`<steps>`）與自動任務提議（`<schedule>`）維持各自專屬管線，Generative UI **絕不能**偽裝或繞過它們。
- **串流自然、永不破版**：串流過程中絕不暴露半截原始 JSON 給使用者；解析失敗、超限或不支援的欄位一律平滑降級。
- **永遠以人為把關**：任何互動畫布都無法自動發送訊息或觸發成員回合；使用者點擊送出或主動操作表單才送出訊息。

### 不在範圍內

- 取代現有 App 預覽的多檔案建置、後端容器與雲端發布流程。
- 讓成員自動點擊或操控自己的 Generative UI 畫面。
- 承載外部網路資源或第三方 CDN 套件（如從 CDN 載入 React / D3 / Chart.js）。
- 直接支援 MCP Apps（`ui://`）或 AG-UI 協定作為主傳輸層（見第 14 節；但元件語意設計保持與 A2UI 概念相容，未來可映射）。

---

## 3. 系統架構總覽（三層漸進式呈現）

Generative UI 採用**三層漸進式能力階梯**，依任務需求自動對應到最輕量且最安全的呈現層：

```mermaid
flowchart TD
  CLI["12 個 Agent CLI 回合串流輸出"] --> STREAM["串流遮罩與漸進解析\nwithoutUiTail() + parseUiIncremental()"]

  STREAM --> T1["第一層：宣告式原生 UI\nrelay-ui 區塊\n零 JS · 設計語言 v1 原生元件"]
  STREAM --> T2["第二層：安全反應式狀態\nrelay-ui 內建 state + 純 AST 表達式\n無 eval · 即時試算與條件欄位"]
  STREAM --> T3["第三層：沙盒互動畫布\nrelay-html 區塊 / 內嵌 .html\niframe srcdoc · opaque origin · 零連網"]

  T1 --> MODE{"是否含互動決策元件？"}
  T2 --> MODE

  MODE -- "僅呈現 / 探索\n(metrics, chart, table, tabs, comparison)" --> RENDER["內嵌於訊息流\n支援排序/篩選/切換/即時試算\n不暫停團隊"]
  MODE -- "需使用者回答\n(choice, form inputs, actions)" --> PAUSE["回合結束：takeUi() 抽出 MessagePart\n標記 asked=true · 進入 RunPause"]

  PAUSE -- "使用者提交答案" --> VALIDATE["POST /api/conversations/:id/messages/:msgId/ui-answer\n伺服器依原 schema 逐欄驗證"]
  VALIDATE --> MSG["寫入使用者易讀摘要訊息\n+ 結構化 <ui_response> 區塊\n喚醒提問成員 (StartOptions.answers)"]

  T3 --> SANDBOX["注入不可放寬 CSP + 主題 Token 橋接\n內嵌卡片（可展開至右側面板）"]
  SANDBOX -- "window.relay.prefill(text)" --> COMPOSER["填入下方輸入框（不自動送出）"]
  SANDBOX -- "window.relay.proposeAnswer(summary, data)" --> CONFIRM["卡片底部顯示原生確認列\n使用者點按才送出"]
```

### 與現有呈現層的分工界線

| 使用者需求 | 對應層級 | 範例 |
| --- | --- | --- |
| 一般問答、短解釋、程式碼片段 | 原生 Markdown + Mermaid | 解釋某段函式、架構流程圖 |
| 數據比較、多面向報告、互動選擇、條件表單 | **第一層：`relay-ui` 原生元件** | 比較三家報價、選擇設計方向、篩選表格、分頁摘要 |
| 參數試算、即時圖表變化、動態過濾 | **第二層：`relay-ui` + 反應式狀態** | 複利試算器、方案費用滑桿、預算分配即時圓餅圖 |
| 客製化互動模擬、幾何圖解、互動動畫 | **第三層：`relay-html` 沙盒畫布** | 演算法視覺化、物理模擬、互動式架構探索器 |
| 多檔案網站、前後端 App、需套件建置 | 既有 **App 預覽**（獨立 origin / Docker） | React/Vite 網站、Full-stack 工具、可發布至雲端 |
| 外部步驟、密鑰、對外寄信／發文 | 既有 **交接卡與待送出匣** | `<steps>`、`<secret>`、`<command>`、`outbox` |

---

## 4. 第一層：宣告式原生 UI（`relay-ui`）

### 4.1 區塊語法與抽出時機

成員在回覆中以獨立的 fenced code block（或 `<relay-ui>…</relay-ui>` 寬容別名，優先教導 fenced block）輸出 JSON：

````markdown
```relay-ui
{
  "version": 1,
  "title": "三家報價比較與方案選擇",
  "subtitle": "依 12 個月總成本與交付風險整理",
  "intent": "decide",
  "components": [
    {
      "type": "metrics",
      "items": [
        { "label": "最低年總價", "value": "NT$ 420,000", "delta": "-18%", "tone": "ok", "note": "廠商 B" },
        { "label": "最快交付", "value": "3 週", "tone": "info", "note": "廠商 A" },
        { "label": "缺漏條款", "value": "2 項", "tone": "warn", "note": "需確認保固" }
      ]
    },
    {
      "type": "comparison",
      "id": "vendor",
      "selectable": true,
      "columns": ["年總價", "交付期", "維護 SLA"],
      "options": [
        { "value": "A", "title": "廠商 A · 快速上線", "cells": ["NT$ 510,000", "3 週", "8×5"], "pros": ["時程最短"], "cons": ["費用最高"] },
        { "value": "B", "title": "廠商 B · 性價比優先", "recommended": true, "cells": ["NT$ 420,000", "5 週", "24×7"], "pros": ["成本最低", "含全年維運"], "cons": ["需補簽資安附約"] },
        { "value": "C", "title": "廠商 C · 彈性模組", "cells": ["NT$ 465,000", "4 週", "12×5"], "pros": ["可分階段驗收"], "cons": ["加購模組另計"] }
      ]
    },
    {
      "type": "toggle",
      "id": "include_security_clause",
      "label": "草擬回覆信時一併要求補簽資安附約",
      "default": true
    }
  ],
  "submit": "採用這個方案並草擬回覆"
}
```
````

- **為什麼在回合結束時轉為 `MessagePart`（`type: 'ui'`）而不是只留在 Markdown 裡？**
  對齊 `<steps>` 與 `<schedule>` 的既有架構：抽出成獨立 `MessagePart` 後，伺服器能直接驗證使用者回答、持久化回答結果（`answer` 欄位）、在重開頁面或跨裝置（電腦與手機）同步已選狀態、在分支對話時乾淨清除答案、並讓 `forwardText()` 與搜尋索引精準處理。
- **一個回覆的區塊上限**：每則回覆最多解析 **3 個** `relay-ui` 區塊，其中最多 **1 個**可帶互動回答（`intent: "decide"` 或含輸入元件）；超過上限的區塊以程式碼原樣保留並附輕量提示。

### 4.2 完整元件目錄（v1）

元件分為三大類：**動態呈現（Display）**、**版面組織（Layout）** 與 **互動決策（Interactive）**。

#### A. 動態呈現元件（純視覺探索，不暫停團隊）

| 元件 `type` | 用途 | 核心欄位 | 動態互動能力 |
| --- | --- | --- | --- |
| `metrics` | 關鍵指標 KPI 卡片列 | `items[]`: `{ label, value, unit?, delta?, tone?('neutral'\|'ok'\|'info'\|'warn'\|'danger'), note?, sparkline?: number[] }` | 自動響應式格線、支援反應式數值綁定、inline 迷你折線圖（純 SVG） |
| `chart` | 原生互動圖表（零外部圖表庫） | `kind` (`bar`\|`line`\|`area`\|`pie`\|`donut`), `labels[]`, `series[]` (`name`, `values[]`, `color?`), `unit?`, `stacked?`, `height?` | Hover / 點按顯示精確數值浮窗、點擊圖例切換數列顯隱、一鍵切換「資料表格檢視」（無障礙） |
| `table` | 可探索資料表 | `columns[]` (`key`, `label`, `align?`, `sortable?`, `kind?('text'\|'number'\|'badge'\|'link')`), `rows[]`, `searchable?`, `pageSize?` | 即時關鍵字篩選、多欄排序、狀態膠囊、複製為 CSV、手機窄寬自動轉精簡卡片列 |
| `comparison` | 方案對照矩陣／卡片組 | `columns[]`, `options[]` (`value`, `title`, `subtitle?`, `recommended?`, `cells[]`, `pros?`, `cons?`), `id?`, `selectable?` | 並排／摺疊對照、一鍵篩選「僅看差異列」；若 `selectable: true` 則同時成為單選決策元件 |
| `timeline` | 進度／里程碑／流程視覺化 | `items[]`: `{ title, status('done'\|'doing'\|'blocked'\|'todo'), detail?, meta? }` | 視覺狀態點（沿用設計語言四色語意）、可收合細節 |
| `callout` | 重點摘要／風險提示框 | `tone` (`info`\|`ok`\|`warn`\|`danger`), `title?`, `text` (Markdown) | 克制色系左邊框提示；`warn` 僅限風險或待決提醒 |
| `markdown` | 內嵌格式化文字 | `text` | 走既有 `remarkRelay` 安全管線（外網圖片轉連結、本機檔轉下載／預覽、`@mention` 高亮） |
| `kv` | 鍵值摘要清單 | `items[]`: `{ key, value, mono?, copyable? }` | 結構化屬性呈現，支援單項一鍵複製 |

#### B. 版面組織元件（漸進揭露，消滅文字牆）

| 元件 `type` | 用途 | 核心欄位 | 行為 |
| --- | --- | --- | --- |
| `tabs` | 多面向切換分頁 | `tabs[]`: `{ id, label, badge?, components[] }`, `defaultTab?` | 分段按鈕列（遵守設計語言 §4 不斷字規則，窄螢幕橫向捲動） |
| `accordion` | 可收合區段 | `items[]`: `{ id, title, summary?, open?, components[] }` | 預設收合技術細節或佐證資料，點開才展開 |
| `grid` | 響應式多欄排布 | `columns` (`2` \| `3`), `components[]` | 桌機 2–3 欄，平板／手機（≤ 600px）自動摺疊為單欄，絕不橫向溢出 |

#### C. 互動決策與輸入元件（含此類元件且未設 `localOnly: true` 時，回合暫停等待使用者）

| 元件 `type` | 用途 | 核心欄位 | 行為與體驗 |
| --- | --- | --- | --- |
| `choice` | 單選／多選卡片 | `id`, `label`, `options[]` (`value`, `label`, `description?`, `recommended?`, `tag?`), `multiple?`, `allowOther?`, `default?`, `required?` | 選項 ≤ 4 採單選卡片（設計語言 §8.5）；若為整個區塊**唯一**單選元件且無「其他」輸入，可設 `instant: true` 點一下即確認或一鍵送出；`allowOther` 展開就地輸入框 |
| `input` | 文字／長文字／數字／日期／時間 | `id`, `label`, `kind` (`text`\|`textarea`\|`number`\|`date`\|`time`), `placeholder?`, `default?`, `required?`, `min?`, `max?` | 標籤在上、說明在下、錯誤原地顯示 danger 色與修正建議 |
| `select` | 長清單下拉選單 | `id`, `label`, `options[]`, `default?`, `required?` | 選項 > 4 時使用原生／無障礙選單（觸控高 ≥ 44px） |
| `toggle` | 是／否開關 | `id`, `label`, `description?`, `default?` | 清晰雙態開關 |
| `slider` | 範圍數值滑桿 | `id`, `label`, `min`, `max`, `step?`, `default?`, `unit?` | 旁顯示等寬字即時數值；可用於提問表單，也可用於 `localOnly: true` 的即時試算！ |
| `rank` | 優先順序排序 | `id`, `label`, `items[]` (`value`, `label`, `description?`) | 支援鍵盤與觸控友好的「上移／下移」按鈕（不強制依賴觸控難用的拖曳，對齊設計語言 §10.2） |
| `actions` | 快速後續動作按鈕列 | `buttons[]`: `{ label, value?, prompt?, style?('primary'\|'ghost'), behavior('submit'\|'prefill') }` | `submit` 直接回答當前暫停的提問；`prefill`（不暫停團隊）將建議追問填入下方輸入框供使用者微調後送出！ |

> **設計亮點：`localOnly` 與 `prefill` 的區分**
> - 當一個卡片只包含 `slider` / `toggle` / `tabs` 用來做**本地互動試算或篩選**（例如「解釋複利」），成員標記 `"intent": "explore"`（或無 `submit` 且輸入只綁定本地 `state`），則它**不會**標記 `asked = true`、**不會**暫停團隊，讓使用者自由把玩！
> - 只有 `"intent": "decide"`（或未指定 `intent` 但包含非本地輸入元件）才會暫停團隊等待回答。
> - `actions` 支援 `behavior: "prefill"`，即使在一般回答結尾也能提供 2–3 個智慧後續方向（例如「改看 5 年情境」「把這份比較存成 PDF」），點一下填進輸入框，零誤觸。

---

## 5. 第二層：安全反應式狀態（零 JS 即時互動）

為了讓回答真正「動態」，而不必每次動個滑桿就寫一整頁 HTML 或重跑一次模型，我们在 `relay-ui` 內建一個**極簡、純函式、非 `eval` 的宣告式反應引擎**（`src/shared/uiExpr.ts`）：

```json
{
  "version": 1,
  "title": "複利成長試算",
  "intent": "explore",
  "state": {
    "principal": 100000,
    "rate": 7,
    "years": 15
  },
  "computed": {
    "finalAmount": "round(principal * pow(1 + rate / 100, years))",
    "totalGain": "finalAmount - principal",
    "gainPct": "round((totalGain / principal) * 100)"
  },
  "components": [
    {
      "type": "grid",
      "columns": 3,
      "components": [
        { "type": "slider", "id": "principal", "label": "本金", "min": 10000, "max": 1000000, "step": 10000, "unit": "元" },
        { "type": "slider", "id": "rate", "label": "年化報酬率", "min": 1, "max": 15, "step": 0.5, "unit": "%" },
        { "type": "slider", "id": "years", "label": "投資年數", "min": 1, "max": 40, "step": 1, "unit": "年" }
      ]
    },
    {
      "type": "metrics",
      "items": [
        { "label": "期末總額", "value": "{{formatNumber(finalAmount)}} 元", "tone": "ok" },
        { "label": "累計複利收益", "value": "+{{formatNumber(totalGain)}} 元", "delta": "+{{gainPct}}%", "tone": "info" }
      ]
    },
    {
      "type": "chart",
      "kind": "area",
      "seriesExpr": {
        "range": { "var": "y", "from": 0, "to": "years", "maxPoints": 41 },
        "label": "第 {{y}} 年",
        "series": [
          { "name": "本利和", "expr": "round(principal * pow(1 + rate / 100, y))" },
          { "name": "單利對照", "expr": "round(principal * (1 + (rate / 100) * y))" }
        ]
      },
      "unit": "元"
    }
  ]
}
```

### 表達式引擎的安全邊界（`src/shared/uiExpr.ts`）

- **絕不使用 `eval`、`new Function` 或存取任何 JS 物件屬性／原型鏈**。
- 自寫不到 200 行的遞迴下降（recursive-descent）純 AST 解析器與求值器，僅支援：
  - 字面值：數字、布林、字串；
  - 運算子：`+` `-` `*` `/` `%`、`==` `!=` `<` `<=` `>` `>=`、`&&` `||` `!`、三元 `cond ? a : b`；
  - 白名單純函式：`round`、`floor`、`ceil`、`abs`、`min`、`max`、`pow`、`sqrt`、`clamp`、`formatNumber`、`formatPercent`、`len`；
  - 變數查詢：僅限 `state` 與拓撲排序後的 `computed` 鍵名（拒絕循環相依，檢測即退回靜態顯示）。
- **資源上限**：表達式最長 256 字元、AST 節點 ≤ 64、單次求值步數 ≤ 200、`seriesExpr` 最多 200 點、所有運算結果遇 `NaN`/`Infinity` 安全顯示 `—`。
- **條件顯示（`visibleWhen`）**：任何元件皆可附帶 `"visibleWhen": "delivery == 'custom'"`，讓表單依使用者選項即時展開或收合相關欄位。

---

## 6. 第三層：沙盒互動畫布（`relay-html`）

當視覺呈現超出宣告式元件目錄（例如互動式幾何原理、客製化 SVG 動畫、演算法步驟模擬、自訂流程圖解）時，成員可使用單檔自成一體的互動畫布：

- **觸發方式**：
  1. 回覆中內嵌 ```` ```relay-html ```` 區塊（唯讀對話即可使用，免寫磁碟，上限 **256 KB**）。
  2. 回覆中引用本機單檔小工具 `![互動模擬](out/sim.html)`（與連結語法 `[預覽網站](out/index.html)` 區隔：圖片語法內嵌小工具、連結語法開 App 預覽，上限 **512 KB**）。
- **嚴格隔離執行環境**（`src/web/widget.ts` 純函式組裝）：
  - `<iframe sandbox="allow-scripts" srcdoc="…">` — **不加 `allow-same-origin`、不加 `allow-top-navigation`、不加 `allow-popups`**。
  - 在 `<!doctype html>` 與 `<head>` 最頂端強制注入不可放寬的 CSP：
    ```html
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:">
    ```
  - 任何 `<meta http-equiv="Content-Security-Policy">` 後續宣告只能收緊不能放寬，因此畫布**永遠無法連線外部網路**、無法呼叫 Harness Relay `/api/`（`Origin: null` 且無 CORS）。
- **原生主題與尺寸橋接**（`/__relay-widget-bridge` 內聯腳本）：
  - **主題同步**：主頁透過 `postMessage` 將當前 Harness Relay 的設計語言 CSS tokens（`--bg`, `--surface`, `--border`, `--text`, `--muted`, `--primary`, `--info`, `--ok`, `--warn`, `--danger`, `--font`, `--mono`, `data-theme`）同步至 iframe 的 `:root`，切換深淺色時畫布即時跟隨，不再出現刺眼的白底方塊。
  - **自動高度調整**：透過 `ResizeObserver` 回報內容高度，內嵌上限為 `min(560px, 65vh)`，超出則於畫布內捲動。
  - **記憶體儲存墊片**：以記憶體 `Map` 取代會丟 `SecurityError` 的 `localStorage`/`sessionStorage`。
- **安全人機協作橋接（`window.relay`）**：
  - `relay.prefill(text)`：將文字（上限 4 KB）填入聊天輸入框並聚焦，**絕不自動送出**。
  - `relay.proposeAnswer(summary, payload?)`：在畫布外框底部（由主頁原生 React 渲染，畫布無法偽造）顯示一條輕量確認列：「畫布建議回覆：`<summary>`」＋「填入輸入框」／「送出回答」，只有使用者親手點按才會送出訊息。
  - **面板展開與降級**：畫布頂部工具列提供「展開至側邊面板」（沿用 `--preview-width` 與 `PanelDivider` 右側槽位，搭配統一 `DialogClose`「關閉」按鈕）、「檢視原始碼」、複製，以及檔案來源時的「以 App 預覽開啟」。

---

## 7. 智慧呈現與串流體驗（避免雜訊與破版）

Generative UI 若處理不當，容易發生「串流時看到一堆斷裂 JSON」「每個問題都彈表單很煩」「解析錯了畫面炸掉」三個反效果。本設計透過四個機制根治：

### 7.1 漸進式串流渲染（Zero Raw-JSON Flash）

- **串流遮罩**：擴充 `MessageItem.tsx` 的串流過濾鏈（與現有 `withoutStepsTail`、`withoutScheduleBlocks` 並列），新增 `withoutUiTail()` 與 `withoutHtmlWidgetTail()`。
- **增量解析與骨架呈現（`src/shared/uiStream.ts`）**：
  - 一旦偵測到回覆正在輸出 ```` ```relay-ui ````：
    1. 還沒讀到 `title` 前：顯示一張符合卡片外框的輕量骨架卡（沿用 `LogoSpinner`，不出現原始 `{ "components": [`）。
    2. 讀到 `title` 與已閉合的前幾個元件物件時：**逐元件漸進顯示**（例如先出現標題與指標卡，下方一個骨架列等待下一個圖表或選項卡），讓畫面像活的簡報般生長出來，同時不因高度劇烈跳動而破壞閱讀捲動。
    3. 偵測到 ```` ```relay-html ```` 時：串流中顯示「正在準備互動畫面…」狀態卡與進度指示，待 closing fence 完整結束後才一次掛載 `srcdoc`，避免破碎 DOM 閃爍。
- **容錯與平滑降級**：
  - 支援寬容修復常見模型小錯誤（尾端多餘逗號、被包在額外空行或大小寫變體的 fence）。
  - 無法修復的無效 JSON：退回普通程式碼區塊，下方附一行中性 muted 說明「無法以互動卡片顯示這段內容，已保留原始文字」（不呈現駭人紅字報錯）。
  - 不認識的元件或欄位：安全忽略該元件／欄位，保留其餘有效部分。

### 7.2 智慧呈現策略（Anti-Slop Briefing 護欄）

在 `src/server/prompt.ts` 的角色簡報中加入精簡且明確的決策準則（英文，約 25 行，保持 token 成本極低且不影響快取穩定性）：

1. **何時用 `relay-ui`**：
   - 有 ≥ 2 個具體方案／方向需要使用者決定（用 `choice` 或 `comparison` 取代純文字選項）；
   - 需要收集 2 個以上結構化參數（用 `input`/`select`/`toggle`/`slider`）；
   - 呈現數值趨勢、多筆結構化資料（> 3 列）、多指標 KPI 或多面向長報告（用 `metrics`/`chart`/`table`/`tabs`）。
2. **何時用 `relay-html`**：
   - 只有在需要客製視覺模擬、互動演算法圖解或宣告式元件做不到的互動體驗時才使用；必須單檔、無外連 CDN、使用注入的 `--bg`/`--text`/`--border` 變數。
3. **何時保持純 Markdown**：
   - 單純觀念問答、程式碼修改說明、簡短確認、或回覆長度少於 10 行且無決策分支時，**不要硬套 UI 卡片**。
4. **絕不重複或越權**：
   - 外部操作步驟仍用 `<steps>`、密鑰仍用 `<secret>`、自動任務仍用 `<schedule>`、對外寄送仍透過工具進待送出匣；絕不以 `relay-ui` 詢問密碼、API key 或要求權限核准。

### 7.3 使用者掌控權與「切換檢視」

- **設定與開關**：初期置於「設定 → 進階 → 實驗室」（預設關閉，符合設計語言 §9.2「實驗室只放還在試驗、預設關閉的功能」）；穩定成熟後移至「設定 → 外觀」（預設開啟，提供「智慧互動呈現」開關：開啟時成員可使用互動卡片與畫布，關閉時簡報不指示使用，既有卡片仍可切換為純文字閱讀）。
- **卡片就地切換**：每張 `relay-ui` 卡片右上角的輕量 `⋯` 選單皆提供「檢視純文字摘要」與「複製內容」，確保習慣純文字複製或使用輔助工具的使用者毫無阻礙。

---

## 8. 多成員協作、暫停、分支與分享整合

| 現有系統 | Generative UI 的整合方式 |
| --- | --- |
| **回合後處理管線**（`orchestrator.ts`） | 在 `takeHandoffs` 之後、`takeSteps` 與 `takeAsk` 同層加入 `takeUi(msg)` 與 `takeHtmlWidgets(msg)`。若 `takeUi` 抽出帶有 `asks: true`（含互動決策元件且非 `explore`）的 `ui` part，則與 `takeSteps` 一致：標記 `msg.asked = true` 並併入 `pauseFor()`（同時吸收多餘的 `[ASK_USER]` 標記）。 |
| **平行模式多成員提問** | 沿用 `askingReplies(conv.messages, conv.pause)` 與 `StartOptions.answers`。在平行模式下若 `@Claude` 與 `@Codex` 同回合都提出決策卡片，使用者點選 `@Claude` 的卡片送出時，只先喚醒 `@Claude`，`@Codex` 的卡片顯示「等這一輪結束後就能回答」（沿用 `StepsCard` 的 `later` 狀態），等 `@Claude` 回完再繼續等待 `@Codex`。 |
| **使用者回答送出與驗證** | 新增 `POST /api/conversations/:id/messages/:messageId/ui-answer`（或在 `POST /api/conversations/:id/messages` 支援 `uiAnswer`，優先獨立路由以對齊 `steps/answer`）。伺服器重新以 `parseUi()` 檢查原卡片 schema，逐一驗證每個欄位 id、型別、選項白名單、數值 min/max 與必填項；驗證通過後記錄 `answer` 於原 `ui` part，並以 `Orchestrator.send()` 發出一則一般使用者訊息：畫面顯示使用者語言的自然摘要（如「方案：廠商 B · 補簽資安附約：是」），同時附帶經 `dataBody()` 消毒的 `<ui_response>` JSON 給成員。 |
| **使用者改用打字回覆** | 若團隊正在等待一張決策卡片，使用者直接於下方輸入框打字送出，照常解除 `pause` 並讓團隊繼續，原卡片自動轉為唯讀 `closed` 狀態（顯示「已用文字回覆」），與 `StepsCard` 完全一致。 |
| **轉交給其他成員**（`forwardText()`） | 其他成員在 `<chat>` 歷史中會看到簡潔、確定性的 `<ui_block>` 結構摘要（標題、元件摘要或精簡 JSON；畫布則為 `<html_widget title="…" bytes="…"/>` 而不把 200KB HTML 塞爆其他成員的 context window！）。使用者回答則顯示自然摘要加 `<ui_response>`。 |
| **自動任務（`unattended`）** | 在無人在場的排程執行中，允許成員輸出純呈現型的 `relay-ui`（指標、圖表、表格，方便使用者回來看報表），但若提出互動決策卡則與 `[ASK_USER]` 一致只在必要時暫停；`relay-html` 不阻塞排程。 |
| **分支對話**（`branchPause()`） | 從含有互動 `ui` 卡片的回覆分支時，新分支會清除該卡片已記錄的 `answer`（保留原本的卡片結構與狀態定義），讓使用者在新分支中選擇不同方案、比較另一條路線！ |
| **對話分享**（`src/web/sharePage.tsx` / `site/share/`） | **第一／二層 `relay-ui`**：直接保留在分享頁的靜態 HTML 中！互動控制項（按鈕、核取、送出列）透過 `SHARE_DROP` 與唯讀態樣式停用，未作答的決策卡依設計語言 §10.5 改為灰色左邊框「當時等待選擇」並標註「這是分享的副本」（絕不用橘色 `warn`）。**第三層 `relay-html`**：因 `site/share/` 檢視器不允許內嵌不可控腳本，分享頁中以精簡中性卡片替代（「這裡有一份互動畫面（標題），請在 Harness Relay App 內開啟」），並附可選的純文字摘要。 |
| **搜尋與複製**（`src/shared/search.ts`、`src/web/copy.ts`） | `messageText()` 與 `message_parts.text` 會同步寫入 `ui` 卡片的可讀文字（標題、指標、表格、選項與回答摘要），所以側邊欄搜尋找得到卡片內容，複製回覆也能拿到整齊的 Markdown 摘要。 |
| **首席成員審閱**（`LeadReview`） | 審閱卡片維持獨立，`markQuotes` 僅標記文字段落不破壞互動元件 DOM；未來可在 Phase 4 讓首席成員在多位成員對照後附帶一張精簡 `comparison` 摘要卡。 |

---

## 9. UI/UX 規範（對齊設計語言 v1）

所有視覺與互動細節嚴格遵守 [`design/design-language.md`](../../design/design-language.md)：

### 9.1 用詞紀律（第 5 節）

- 畫面上**絕不出現** `Generative UI`、`JSON`、`widget`、`iframe`、`schema`、`agent`、`CLI`、`token` 等技術詞。
- 建議畫面用詞：
  - 功能名稱：**智慧互動呈現**（英文 *Interactive replies*）
  - 互動畫布標籤：**互動畫面**（英文 *Interactive view*）
  - 側邊展開按鈕：**在側邊展開**（英文 *Expand to panel*）
  - 檢視原始內容：**檢視純文字**／**檢視程式碼**（英文 *Plain text* / *View code*）
  - 決策等待提示：**等待你的選擇**（英文 *Waiting for your choice*）

### 9.2 色彩與版面紀律（第 2、3 節）

- **橘色一屏最多一處**：
  - 純呈現型卡片（`explore` / 指標／圖表／表格／分頁）：使用中性 `--surface` 底色、`1px solid var(--border)` 外框、圓角 `14px`（`--radius`）、卡片內距桌機 `20px`／手機 `16px`。
  - 等待使用者決策的 `relay-ui` 卡片：使用 `--info`（`#2563EB`）左邊框（`3px`），**刻意把 `--warn` 橘色（`#D97706`）保留給待送出匣決定卡與權限核准卡**，確保「需要你決定」的風險動作永遠是全屏唯一橘色焦點！
  - 圖表數列顏色：優先使用中性深灰、info 藍、ok 綠、violet 紫與次階灰，**不與成員專屬色混淆**（除非該圖表本身就是在比較各成員結果）。
- **垂直置中與觸控目標**：
  - 卡片內所有按鈕、分頁、單選項目、排序上下鍵、收合標題，滑鼠高 `38px`、觸控（`pointer: coarse`）至少 `44px`，同一列控制項垂直中線差 ≤ 1px。
  - 320px 窄手機到 1280px+ 桌機一律**無整個頁面橫向捲動**；寬表格與多標籤列僅在元件內橫向捲動並帶淡出邊緣提示，或於手機自動轉卡片堆疊。
- **深淺色一致**：所有元件與圖表皆透過 CSS 變數繪製，不寫死色碼，深色模式（`#212121` / `#2B2B2D`）保持 ≥ 4.5:1 對比度。

### 9.3 七種介面狀態對照（對齊 §8.8 與 §9.3）

| 狀態 | 出現情境 | 畫面呈現 | 就地動作 |
| --- | --- | --- | --- |
| **空** | 篩選表格無符合列／設定頁未開啟 | 「沒有符合的資料。」＋輕量提示 | 「清除篩選」 |
| **載入（串流中）** | 成員正在生成 `relay-ui` 或 `relay-html` | 骨架卡片＋`LogoSpinner`（已收到的標題與元件漸進顯示）；超過 10 秒加一句「還在整理畫面，你可以先看上方內容。」 | 無須操作；不阻塞捲動 |
| **部分可用** | 區塊含部分未知元件或欄位 | 正常顯示有效元件，卡片底端一行 muted 小字：「有 1 個不支援的區塊已略過。」 | 「檢視純文字」 |
| **錯誤（格式損毀）** | 無法解析的 JSON 或超過大小上限 | 退回原程式碼區塊，下方中性說明：「這段互動內容格式不完整，已改用文字顯示。」 | 「複製」 |
| **離線／重連** | 提交選擇時連不上本機伺服器 | 保留所有已勾選／輸入的草稿（`sessionStorage` 按 `messageId` 保存），顯示「連不上這台電腦上的 Harness Relay，剛選的內容都還留著。」 | 「重試送出」 |
| **成功** | 送出選擇／複製 CSV／填入輸入框 | 卡片轉為已回答狀態（顯示已選摘要與時間），或按鈕旁就地顯示「已複製」／「已填入輸入框」2 秒 | 展開檢視已選細節 |
| **無權限／非作用中** | 團隊忙碌中（平行模式另一卡待回）、或已在別處回答、或分享副本 | 停用控制項，顯示對應原因（「等這一輪結束後就能回答」／「已用文字回覆」／「這是分享的副本」） | 無破壞性動作 |

---

## 10. 安全模型與威脅對照

Harness Relay 的核心安全前提是：**成員的輸出屬於不可信內容**（可能受到網頁、郵件、檔案中的 prompt injection 影響）。本設計嚴格維持既有防線：

| 來源 | 執行位置 | 能否呼叫 `/api/` | 網路連線 | 儲存空間 | 能否自動發送訊息或觸發核准 |
| --- | --- | --- | --- | --- | --- |
| App 本體 | App origin（`:8787`） | 能 | 僅本機與受控服務 | App 自身 | 由使用者操作 |
| App 預覽（既有） | 獨立預覽 origin（`p-*.localhost`） | 不能（異源、無 CORS、middleware 擋預覽 Origin） | 預設關閉（受嚴格 CSP） | 預覽專屬 | 不能 |
| **`relay-ui`（第一／二層）** | **不執行任何 agent 程式碼**（App 原生 React 元件＋白名單純 AST 表達式） | — | **永遠不行**（外網圖片與連結走 `remarkRelay` 規則） | 僅元件本地狀態與回答持久化 | **不能**（需使用者顯式點擊送出，且伺服器驗證 schema） |
| **`relay-html`（第三層）** | **opaque origin**（`<iframe sandbox="allow-scripts" srcdoc>`，無 `allow-same-origin`） | 不能（`Origin: null` 被 middleware 拒絕、無 CORS） | **永遠不行**（不可放寬的 `<meta>` CSP `default-src 'none'`） | 僅記憶體墊片，重載即清空 | **不能**（`prefill` 只填輸入框；`proposeAnswer` 經主頁原生確認列由人點按） |

### 關鍵防護細節

1. **不可偽裝系統安全卡片**：
   - `relay-ui` 沒有也永不提供「密碼輸入框（`type="password"`）」、「權限允許」或「待送出匣確認」元件；若欄位名稱或標題疑似索取密鑰，簡報明令禁止使用 `relay-ui` 而應改用 `<secret>`。
   - **「替我核准」（Approve for me）的 provenance 邊界**：透過 `relay-ui` 送出的答案是使用者親手點擊提交的，屬於真實使用者訊息（`byUser = true`）；但**透過 `relay-html` 橋接發起的 `prefill` 不會自動送出**，仍需使用者在輸入框確認並按送出。
2. **防範 JSON / 渲染 DoS**：
   - `relay-ui` 嚴格上限：單塊 ≤ **32 KB**、巢狀深度 ≤ **4 層**、元件總數 ≤ **50**、單選／多選選項 ≤ **100**、表格 ≤ **500 列 × 20 欄**、圖表 ≤ **12 數列 × 200 點**、表達式 ≤ **256 字元** / **64 AST 節點**。
   - `relay-html` 嚴格上限：內嵌 ≤ **256 KB**、單檔 ≤ **512 KB**、單則回覆最多 **2 個**畫布（預設同時只掛載視口內或最後 3 個，其餘點按即載入，避免長對話開滿數十個 iframe 耗盡記憶體）。
3. **防範表達式注入與 ReDoS**：`src/shared/uiExpr.ts` 無正則表達式引擎、無物件屬性查找（避免 `__proto__` / `constructor` 汙染）、無迴圈語法（僅限上限 200 點的宣告式 `range`）。
4. **防範 `postMessage` 偽造與跨畫布串擾**：每個 `relay-html` iframe 掛載時由主頁產生隨機 `channelId`，橋接訊息必須同時驗證 `event.source === iframe.contentWindow` 與 `event.data.channel === channelId`，並限制 `prefill` 頻率與長度（≤ 4 KB）。

---

## 11. 形式驗證（Bend 2 不變式）

依 [`AGENTS.md`](../../AGENTS.md) 的 Formal verification 規範，Generative UI 涉及**回合暫停狀態機**、**互動回答驗證與冪等性**以及**沙盒橋接權限邊界**，因此在實作時應於 `bend/`（可擴充 `bend/orchestrator.bend` 與 `bend/security.bend` 或新增 `bend/generative_ui.bend`）、`LAWS.bend`、`PROOF.bend` 與 `test/bend-verify.test.ts` 加入以下機械可證不變式：

1. **呈現型不暫停（`explore_ui_never_pauses`）**：
   - 任何 `intent = explore` 或不含互動輸入元件的 `ui` part，必不觸發 `RunPause`（`asks == False`）。
2. **回答單次性與等待前提（`ui_answer_requires_waiting_unanswered`）**：
   - 只有在該訊息位於當前 `askingReplies(pause)`、回合閒置（非忙碌）、且該 `ui` part 尚未記錄 `answer` 時，`answerUi` 才允許成功；重複提交或團隊忙碌中必回拒絕（409）。
3. **平行模式單獨喚醒保停（`ui_answer_preserves_other_askers`）**：
   - 多位成員同時等待時，回答其中一位成員的 `ui` 卡片僅將該成員移出等待並優先執行，其餘等待者必完整保留在 `RunPause` 中。
4. **分支必清答案（`branch_clears_waiting_ui_answer`）**：
   - 從帶待回答或已回答 `ui` 卡片的回覆建立分支時，分支內的對應 `ui` 卡片 `answer` 必被重置，讓新分支可重新作答。
5. **沙盒畫布零自動送出（`widget_bridge_never_auto_sends`）**：
   - 來自 `relay-html` iframe 的任何橋接事件（`prefill` / `proposeAnswer`），在無使用者直接對主頁原生按鈕點擊的情況下，狀態轉換結果必不產生已送出訊息或啟動新回合。
6. **分享頁零危險色與零活動控制（`shared_ui_never_warns_or_submits`）**：
   - 分享模式下的 `ui` 卡片必為唯讀，且永遠不套用 `warn` 強調色。

---

## 12. 資料結構、資料庫與 HTTP API

### 12.1 共享型別（`src/shared/types.ts`）

於 `MessagePart` 聯合型別新增兩個變體：

```ts
| {
    type: 'ui';
    /** 該回覆內穩定的區塊編號（如 "ui_0"），供回答端點與草稿對應。 */
    id: string;
    /** 經 parseUi() 驗證與正規化後的規格。 */
    spec: UiSpec;
    /** 是否暫停團隊等待使用者回答。 */
    asks: boolean;
    /** 被略過的不支援項目數（用於卡片底部輕量提示）。 */
    dropped?: number;
    /** 使用者提交的回答（提交後卡片鎖定唯讀）。 */
    answer?: UiAnswer;
  }
| {
    type: 'html-widget';
    id: string;
    title?: string;
    /** 內嵌原始碼，或指向本機檔案的相對路徑（二擇一）。 */
    html?: string;
    file?: string;
    /** 可選的純文字摘要（供其他成員閱讀、搜尋與分享頁降級顯示）。 */
    summary?: string;
  }
```

以及回答結構：

```ts
export interface UiAnswer {
  at: number;
  /** 驗證過的欄位值表（key = component.id）。 */
  values: Record<string, string | number | boolean | string[]>;
  /** 以使用者語言生成的易讀摘要（與使用者訊息一致）。 */
  summary: string;
  /** 若使用者改在輸入框以純文字回答而關閉此卡。 */
  viaText?: true;
}
```

### 12.2 資料庫（`src/server/db.ts`）

Harness Relay 現行的 `message_parts` 資料表已以 `(message_id, idx, type, text, data)` 儲存各種 `MessagePart`（`steps`、`schedule`、`task`、`memory` 等皆直接存於 `message_parts.data` JSON 欄位，並將可搜尋純文字放入 `message_parts.text`）：

- **零破壞性表結構變更**：`ui` 與 `html-widget` 可直接沿用 `message_parts` 儲存（`data` 存 JSON、`text` 存可搜尋摘要），不需改動既有 `messages` 主表。
- 若需記錄使用者訊息攜帶的結構化回答對應（方便點擊使用者訊息高亮原提問卡與審計），可新增一次輕量 migration（接續目前最新 schema 編號）：
  - 在 `messages` 新增 `ui_reply TEXT`（JSON：`{ messageId, partId, values }`），供 `renderMessage()` 渲染 `<ui_response>` 與編輯／重試時連動處理。
- 設定項目（`generativeUi: { enabled: boolean }`）存於既有的 `app_settings`（key: `labs` 或後續移入 `appearance`）。

### 12.3 HTTP API 與 SSE

| 方法與路徑 | 用途 | 備註 |
| --- | --- | --- |
| `POST /api/conversations/:id/messages/:messageId/ui-answer` | 提交 `ui` 卡片回答：`{ partId, values }` | 伺服器以 `parseUi()` 驗證欄位值，原子更新 `ui` part 並發送對應使用者訊息，觸發既有 `message` 與 `conversation` SSE 事件；重複或非等待狀態回 `409` |
| `GET /api/conversations/:id/messages/:messageId/widget-file?path=…` | 讀取 `![…](x.html)` 檔案小工具內容 | 複用 `media.ts` 路徑 containment 檢查（防 `.git`、symlink 越界、檔案大小上限 512 KB），回傳 JSON `{ html }`（不直接當網頁直開，永遠經前端注入 CSP 後放入 `srcdoc`） |

---

## 13. 分階段實作路線圖

每個階段皆可獨立交付、完整測試並單獨開 PR，風險由低到高漸進擴張：

### Phase 1：宣告式原生核心（呈現 + 決策閉環）
- `src/shared/ui.ts`：`parseUi()` 寬容解析器、schema 驗證、上限截斷、回答驗證（`validateUiAnswer()`）與雙語摘要產生（`uiAnswerSummary()`）、`withoutUiTail()`。
- `src/server/orchestrator.ts`、`src/server/prompt.ts`、`src/server/app.ts`：`takeUi()`、暫停與平行模式單獨喚醒、`/ui-answer` 路由、`forwardText()`、分支清答案、精簡 briefing 規則（先掛於 Labs 開關下）。
- `src/web/components/RelayUi.tsx`：首批 8 個高頻元件（`metrics`、`comparison`、`table`、`tabs`、`callout`、`choice`、`input`/`select`/`toggle`、`actions`）＋雙語文案（`zh-TW.ts`、`en.ts`）＋分享頁靜態輸出。
- Bend 2 狀態機不變式（`explore_ui_never_pauses`、`ui_answer_requires_waiting_unanswered`、`branch_clears_waiting_ui_answer`）與離線測試。

### Phase 2：動態視覺與零 JS 反應引擎
- `src/shared/uiExpr.ts`：純 AST 反應式表達式引擎（`state`、`computed`、`visibleWhen`、`seriesExpr`）。
- `src/web/components/RelayUiChart.tsx`：零依賴原生 SVG 圖表元件（`bar`、`line`、`area`、`pie`/`donut`，含 hover/點按浮窗、圖例切換與無障礙資料表切換）。
- 新增元件：`slider`、`rank`、`timeline`、`accordion`、`grid`、`kv`。
- `src/shared/uiStream.ts`：串流增量解析與骨架漸進顯示，消除長 JSON 串流等待感。

### Phase 3：沙盒互動畫布（`relay-html`）
- `src/web/widget.ts`：純函式組裝 CSP + 主題同步橋接 + 記憶體儲存墊片 + 自動高度腳本。
- `src/web/components/HtmlWidget.tsx`：內嵌沙盒 iframe、頂部工具列（展開至右側側邊面板 `--preview-width`、檢視原始碼、複製、檔案版「以 App 預覽開啟」）、底部原生確認列（承接 `relay.proposeAnswer`）與 `relay.prefill`。
- `src/server/orchestrator.ts` 與 `app.ts`：`takeHtmlWidgets()`、檔案小工具端點、分享頁安全降級。
- Bend 2 橋接安全不變式（`widget_bridge_never_auto_sends`）與跨瀏覽器（Chromium / WebKit）響應式 E2E 測試。

### Phase 4：從實驗室畢業與多成員智慧增強
- 依實際多 CLI 表現微調 briefing 與容錯解析，通過後從 Labs 移至「設定 → 外觀」預設開啟。
- 強化多成員協作體驗：支援 `LeadReview` 針對多成員分歧產出精簡 `comparison` 決策卡、優化新對話範例膠囊（「解釋複利」「比較三家報價」「規劃東京行程」）的自然動態呈現。

---

## 14. 考慮過的其他做法與待決問題

### 考慮過但不採用的做法

- **直接採用 MCP Apps / AG-UI 作為主協定**：Harness Relay 的 12 個真實 CLI 各自負責推論與 MCP host，不會將 MCP `ui://` 資源吐給上層；AG-UI 則假設後端自握模型串流。純文字結構區塊讓所有 CLI（含開源與閉源）零改動轉接器即可通用，且 `relay-ui` 的宣告式元件目錄與 A2UI 精神一致，未來若 CLI 原生吐出結構化 UI 事件，可直接轉譯進同一個 `UiSpec`。
- **讓每個 ```` ```html ```` 區塊自動執行**：成員經常輸出 HTML 範例教學，直接執行會破壞程式碼閱讀並造成誤觸。專屬 `relay-html` fence 明確表達「這是一張互動畫面」。
- **在宣告式表達式中使用 `new Function` 或輕量 JS 沙盒**：即便包在 `with` 或 Proxy 中，在主頁 origin 執行任何 JS 運算子都存在原型鏈逃逸風險。200 行的純 AST 計算器完全杜絕此風險，且足以覆蓋 95% 的試算與條件表單需求。
- **允許 `relay-html` 直接呼叫 `relay.send()` 自動送出訊息**：惡意或寫錯的畫布腳本可能不經使用者確認就啟動無限回合或消耗額度；改採 `prefill`（填入輸入框）＋原生 `proposeAnswer` 確認列，既方便又不失守人機邊界。
- **把 `relay-ui` 改用 YAML**：YAML 需額外解析相依且縮排容錯差；JSON 零依賴、結構明確，且串流增量解析更容易做到精準切分。

### 待決問題

1. **回答後是否允許「重新選擇」？** 目前傾向與 `StepsCard` 一致：送出後鎖定該卡，若想換答案可直接在聊天補充、點「編輯」重送該則回答訊息，或從該則提問回覆「另開分支」重選，維持歷史不可變性與對話一致。
2. **一則回覆同時出現 `relay-ui` 決策卡與 `<steps>` 卡片的處理**：建議簡報明示二擇一；若成員同時輸出，伺服器以兩者都呈現但共用同一個 `RunPause`，避免狀態錯亂，或規定 `steps` 與決策型 `ui` 並存時由使用者擇一作答即解鎖。
3. **右側面板同時開啟「檔案／App 預覽」與展開 `relay-html` 畫布的互斥行為**：建議共用同一個右側面板槽位，展開畫布時切換過去、關閉後不銷毀原 App 預覽的容器服務，頂列仍可切回預覽。
4. **圖表匯出**：是否需要在原生 `chart` 卡片工具列加上「下載 PNG／SVG」按鈕，方便使用者直接貼進簡報？成本極低（SVG 已有），可在 Phase 2 評估納入。

---

## 15. 測試策略

全部離線執行，不呼叫真實 CLI 或網路：

- `test/ui.test.ts`（新）：
  - 每種元件的 `parseUi()` 解析、寬容修復（尾逗號、大小寫 fence）、上限截斷（32 KB / 50 元件 / 500 列 / 200 點）、未知元件略過與計數、損毀 JSON 降級；
  - `validateUiAnswer()`（合法值、缺漏必填、越界數值、偽造選項值、未定義欄位拒絕）與中英雙語 `uiAnswerSummary()`；
  - `withoutUiTail()` 與 `parseUiIncremental()` 串流中逐步到達字元的各種切點。
- `test/ui-expr.test.ts`（新）：
  - `uiExpr.ts` 運算子優先權、白名單函式、循環相依偵測、超長與超節點拒絕、原型屬性存取拒絕（`__proto__`、`constructor`）、`NaN`/`Infinity` 安全處理、`seriesExpr` 點數上限。
- `test/widget.test.ts`（新）：
  - `prepareWidgetHtml()` 的 CSP 注入位置（有／無 `<!doctype>`、有／無 `<head>`）、不可放寬驗證、主題橋接腳本注入、大小上限與 `channelId` 檢核。
- `test/orchestrator-ui.test.ts`（新）：
  - `takeUi()` 區分 `explore`（不暫停）與 `decide`（暫停並標記 `asked`）；
  - 平行模式雙成員提問單獨喚醒；
  - 使用者打字回覆自動關閉等待卡片；
  - 分支對話清除 `answer`；
  - `forwardText()` 不將大段 `relay-html` 塞進隊友 context；
  - 自動任務（`unattended`）行為。
- `test/app.test.ts` & `test/store.test.ts`：
  - `/ui-answer` 路由的權限、409 狀態與持久化；`/widget-file` 路徑防越界（`.git`、symlink、超限）；migration 升級相容性。
- `test/share.test.ts`：
  - 分享頁中 `relay-ui` 靜態化、無 `warn` 橘色、按鈕停用；`relay-html` 安全降級為靜態說明卡。
- `test/bend-verify.test.ts`：
  - 對應第 11 節所有 Bend 2 不變式的 TypeScript 交叉比對。
- `e2e/specs/generative-ui.spec.ts`（新，使用 fake CLI `e2e:` 指令）：
  - 涵蓋串流漸進呈現、指標／表格排序與搜尋、反應式滑桿即時更新圖表、決策卡點擊送出並喚醒假 CLI、展開畫布至右側面板、`relay.prefill` 不自動送出，以及 **320px / 390px / 768px / 1280px** 響應式、觸控目標 ≥ 44px、深淺色與雙語（Chromium + WebKit）驗收；同步更新 `e2e/README.md` 與 `e2e/README.zh-TW.md`。
