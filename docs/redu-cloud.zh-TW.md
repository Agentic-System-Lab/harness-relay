[English](redu-cloud.md) | **繁體中文**

# 在 redu.cloud 上執行

[redu.cloud](https://redu.cloud) 是一個位在歐盟的雲端，由 coding agent 透過它的 MCP 伺服器操作：你叫 Claude Code 或 Codex 部署一個專案，它會先給你看附上費用的計畫，你同意後，它就把專案部署到一台屬於你的 VM，並給你一個 `https://<名稱>.redu.cloud` 網址。它的部署是一份份配方：一個讓 agent 讀的 `redu.md` 檔，放在要部署的檔案旁邊。

`deploy/redu/` 放的就是 Harness Relay 的這份配方，加上一個 `Dockerfile` 和一個 `compose.yaml`：把最新的正式版（`latest-release` 分支）放進一台 VM 上的一個容器，裝好 Claude Code 和 Codex，資料存在那台 VM 的 volume 裡，前面是 redu 的 HTTPS。你可以在任何裝置的瀏覽器上使用它，就像在自己的電腦上一樣。

> **狀態：** 已用 Docker 和一個代替 redu 邊緣節點的代理試過（見[試過什麼](#試過什麼)），還沒有真正部署到 redu.cloud 上。

## 費用

redu 按小時計算 VM 的費用：配方用的 m1.medium（2 vCPU、4 GB 記憶體、40 GB 硬碟）每小時約 £0.028，一個月約 £20；要讓好幾個 agent 同時工作，可以用 m1.large（4 vCPU、8 GB），每小時約 £0.049。見 [redu 的價格](https://redu.cloud/pricing)。你的 redu 帳號需要綁信用卡。redu 的免費方案是另一種 VM，這份配方沒有用到。agent 一樣用你自己的方案和 key 執行。

## 步驟

1. **取得配方**，放在一個空資料夾裡：

   ```bash
   mkdir harness-relay-redu && cd harness-relay-redu
   for f in redu.md Dockerfile compose.yaml; do
     curl -fsSLO "https://raw.githubusercontent.com/Agentic-System-Lab/harness-relay/latest-release/deploy/redu/$f"
   done
   ```

2. **把 redu 的 MCP 伺服器加到你的 agent**，並在它打開的瀏覽器裡登入 redu（Claude Code 沒有打開瀏覽器時，用 `/mcp` 開始登入）：

   ```bash
   claude mcp add --transport http --scope user redu https://mcp.redu.cloud/mcp --client-id redu-mcp
   # 或者用 Codex：
   codex mcp add redu --url https://mcp.redu.cloud/mcp --oauth-client-id redu-mcp
   ```

3. **請它部署**，在那個資料夾裡執行：`claude "Read redu.md and deploy Harness Relay on redu."`（或改用 `codex`）。它會給你看計畫和費用，等你同意；之後建置大約要幾分鐘。
4. **登入。** agent 會從容器的 log 裡拿到登入連結，換成新網址給你：`https://relay-xxxxxxxx.redu.cloud/#code=…`（log 裡的網址是容器自己的 `127.0.0.1`）。打開它：只能用一次，一小時內有效。要讓另一個瀏覽器登入，從已登入的瀏覽器用「**設定 → 通知 → 在其他裝置打開 → 讓另一個裝置登入**」，或請 agent 在容器裡執行 `npm run --silent login`（`sudo docker exec … npm run --silent login`）。
5. **登入 agent。** 在「**設定**」裡：Claude Code 用它的連結，Codex 用它的裝置代碼（它用瀏覽器登入時，會把瀏覽器導回 `localhost`，那是你的裝置，不是那台 VM）。其他 CLI 在它們的卡片上按「**安裝**」（[從設定頁安裝 CLI](user-guide.zh-TW.md#從設定頁安裝-cli)）。
6. **提問。** 點「**新對話**」，工作目錄用 `/work`。

**要更新**到較新的版本，請 agent 用同一個名稱再部署一次：映像會從 `latest-release` 重新建置，volume 會留著。**要移除**，請 agent 刪除這個部署：VM 和它的 volume 都會刪掉，你的對話、key 和登入也跟著刪除。如果也想結束各 CLI 的登入，先登出它們。

## 在那裡有什麼不同

- **沒有選資料夾的對話框。** 它只會為伺服器那台電腦上的瀏覽器打開，所以請直接輸入工作目錄的路徑。
- **沒有應用程式預覽。** 預覽需要一個有萬用字元名稱的專用網域（[應用程式預覽](remote-access.zh-TW.md#應用程式預覽)），`*.redu.cloud` 的部署沒有；容器裡也沒有 Docker 引擎，可以跑那些在容器中執行的預覽。
- **沒有桌面 app，也沒有 Tailscale。** 只有伺服器本身（`npm start`）。
- **沒有 keyring。** 你在「**設定**」輸入的 API key 會存在資料庫裡，用 `data/secrets.key` 加密，兩者都在 `relay-data` volume 裡。

## 安全

- **網址是公開的。** codespace 的網址只有你的 GitHub 帳號打得開；redu 的網址誰都打得開。擋住別人的是 Harness Relay 自己的登入：從它的 log 拿到的一次性代碼，之後每個瀏覽器各有一個 cookie 和一把金鑰（[架構 → 登入](architecture.zh-TW.md#登入)）。代碼很短（40 位元），而且一分鐘只會試十個錯的代碼，所以猜中不可能；但任何找到這個網址的人，都能一直送錯的代碼，讓新的瀏覽器在那段時間登入不了（已登入的瀏覽器照常可用）。上線後就先讓你需要的瀏覽器登入。
- **redu 的邊緣節點看得到經過它的東西。** 它在 VM 之前就結束 HTTPS，`tailscale serve` 和 Codespaces 也是這樣，所以它看得到頁面和請求，包括即時更新的網址，那裡面帶著瀏覽器的金鑰（沒有那個瀏覽器的 cookie，這把金鑰什麼都做不了）。這部分適用 [redu 的條款與資料處理協議](https://redu.cloud/dpa)。
- **8787 port 應該只有 redu 的邊緣節點連得到。** 配方會請 agent 檢查 VM 的 security group，並主動提議對網際網路關掉這個 port：從 VM 自己的位址連進來時，登入代碼和金鑰會用未加密的 HTTP 傳送。
- **完全存取以下沙箱可以運作。** 跟 codespace 一樣，容器以 `seccomp`、`apparmor` 和 `systempaths` 不受限制的方式執行，並有一個 TUN 裝置，給 bubblewrap 和 Copilot 的沙箱用（[各平台的作業系統沙箱](sandboxing.zh-TW.md#docker-與-dev-container)）。少了它們，完全存取以下的每個 agent 都會被拒絕。這讓容器和 VM 之間的隔離少了一些，而那台 VM 只屬於你。有完全存取的 agent 讀得到容器裡的一切：資料庫、`secrets.key`、各 CLI 的登入。
- **你的 redu agent 也連得到它。** 部署它的 agent 能透過 redu 的 MCP 伺服器 SSH 進那台 VM，因此也讀得到它 volume 裡的資料。請記住這點再拿它來用 Harness Relay。

## 試過什麼

在 Ubuntu 24.04 上用 Docker 29、配方的 `Dockerfile` 和 `compose.yaml`（用這份 checkout），前面放 nginx 1.27，用它的預設設定，並為一個 `*.redu.cloud` 名稱提供 TLS（redu 的伺服器回應自己是 openresty，也就是 nginx）：

- 經過邊緣節點打開聊天頁面（200）；不論 `Host` 是什麼，容器自己位址上的 `GET /` 都是 200（redu 的健康檢查），而那裡的 `/api` 會被拒絕（403，`Host` 檢查），別的網站的 `Origin` 也一樣；
- 用 log 裡的代碼經過邊緣節點登入，那裡的 cookie 是 `Secure`；
- 即時更新：伺服器送出 `X-Accel-Buffering: no` 之前，會被 nginx 留在緩衝區裡（14 秒內什麼都沒收到）；送出之後，每個事件都立即送到；
- 在容器裡執行 `npx tsx scripts/sandbox-check.ts`：除了要連到真實主機的六項，其他全部通過（那六項在試的那台機器上會失敗，因為那台機器只能透過它自己的代理連上網際網路）；少了容器的那些選項，bubblewrap 無法啟動，完全存取以下的每次執行都會被拒絕，這是預期的。

沒有試過：真正部署到 redu.cloud（`deploy_compose` 會不會保留容器的選項、它的邊緣節點會不會緩衝即時更新、它的 security group 開了哪些 port），以及在那裡登入各 CLI。

## 疑難排解

| 你看到的 | 怎麼做 |
| --- | --- |
| 頁面打得開但什麼都載不出來，錯誤顯示 *Forbidden host* 或 *Forbidden origin* | 部署時的 `RELAY_PUBLIC_HOST` 不是你打開的網址：用它實際拿到的名稱再部署一次。 |
| 聊天內容要重新整理頁面才會更新 | 你的瀏覽器和伺服器之間有東西把即時更新留在緩衝區裡：告訴 redu。 |
| 完全存取以下的每次執行都失敗：*No permissions to create new namespace* | 容器執行時少了 `compose.yaml` 裡的 `security_opt` 和 `devices`：帶著它們再部署一次。 |
| 登入時出現「錯誤的代碼太多次了」 | 過去一分鐘內有人或程式送了錯的代碼：等一分鐘再試。 |
