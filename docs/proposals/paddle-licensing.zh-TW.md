[English](paddle-licensing.md) | **繁體中文**

# Paddle 金流與商業授權（Free / Pro 月繳 / Pro 買斷）

## 總覽

Harness Relay 透過 **Paddle Billing**（Merchant of Record）與輕量 **Cloudflare Worker + D1** 授權服務（`licensing/`）提供三種方案：

| 方案 | 價格 | 權益說明 |
| --- | --- | --- |
| **Free** | 免費 | 完整體驗多 AI 協作，上限 **1 個專案（Project）**、每對話 **3 位成員**、**3 個自動化排程（Automation）**、**3 份會議筆記（Meeting Notes）**。 |
| **Pro Monthly** | US$9.99／月 | 專案、團隊成員（依伺服器技術上限）、自動化與會議筆記皆無上限，透過 Paddle 客戶入口隨時取消；含 **14 天離線寬限期**，最多啟用 **3 台裝置**。 |
| **Pro Perpetual** | US$79.99 買斷 | 永久使用更新期限（`updatesUntil`＝購買日＋1 年）內發布的既有版本，透過 Ed25519 簽章**純離線永久有效**，最多啟用 **3 台裝置**；一年後可選擇續購一年更新。 |

## Ed25519 離線授權憑證（`hr1`）

授權 Worker 簽發精簡的 Ed25519 憑證：

```text
hr1.<base64url(payloadJson)>.<base64url(ed25519Signature)>
```

- **密鑰保存**：原始授權碼與簽章憑證僅存於 `SecretStore`（系統鑰匙圈或 AES-256-GCM 加密的 `secrets` 資料表），絕不回傳明文給前端（`GET /api/license` 僅回傳遮罩提示 `keyHint`、方案、狀態、到期日、裝置清單與目前用量）。
- **買斷永久可用機制**：Harness Relay 的發行版號採用日期制（`YYYY-MM-DD`，見 `scripts/release.ts` 與 `__RELAY_VERSION__`）。`pro_perpetual` 憑證內嵌 `updatesUntil`（`YYYY-MM-DD`），只要 `buildDate <= updatesUntil`，即使完全離線仍永久解鎖 Pro；若升級到超過 `updatesUntil` 的新版，系統會優雅降級為 Free（所有既有資料仍可完整閱讀與刪除），並提示回退至期限內版本或續購一年更新。
- **桌面更新器保護（`desktop/src/update.ts`）**：伺服器啟動或授權異動時透過 `ServerToDesktop`（`license-updates-until`）通知 Electron 主程序。當 GitHub 新版本超過買斷版的 `updatesUntil` 時，更新器不提供一鍵自動升級，改回報 `updateBlockedByLicense`，避免用戶誤升而降級。

## 單一裁決規則與全入口矩陣

所有額度檢查統一經過 `src/shared/licensing.ts` 的純函式 `checkQuota()`，由 `src/server/licensing.ts` 的 `LicenseService.assertQuota()` 與 `effectiveMaxTeamAgents()` 執行；超額一律回傳 HTTP `402` 與 `code: 'LICENSE_QUOTA_EXCEEDED'`。

**優雅降級原則**：從 Pro 退回 Free 時，既有資料絕不鎖死、不隱藏、不刪除；用戶可隨時檢視、刪除、編輯既有項目（不新增超額項目）或縮減既有團隊人數。

| 資源 | Free 上限 | 入口點 | Free 行為 | Pro 行為 |
| --- | --- | --- | --- | --- |
| **專案** | 1 | `PUT /api/groups/:id/task`（將一般群組轉為專案） | 現有專案 `< 1` 放行；否則 `402 LICENSE_QUOTA_EXCEEDED`（不寫入） | 放行 |
| **專案** | 1 | `PUT /api/groups/:id/task`（編輯既有專案或轉回一般群組） | 一律放行 | 放行 |
| **專案** | 1 | `DELETE /api/groups/:id` | 一律放行（釋放名額） | 放行 |
| **團隊成員** | 3 | `POST /api/conversations`（`agents`） | `agents.length <= 3` 放行；否則 `402`（不建對話與目錄） | 依 `maxTeamAgents` |
| **團隊成員** | 3 | `PATCH /api/conversations/:id`（`agents`） | `agents.length <= 3` 或 `<= 原有人數`（允許編輯／縮減既有超額團隊）放行；否則 `402` | 依 `maxTeamAgents` |
| **團隊成員** | 3 | `POST /api/presets`（`agents`） | `agents.length <= 3` 或 `<= 原範本人數` 放行；否則 `402` | 依 `maxTeamAgents` |
| **團隊成員** | 3 | `Orchestrator` 自動組隊（`planner.ts`、團隊調整） | 自動將 `maxTeamAgents` 與 `maxAutoTeamAgents` 限制在 `<= 3` | 依伺服器設定 |
| **自動化** | 3 | `POST /api/schedules` | 現有自動化 `< 3` 放行；否則 `402`（不建對話與排程） | 放行 |
| **自動化** | 3 | `PUT /api/conversations/:id/schedule` | 若對話尚無排程且現有 `< 3` 放行，否則 `402`；編輯既有排程一律放行 | 放行 |
| **自動化** | 3 | `POST /api/conversations/:id/messages/:messageId/schedule`（`create`） | 共用 `saveSchedule()` 閘門（新建且 `>= 3` 回傳 `402`） | 放行 |
| **自動化** | 3 | `DELETE /api/conversations/:id/schedule` | 一律放行（釋放名額） | 放行 |
| **會議筆記** | 3 | `POST /api/conversations/:id/meeting` | 若該對話尚無會議且總數 `< 3` 放行；否則 `402` | 放行 |
| **會議筆記** | 3 | `POST /api/conversations/:id/meeting/start` | 若該對話尚無會議且總數 `< 3` 放行；否則 `402` | 放行 |
| **會議筆記** | 3 | 既有會議之 `PATCH` / `pause` / `stop` / `summarize` / `DELETE` | 一律放行（刪除即釋放名額） | 放行 |

## Cloudflare 授權 Worker（`licensing/`）

部署於 `https://license.harnessrelay.app` 搭配 D1 資料庫（`DB`）：

- `POST /webhooks/paddle`：以常數時間驗證 `Paddle-Signature`（含時間戳防重放），於 `paddle_events` 做冪等去重，自動建立／更新 `pro_monthly`、`pro_perpetual`、一年更新續約，並於退款核准時撤銷授權。
- `POST /v1/checkout/claim`：結帳完成頁（`site/pricing/`）於驗證交易與 Email 相符後即時顯示新簽發的授權碼。
- `POST /v1/licenses/activate`：以 SHA-256 比對授權碼、檢查 3 台裝置上限、寫入啟用紀錄並簽發 `hr1` Ed25519 憑證。
- `POST /v1/licenses/refresh`：續簽最新 `hr1` 憑證（月繳 14 天效期；買斷同步最新 `updatesUntil`）。
- `POST /v1/licenses/deactivate`：反啟用裝置以釋放裝置名額。
- `POST /v1/billing/portal`：透過 Paddle API 建立 Customer Portal 連結供月繳用戶隨時取消或下載發票。
