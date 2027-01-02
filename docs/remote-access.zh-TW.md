[English](remote-access.md) | **繁體中文**

# 用手機連線（Tailscale）

Harness Relay 在一台電腦上執行：agent、你的專案和各 CLI 的登入都留在那台電腦。透過 [Tailscale](https://tailscale.com)，你可以在任何地方用手機、平板或另一台電腦打開同一個聊天室，不必把它開放到區域網路或網際網路。

```mermaid
flowchart LR
  P["手機或平板<br/>（Tailscale App）"] -- "HTTPS，只在你的 tailnet 內" --> S["tailscale serve<br/>（在那台電腦上）"]
  S -- "http://127.0.0.1:8787" --> R["Harness Relay"]
  R --> A["claude · codex · grok · agy · copilot · muse<br/>opencode · goose · cline · openhands · pi"]
```

伺服器仍然只綁定 `127.0.0.1`。同一台電腦上的 `tailscale serve` 會接收從 tailnet 進來的請求，再轉給它。因此：

- 只有你 tailnet 裡的裝置連得到；
- 連線是有正式憑證的 HTTPS。手機瀏覽器要在 HTTPS 下才允許網頁使用麥克風（[語音輸入](user-guide.zh-TW.md#語音輸入)需要）。

## 需要準備

- **執行 Harness Relay 的電腦**：照[使用者說明](user-guide.zh-TW.md#1-安裝與啟動)設定好，agent CLI 也安裝在這台電腦上（之後可以用手機登入）。任何一直開著的電腦都可以：你的 Mac，或家用伺服器、NVIDIA DGX Spark 這類 Linux 機器。
- **那台電腦和手機都裝好 Tailscale**，並登入同一個 tailnet（iOS 與 Android 用 Tailscale App）。Mac 上如果沒有 `tailscale` 指令，到 Tailscale App 的設定裡安裝（CLI integration）。
- **MagicDNS 與 HTTPS 憑證**：在 Tailscale 管理後台的 **DNS** 頁開啟。HTTPS 還沒開的話，第一次執行 `tailscale serve` 時會印出開啟用的連結。

在電腦的側欄底部點 **在其他裝置打開**（收合側欄時，入口在首頁右上角），會直接捲到 **設定 → 通知** 裡 **在其他裝置打開** 卡片最上方的配對操作。**手機已連線** 代表已有登入的手機正在前景開啟 Harness Relay；鎖屏或斷線後會顯示 **手機已配對**，下次開啟即可繼續使用。

<img src="media/mobile-sidebar-zh-TW.png" alt="電腦側欄的「連接手機」與「設定」入口" width="267">

## 用桌面 app 或電腦上的設定頁

在電腦上開啟 **設定 → 通知 → 在其他裝置打開**（或在桌面 App 選單選 **分享到手機（Tailscale）…**）。卡片上方會先列出電腦端必須完成的兩步 Tailscale 設定與即時狀態標章，確保重新啟動電腦後仍會自動生效，再讓你產生手機登入碼：

1. **第 1 步 — 安裝並登入 Tailscale**：在這台電腦安裝 Tailscale（Mac 裝好 Tailscale App 即可）並登入帳號，連上後按 **重新檢查**。
2. **第 2 步 — 點擊「設定這台電腦的 Tailscale」**：Harness Relay 會設定持久的背景分享（`tailscale serve --bg`）、事後驗證 `tailscale serve status --json` 確有頂層背景規則（若原本只是前景暫時分享會自動升級，確保重開機後不會中斷）、自動保存這台電腦的 `.ts.net` 主機名稱（桌面 App 存進 `desktop.json`，獨立 `npm start` 存進 `app_settings`），並在桌面 App 開啟 **登入時自動啟動**。
3. 電腦端兩步都就緒後，如果手機還沒安裝 Tailscale，展開 **其他裝置還沒安裝 Tailscale？** 用手機相機掃描下載碼，並以相同帳號登入。
4. 在電腦按 **讓另一個裝置登入**，再用手機相機掃描新的登入 QR code。它包含這台電腦的實際 HTTPS 分享網址與一次性代碼，十分鐘內有效。
5. 想收到鎖屏通知，請依[加入主畫面](#4-加到主畫面)的步驟開啟通知並傳送測試。

<img src="media/mobile-pairing-guide-zh-TW.png" alt="電腦上的主畫面圖解，從連接手機到安裝圖示和設定鎖屏通知" width="640">

- **第一次**設定時，如果你的 tailnet 還沒開啟 Serve 或 HTTPS，卡片上會顯示 Tailscale 的核准連結（桌面 App 也會直接在瀏覽器開啟）。在那裡允許之後，再按一次 **設定這台電腦的 Tailscale**（或選 **分享到手機**）。
- **在 Linux 上**，如果 Tailscale 不允許你的帳號修改設定，卡片會顯示可一鍵複製的指令：`sudo tailscale set --operator=$USER`。
- **Tailnet 名稱**會在設定成功時自動保存，所以你不用自己設定 `RELAY_ALLOWED_HOSTS`（桌面 App 與獨立 `npm start` 在電腦重開機後都會繼續允許這個 `.ts.net` 主機名稱）。產生登入 QR code 時，伺服器會向桌面 app 查詢即時的 Tailscale Serve 網址，因此在 Windows 搭配 WSL2 時，會直接從 Windows 端的 Tailscale 取得網址。
- **電腦原本分享的服務不受影響。** App 用 HTTPS 的 443 port 分享，除非那裡已經分享了其他服務：那就改用 8443 或 10000，顯示的網址也會帶上那個 port（`https://my-computer.tail1234.ts.net:8443`）。如果三個都被佔用，請照第 1 步手動分享，並用其他 `--https` port。如果 app 讀不到電腦目前分享了什麼（`tailscale serve status` 失敗或沒有回應），它就不會分享任何東西，並告訴你，以免蓋掉某個 port 或 Funnel。
- **手機登入**跟用 `npm start` 時一樣：見[第 3 步](#3-用手機打開)。
- **在 Mac 上**，裝好 Tailscale App 就夠了：沒有 `tailscale` 指令時，桌面 app 會直接使用 Tailscale App。
- 要讓手機一直連得到，見[讓它一直執行](#讓它一直執行)。

## 1. 把伺服器分享到 tailnet

在執行 Harness Relay 的電腦上：

```bash
tailscale serve --bg 8787
```

它會印出其他裝置要用的網址，例如：

```
Available within your tailnet:

https://my-computer.tail1234.ts.net/
|-- / proxy http://127.0.0.1:8787
```

- **只要做一次。** 加上 `--bg`，指令結束後仍會繼續分享；電腦或 Tailscale 重新啟動後也會自動恢復。
- **第一次執行**時，如果你的 tailnet 還沒啟用 Serve 或 HTTPS，指令會印出一個連結。打開並允許後，若指令已經結束，再執行一次。
- **在 Linux 上**，如果出現 *Access denied*，請加上 `sudo` 執行。也可以先執行一次 `sudo tailscale set --operator=$USER`，之後你的帳號不用 `sudo` 就能修改 Tailscale 的設定。
- **用了別的 port：** 如果你用其他 `PORT` 啟動 Harness Relay，這裡也要換成那個 port。

`tailscale serve status` 會顯示目前分享了什麼。

## 2. 用這個名稱啟動 Harness Relay

為了防範 DNS rebinding，伺服器只回應發給 `localhost` 或 `127.0.0.1` 的請求。把第 1 步的名稱加進去，不含 `https://` 和結尾的 `/`（或在 **設定 → 通知 → 在其他裝置打開** 直接點擊 **設定這台電腦的 Tailscale**，伺服器就會自動把它保存進設定）：

```bash
RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net npm start
```

Windows PowerShell：

```powershell
$env:RELAY_ALLOWED_HOSTS="my-computer.tail1234.ts.net"
npm start
```

有多個名稱時，用逗號隔開放在同一個值裡。在電腦本機上，http://127.0.0.1:8787 照樣可以用。請用 `npm start`（建置好的介面和 API 在同一個 port），不要用 `npm run dev`。

用 [Docker](docker.zh-TW.md) 的話，改把名稱寫進 `compose.yaml` 旁邊的 `.env` 檔（`RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net`），再執行 `docker compose up -d`；`tailscale serve` 在機器上執行，不是在容器裡（[用 Docker 執行 → 從另一台電腦連線](docker.zh-TW.md#從另一台電腦連線)）。

## 3. 用手機打開

在手機上開啟 Tailscale，打開第 1 步的網址，例如 `https://my-computer.tail1234.ts.net`。第一次會顯示登入頁：在電腦上打開「**設定 → 通知 → 在其他裝置打開 → 讓另一個裝置登入**」，在手機上把它的連結貼進或把代碼打進「**貼上連結或代碼**」，按「**繼續**」（或在手機上打開它的連結）。之後聊天、**設定**和語音輸入都跟在電腦上一樣，版面會配合小螢幕調整。

- **工作目錄**是那台電腦上的資料夾，不是手機上的。
- **agent 做的檔案**（PDF、簡報、試算表…）：點回覆裡的連結，或在 **檔案** 裡按 **下載**，檔案就會存到手機上：iPhone 與 iPad 存在「檔案」App 的 **下載項目**（Safari 可能會先詢問），Android 則在 **下載**。
- **用手機登入 agent**：選會顯示連結或代碼的方式。Codex 的「ChatGPT 瀏覽器登入」與 Grok 的「xAI 瀏覽器登入」會在那台電腦上開瀏覽器，不是在手機上，請改選「ChatGPT 裝置碼」或「xAI 裝置碼」。Antigravity 的「Google 帳號」會顯示連結，不會開瀏覽器，所以在手機上也能登入：在手機上開啟它的連結、登入 Google，再把頁面顯示的授權碼（或整個網址）貼回框中。Copilot 的「GitHub 帳號（裝置代碼）」會顯示 GitHub 的連結與一組代碼：在手機上開啟連結，輸入代碼即可。Muse Code 的「Meta 帳號」也是：在手機上開啟它的連結、登入你的 Meta 帳號，確認頁面上的代碼和連結下方的一樣（沒有用真正的 Meta 帳號試過）。
- **對話會繼續跑**：手機鎖定或關掉頁面時，對話仍在電腦上進行。回來後頁面會重新連線並補上進度。
- **語音輸入**：瀏覽器詢問時，允許使用麥克風。錄音會送到那台電腦轉成文字，不會傳到其他地方。

用 `npm start` 時，完成步驟 1、2 後，也可以直接在電腦的本機設定產生手機 QR code。伺服器會找出 Tailscale 正在分享的網址與連接埠。若傳送任務後斷線，請在同一個分頁以相同內容再次送出。電腦會辨認這次重試。從通知或鎖屏回到對話後，核准按鈕會等電腦傳來最新狀態才開放。

### 應用程式預覽

在執行 Relay 的電腦上，每次預覽會使用新的 `p-….localhost` 主機名稱和 Relay 的連接埠。手機上的 `localhost` 指向手機本身。若要遠端使用 **預覽應用程式**，請透過 HTTPS 開啟聊天，並前往 **設定 → 進階 → 遠端應用程式預覽**。最快速的私有設定方式是使用**一鍵自動設定**（免費 **DuckDNS** 或自有網域 **Cloudflare**）：填入網域與 API Token 後點擊**一鍵自動設定**，Relay 會將萬用字元 DNS 僅指向這台電腦私有的 Tailscale IPv4（`100.64.0.0/10`，不暴露至公網）、透過純 Node.js ACME v2 DNS-01 自動申請並於到期前 30 天自動續期 Let’s Encrypt 萬用字元憑證（Token 與私鑰皆經 `SecretStore` 加密保存，絕不交給 agent），並內建預覽專用 HTTPS 監聽器（預設連接埠 `8444`），不需額外安裝任何反向代理。你也可以切到**手動填寫網域**（或在啟動 Relay 前設定環境變數 `RELAY_PREVIEW_DOMAIN`），自行提供手機可解析的 `*.preview.example.net` 萬用字元 DNS、有效萬用字元 TLS 憑證，以及保留傳入 `Host` 且不改寫 HTML 回應的反向代理（例如在 Cloudflare 關閉 Web Analytics／RUM 自動注入與 Rocket Loader；Relay 也會加上 `Cache-Control: no-store, no-transform`，讓遵守標準的代理不修改預覽頁面）。不論採用自動或手動設定，都可在設定頁點擊**自動檢查三步驟**驗證萬用字元 DNS、憑證有效性與保留 `Host` 回連 Relay，完成後重新載入分頁即可取得更新後的 `Content-Security-Policy` `frame-src` 標頭。請使用與聊天登入網域分開的網域，並把存取範圍限制在要使用的網路內。遠端 HTTPS 預覽需要自己的分割 Cookie。若面板顯示無法驗證預覽，請允許內嵌頁面使用分割 Cookie，然後重新開啟預覽。WebKit 在本機可使用兌換票券後的隨機 loopback 主機名稱；這個方式僅接受直接來自本機且瀏覽器標為同 origin 的請求。遠端 DNS 或 TLS 尚未設定好時，仍可在執行 Relay 的電腦上使用預覽。一般單一主機名稱的 Tailscale Serve 設定僅涵蓋聊天。

## 4. 加到主畫面

把圖示（Harness Relay 的三個圓點）放到主畫面，點一下就能打開聊天室。手機的 Tailscale 必須開著、而且連得到那台電腦，圖示才能用。

在 Harness Relay 開啟 **設定 → 通知 → 在其他裝置打開**，切換 iPhone 或 Android 即可看到該點的位置。[Apple 的 iPhone 使用手冊](https://support.apple.com/zh-tw/guide/iphone/iphea86e5236/ios) · [Google 的 Android 操作說明](https://support.google.com/chrome/answer/9658361?hl=zh-Hant&co=GENIE.Platform%3DAndroid)。

<img src="media/mobile-home-screen-zh-TW.png" alt="手機上的 iPhone 主畫面圖解與鎖屏通知說明" width="320">

### iPhone 與 iPad（Safari）

1. 用 Safari 打開網址，掃碼（或輸入代碼）完成登入。
2. 點 **分享**（看不到的話先點 **⋯**），再點 **加入主畫面**。可能要往下捲才看得到。
3. 如果有 **以網頁 App 開啟**（Open as Web App），保持開啟。可以改名稱，然後點 **加入**。

圖示會把 Harness Relay 當成網頁 App 打開：全螢幕，沒有 Safari 的網址列，在 App 切換器裡也是獨立的一個。在 iOS / iPadOS 17.2 以上版本（以及 macOS Safari 的**加入 Dock**），Safari 會把 HTTPS 的 session cookie 帶進主畫面網頁 App 但不複製 `localStorage`；主畫面 App 第一次透過 HTTPS 開啟時，Harness Relay 會自動將繼承來的 `__Host-` cookie 換成一組獨立的主畫面 session（`POST /api/auth/restore`），不必重新輸入新代碼，也不會把 Safari 登出。其他僅存在用戶端的偏好（例如使用導覽或自訂語言）在網頁 App 裡會重新開始。iOS 上的 Chrome 與 Edge，分享選單裡也有 **加入主畫面**。

### Android（Chrome）

1. 用 Chrome 打開網址。
2. 點右上角的 **⋮**，再點 **安裝應用程式**（Install app）。依 Chrome 版本不同，也可能叫 **加到主畫面**（Add to home screen）或 **安裝並建立捷徑**（Install and create shortcut）。
3. 點 **安裝**（Install）。Chrome 也可能自己在頁面底部跳出安裝提示。

這樣安裝後，Harness Relay 會像獨立的 App 一樣打開，沒有 Chrome 的網址列，也會出現在你的應用程式清單裡。如果 Chrome 只提供 **建立捷徑**（Create shortcut），例如用 `http://` 網址打開時，這個捷徑會在 Chrome 裡打開頁面，圖示上會有小小的 Chrome 標誌。Samsung Internet 也有同樣的功能，在選單的 **新增頁面至 → 主螢幕**（Add page to → Home screen）。

### 手機上的通知

想把手機放在口袋裡也知道 agent 回覆完或需要你，就在手機上打開 **設定 → 通知**（iPhone 與 iPad 要在主畫面的圖示裡打開：Safari 自己的分頁收不到通知），開啟 **顯示系統通知**。之後只要電腦在執行 Harness Relay、而且連得上網路，手機就會收到推播通知，即使 Harness Relay 沒開著、手機鎖定了也會。收通知不需要手機開著 Tailscale，打開對話才需要。詳見[通知與提示音](user-guide.zh-TW.md#通知與提示音)。

### 在手機上驗收一次

在 iPhone（主畫面 App）和 Android（Chrome）各試一次。送一個會請求核准並產生檔案的任務，鎖定手機，等「需要你」通知。點通知開啟對話，確認請求、核准，下載並打開產出的檔案。再試一次，在電腦端先處理核准後才點手機通知，應看到已處理的結果。傳送時從 Wi-Fi 切換到行動網路，若介面提示尚未確認送達，以相同內容重試，對話只應有一則任務。電腦睡眠時手機會等待重新連線，喚醒電腦後再確認最新進度。

## 5. 也瀏覽 AgentsView（選用）

如果你把對話送到 [AgentsView](user-guide.zh-TW.md#成員的工作紀錄各-cli-自己的資料夾與-agentsview)，也可以用手機瀏覽它。它同樣留在 `127.0.0.1`，由 `tailscale serve` 用另一個 port 分享。以下步驟沿用使用者說明中的設定：AgentsView 的資料放在 `~/.relay-agents/agentsview`，監聽 port 9999。

1. 把 AgentsView 分享到 tailnet，使用 HTTPS port 9999：

   ```bash
   tailscale serve --bg --https=9999 9999
   ```

   它和 Harness Relay 用同一個名稱，只是在這個 port：`https://my-computer.tail1234.ts.net:9999`。
2. 告訴 AgentsView 這個網址。沒有設定時，AgentsView 雖然打得開頁面，卻會拒絕自己的請求（*403*），頁面一直是空的。在 `~/.relay-agents/agentsview/config.toml` 的最上方、所有 `[agents.…]` 區塊之前加上這一行：

   ```toml
   public_url = "https://my-computer.tail1234.ts.net:9999"
   ```

3. 用啟動時同樣的 `AGENTSVIEW_DATA_DIR` 重新啟動 AgentsView（Windows 的寫法見[使用者說明](user-guide.zh-TW.md#成員的工作紀錄各-cli-自己的資料夾與-agentsview)）：

   ```bash
   AGENTSVIEW_DATA_DIR=~/.relay-agents/agentsview agentsview serve stop
   AGENTSVIEW_DATA_DIR=~/.relay-agents/agentsview agentsview serve --port 9999 --background
   ```

   電腦重新開機後，分享會自己恢復，AgentsView 則不會，請再啟動一次。
4. 用手機打開 `https://my-computer.tail1234.ts.net:9999`。也可以像 Harness Relay 一樣加到主畫面。

在 **設定 → 進階 → 成員的工作紀錄 → AgentsView**，網址請維持 `http://127.0.0.1:9999`：Harness Relay 是在電腦上把對話送過去。把 tailnet 的網址（`https://my-computer.tail1234.ts.net:9999`）填在 **開啟用的網址**，**開啟 AgentsView** 就會打開它，在手機上也能用。

## 讓它一直執行

只有在電腦醒著、伺服器也在執行時，手機才連得到 Harness Relay。

用桌面 app 的話，新安裝預設已開啟 **登入時自動啟動** 與 **執行時不讓電腦睡著**（可在選單確認或切換）：電腦重新開機後它會再啟動，執行期間電腦也不會睡眠。這一節其餘的內容是給 `npm start` 用的。

### macOS

用 `caffeinate -i` 啟動，伺服器執行期間 Mac 就不會進入睡眠：

```bash
RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net caffeinate -i npm start
```

MacBook 闔上螢幕時仍會睡眠，除非它接著電源和外接螢幕。

### Linux 伺服器（systemd）

在透過 SSH 使用的機器上（例如家用伺服器或 DGX Spark），把 Harness Relay 設成 systemd user service，開機時自動啟動，停掉時也會自動重啟。下面的例子假設 repository 在 `~/harness-relay`。建立 `~/.config/systemd/user/harness-relay.service`：

```ini
[Unit]
Description=Harness Relay
After=network-online.target

[Service]
WorkingDirectory=%h/harness-relay
Environment=PORT=8787
Environment=RELAY_ALLOWED_HOSTS=my-computer.tail1234.ts.net
# systemd 不會讀 shell 的設定檔。把 `echo $PATH` 的結果貼在這裡，
# 伺服器才找得到 node 以及各 agent 的指令：claude、codex、grok、agy、copilot、muse，
# 以及開源 agent 的 opencode、goose、cline、openhands 與 pi（常在 ~/.local/bin，
# 或 npm、Homebrew、uv 安裝的位置）。
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=%h/harness-relay/node_modules/.bin/tsx src/server/index.ts
# 只停止伺服器：它會自己停掉 agent 的程序。
KillMode=mixed
TimeoutStopSec=20
# 用 SIGTERM 停止是正常停止，不算失敗。
SuccessExitStatus=143
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

完全存取以外，agent 的指令都在沙箱中執行，而這些沙箱在 Linux 上各自需要一些程式：Claude Code 的需要 `bubblewrap` 與 `socat`；Codex 的使用 `bubblewrap`（沒安裝時用它自帶的那份，建議安裝）；Grok 的需要 `bubblewrap`（以及 5.13 以後的 kernel）；Muse Code 的自己帶著；Copilot 的需要 bubblewrap 0.5 以上、slirp4netns、util-linux 2.35 以上、iproute2、iptables、`/dev/net/tun`，以及 unprivileged user namespace 與 network namespace（缺少時它執行的每個指令都會失敗；都備齊時，它的指令連不到伺服器自己 loopback 上的服務）；開源 agent 所用的 Harness Relay 自己的沙箱需要 `bubblewrap`、`socat` 與 `ripgrep`。所以請執行 `sudo apt-get install bubblewrap socat ripgrep`（Copilot 還要 `slirp4netns iproute2 iptables`），Ubuntu 23.10 以後還要加上[各平台的作業系統沙箱](sandboxing.zh-TW.md#在-linux-上)裡的 AppArmor 設定檔（Copilot 只試過解除限制的做法：見 [Linux](sandboxing.zh-TW.md#linux)）。Antigravity（`agy` 1.6.2 以上）在支援 unprivileged user namespaces 的 Linux 上使用它自己的終端機沙箱（不支援或使用較舊版本的 `agy` 時，會退回在執行每個指令前先問你；對話設為自動拒絕時則直接拒絕）。service 也是在同一個 `PATH` 上找這些程式。

接著啟動它，並讓它在你登出後繼續執行：

```bash
systemctl --user daemon-reload
systemctl --user enable --now harness-relay
sudo loginctl enable-linger $USER
```

| 指令 | 作用 |
| --- | --- |
| `systemctl --user status harness-relay` | 看它是否在執行 |
| `journalctl --user -u harness-relay -f` | 即時看 log |
| `systemctl --user restart harness-relay` | 重新啟動（更新之後，或修改 unit 檔並執行 `systemctl --user daemon-reload` 之後） |
| `systemctl --user disable --now harness-relay` | 停止，並取消開機自動啟動 |

更新時，在 `~/harness-relay` 執行：

```bash
git pull
npm install
npm run build
systemctl --user restart harness-relay
```

重新啟動會中斷正在進行的 agent 回合，請在沒有對話正在回覆時更新。

在伺服器上：

- **port 已被佔用：** 如果 8787 已經被其他程式使用，在 unit 檔設定另一個 `PORT`，第 1 步也分享那個 port。
- **登入各 CLI：** 在瀏覽器的 **設定** 登入（用裝置碼或連結），或透過 SSH 執行各 CLI 自己的登入指令。在 Harness Relay 的登入中，Antigravity 不會在伺服器上開瀏覽器：在任何一台裝置開啟它的連結，再把授權碼貼回來（或給它一把 Gemini API key，在它的卡片上，或用下面的 `GEMINI_API_KEY`）。Copilot 的裝置代碼也一樣，但 Copilot 把 token 存在系統的金鑰儲存區，而沒有桌面工作階段的機器通常沒有：這時 `copilot login` 最後會說 *Login succeeded, but the token was not saved…*，Harness Relay 會把這次登入顯示為失敗。在帳號的 Copilot `settings.json`（`~/.copilot/settings.json`，或帳號資料夾裡的那一個）設定 `"storeTokenPlaintext": true` 再登入一次，或改用 GitHub token（`COPILOT_GITHUB_TOKEN`，有「Copilot Requests」權限的 fine-grained token）。Muse Code 也不會：在任何一台裝置開啟它的連結，確認代碼即可。
- **API key：** 沒有桌面環境的機器通常沒有 Secret Service，在設定頁儲存的 API key 會存在 `data/relay.db`，並以 Harness Relay 第一次啟動時產生的 `data/secrets.key` 加密（見 [API key](user-guide.zh-TW.md#api-key選用)）。想把這把金鑰放在資料夾（以及它的備份）之外，可以先產生一次（`openssl rand -base64 32 > /etc/harness-relay/secrets.key`，只有 root 能讀），再當作 credential 交給服務：在 unit 檔加上 `LoadCredential=secrets.key:/etc/harness-relay/secrets.key` 與 `Environment=RELAY_SECRETS_KEY_FILE=%d/secrets.key`（`%d` 是服務的 credentials 資料夾；即使設了 `ProtectSystem` 或用別的使用者執行，systemd 仍會把檔案交給它）。已經有 `data/secrets.key` 的話，請把它搬過去而不是產生新的，否則用它存的金鑰都得重新設定。若完全不想存在磁碟上，改在 unit 檔加上 `Environment=ANTHROPIC_API_KEY=…`、`XAI_API_KEY`、`GEMINI_API_KEY`（Antigravity 的）或 `COPILOT_GITHUB_TOKEN`（Copilot 的）或 `META_API_KEY`（Muse Code 的）。

## 安全性

- **只有你登入過的瀏覽器能使用它**，權限就是 agent 在那台電腦上的權限；tailnet 裡的每台裝置仍然打得開它的登入頁。如果你的 tailnet 有其他人，也請用 Tailscale 的[存取控制](https://tailscale.com/kb/1018/acls)，只讓你自己的裝置連到那台電腦。不再使用的手機，請在「**設定 → 進階 → 已登入的瀏覽器**」登出。
- **不要用 `tailscale funnel`。** 它會把頁面公開到整個網際網路。
- **不要為了用 Wi-Fi 連線而用 `HOST=0.0.0.0` 啟動伺服器。** 這樣同一個網路上的任何人都能透過未加密的 HTTP 操作有寫入權限的 agent，手機瀏覽器也不會允許使用麥克風。
- **電腦的名稱會被公開。** 開啟 HTTPS 憑證後，Tailscale 會把每台取得憑證的電腦的完整名稱（`my-computer.tail1234.ts.net`）記錄在公開的 Certificate Transparency 紀錄中。不要用帶有私人資訊的電腦名稱。
- **AgentsView 也沒有登入機制**（Harness Relay 的更新需要這樣），tailnet 裡的每台裝置都能瀏覽其中所有 session，也能把它們從清單中移除。同樣的存取控制也涵蓋它。
- **停止分享：** `tailscale serve --https=443 off`；AgentsView 用 `tailscale serve --https=9999 off`。（`tailscale serve reset` 會移除這台電腦分享的所有內容，包含其他服務。）

## 疑難排解

| 狀況 | 處理方式 |
| --- | --- |
| 頁面打得開但什麼都載不出來，錯誤顯示 *Forbidden host* 或 *Forbidden origin* | `RELAY_ALLOWED_HOSTS` 跟你打開的網址不一樣。照 `tailscale serve status` 顯示的名稱填寫，不含 `https://`，然後重新啟動 Harness Relay。 |
| 網址完全打不開 | 確認手機的 Tailscale 已開啟，並登入跟電腦同一個 tailnet（Tailscale App 可以切換帳號）；確認電腦醒著；確認電腦上的 `tailscale serve status` 還顯示這個網址。 |
| Linux 上的 `tailscale serve` 出現 *Access denied* | 加上 `sudo` 執行，或先執行一次 `sudo tailscale set --operator=$USER`。 |
| 桌面 app 說「找不到 Tailscale」 | 在電腦上安裝 Tailscale 並登入。在 Linux 上，app 會在 shell 的 `PATH`，以及 `/usr/bin`、`/usr/sbin` 與 `/usr/local/bin` 裡找 `tailscale`；在 Windows 上，則會在 `PATH`，以及 `Program Files\Tailscale` 與 `Program Files\Tailscale IPN` 裡找。 |
| 桌面 app 說讀不到這台電腦分享了什麼 | `tailscale serve status --json` 失敗或沒有及時回應，所以 app 沒有分享任何東西。確認 Tailscale 正在執行並已登入（`tailscale status`），再選一次 **分享到手機**，或照[第 1 步](#1-把伺服器分享到-tailnet)手動分享。 |
| 出現其他程式的頁面或憑證 | 電腦上有其他程式在監聽 443 port，沒有分享時就由它回應。先看 `tailscale serve status`：網址不見了就重做第 1 步。如果網址還在、卻仍由那個程式回應，就改用其他 port 分享：`tailscale serve --bg --https=8443 8787`，然後打開 `https://my-computer.tail1234.ts.net:8443`（`RELAY_ALLOWED_HOSTS` 不用改）。 |
| 手機上 AgentsView 的頁面打得開，但一直是空的 | `public_url` 跟你打開的網址不一樣，所以它的請求被拒絕。檢查 `~/.relay-agents/agentsview/config.toml` 最上方那一行（完整網址，含 `https://` 與 `:9999`），然後重新啟動 AgentsView。 |
| 只有以 service 執行時，agent 顯示「找不到指令」 | service 的 `PATH` 裡沒有那個 CLI。用 `command -v claude`（或 `codex`、`grok`、`agy`、`copilot`、`muse`、`opencode`、`goose`、`cline`、`openhands`、`pi`）找到它的位置，把所在資料夾加進 `Environment=PATH=`，再重新啟動。 |
| 手機上 🎙 顯示無法使用麥克風 | 請打開 `https://` 開頭的網址，不要用 `http://`。在瀏覽器允許這個網站使用麥克風，並在手機設定中允許該瀏覽器使用麥克風。 |
| 主畫面圖示打開後是空白或錯誤頁 | 開啟手機的 Tailscale，再點一次圖示。 |
| 在 iPhone 或 iPad 上無法開啟 **顯示系統通知** | 從主畫面的圖示打開 Harness Relay（第 4 步），不要在 Safari 裡打開，而且要 iOS 16.4 以上。如果顯示通知被封鎖，請在手機的 **設定 → 通知** 允許 Harness Relay 的通知。 |
| 手機鎖定時收不到通知 | 在手機上按 **傳送測試通知**。如果說推播服務沒有接受，就把 **顯示系統通知** 關掉再打開。確認執行 Harness Relay 的電腦醒著、連得上網路，而且手機設定裡允許這個瀏覽器（或主畫面 App）的通知，也沒有被專注模式擋住。 |

## 外部 Bot（Claude Duet、Grok Bot、OpenAI Dot、Meta Muse）

你也可以讓常駐型個人 AI 助理透過標準 **Remote MCP**（`/mcp/external`）與 **OAuth 2.1**（PKCE S256 + 動態用戶端註冊 DCR），或使用個人 Bearer 權杖串接 Harness Relay。此功能在 **設定 → 進階 → 外部 Bot**（`#/settings/external-bots`）**預設關閉**——關閉時所有 `/mcp/external` 與 `/.well-known/oauth-*` 端點一律回傳 `404`，完全不影響本機使用體驗。

### 串接步驟

完整的圖文一步步設定教學（含 Tailscale Funnel `8443` 埠與 Cloudflare Tunnel 指令，以及主動回推 HTTPS Webhook 設定與 HMAC-SHA256 驗證），請見 [串接外部 Bot](https://harnessrelay.app/zh-TW/docs/external-bots/)。

1. 開啟 **設定 → 進階 → 外部 Bot**（與 **外部事件與通訊通道** 收在同一張卡片內），勾選 **啟用外部 Bot 串接**。
2. 直接在同一張卡片上方開啟 **共用公開 HTTPS 隔離通道**（Cloudflare Quick Tunnel 或 Tailscale Funnel `:8443` —— 與外部事件通道安全共用且不搶埠，僅放行 `/api/channels/:id/ingest`、`/mcp/external` 與 `/.well-known/oauth-*`，Web UI `/` 與其餘 `/api/*` 永不暴露）。若你改用自架反向代理或具名 Cloudflare Tunnel，則可在下方選填 **自訂公開 HTTPS 網域（選填覆寫）**（例如 `https://relay.example.com`）。
3. 將 **Remote MCP 位址**（`https://<你的網域>/mcp/external`）貼到外部 Bot 的自訂連接器：
   - **Claude Duet**：前往 `claude.ai` → **Customize → Connectors → + Add → Add custom connector**，選用 **OAuth**（自動註冊 DCR）或貼入個人 Bearer 權杖。
   - **Grok Bot**：開啟 **Settings → Plugins → Add custom remote MCP server**，完成 OAuth 2.1 授權（或貼入 Bearer 權杖）。若要在任務完成或需要核准時主動喚醒 Grok Bot，可在 Harness Relay 該筆 Bot 列設定 Grok Bot 的 HTTPS Webhook Trigger 位址。
   - **OpenAI Dot**：在 ChatGPT 的 **Plugins / Connectors** 新增自訂 MCP 連接器，並於本機瀏覽器確認 OAuth 2.1 授權。
   - **Meta Muse**：開啟 **Settings → Connectors → Add custom connector**，於 Harness Relay 授權頁確認權限範圍。
4. 在已登入的 Harness Relay 瀏覽器頁面（`#/external-bot-consent/<id>`）確認權限並按下 **允許連線**。若公開通道僅開放 `/mcp/external` 與 `/.well-known/oauth-*`（`/` 與 `/api/*` 維持私有），`/mcp/external/oauth/authorize` 會回傳零腳本的轉接頁，提供一鍵開啟本機或 tailnet 私有 Harness Relay 同意頁的連結。

### 安全邊界與體驗隔離

- **零側邊欄干擾**：外部 Bot 發起的對話會自動放進獨立的可收合群組（預設 `External Bots`）並加上安靜的來源小標籤，由 Bot 建立的專案標題旁也會顯示相同標籤，不打亂原本的工作對話與專案。
- **完整專案支援**：`read` 權限可檢視任意專案看板（`relay_get_project`）、列出專案進度（`relay_list_projects`）、讀取問專案結果（`relay_get_project_ask`）與搜尋專案（`relay_ask_workspace`）；`write` 權限另可建立 Bot 專屬專案（`relay_create_project`）、在指定專案內發起受權限夾制與工作樹隔離的新任務（`relay_start_task` 搭配 `groupId`）、向專案 Lead 提問（`relay_ask_project`）、新增 Bot 署名看板卡片（`relay_add_project_card`），以及在自己建立的專案中觸發 review 模式規劃或發布看板訊息（`relay_plan_project`、`relay_post_project_message`）。「分享變更至專案資料夾」與「修改專案目標」則永遠保留給你在 Harness Relay 介面親自確認。
- **Bot 端專屬互動 UI（MCP Apps）**：Harness Relay 透過 SEP-1865 MCP Apps 標準提供 3 套零外部連線的自訂互動卡片（`ui://harness-relay/attention.html`、`ui://harness-relay/project.html`、`ui://harness-relay/task.html`）。支援 MCP Apps 的 Bot 會在對話中直接顯示 Harness Relay 專屬卡片（支援淺／深色同步、分頁切換、唯讀重新整理與一鍵返回 Harness Relay 審核）；不支援的 Bot 則自動降級為結構化 JSON 文字摘要。
- **預設「替我核准」、可控權限上限與不代核准**：外部 Bot 預設採用 **替我核准（`auto`）**——沙盒內允許修改檔案並由首席成員預審日常指令，只在遇到高風險／發布／提權動作時才通知你，避免不斷收到確認請求。你也可以將上限調低為 `edit` 或 `read-only`（並可設定超出權限時自動拒絕），或經明確風險確認後開放 `full`（完全存取）。無論權限上限為何，外部 Bot 永遠無法自行拉高上限、代為核准工具請求、送出寄件匣、讀寫密鑰、執行固定／互動指令，或寫入／停止你手動建立的對話。
- **資源與配額保護**：外部 Bot 執行一律通過全域並發閘門（`external-bot`）、獨立同時執行上限（`1–5`）與選填軟預算上限；同一次等待核准會合併重複的 `task.needs_user` 推播、自動組隊銜接不誤發 `task.done`，且當本機瀏覽器正開在前景時，非緊急 Webhook 預設靜音避免重複通知。
- **機密遮蔽與 SSRF 防護**：所有回傳給外部 Bot 的文字與 Webhook 內容都會先經過 `redactSecrets()`；Outbound Webhook 僅允許 HTTPS、強制 DNS 鎖定防 SSRF（拒絕 loopback／私有／metadata IP 且不跟隨重導向）並附帶 HMAC-SHA256 簽章（`X-Relay-Signature`）。

[桌面深色設定畫面](media/external-bots-desktop-dark-zh-TW.png) · [OAuth 2.1 深色同意頁](media/external-bots-consent-desktop-dark-zh-TW.png) · [平板（768px）](media/external-bots-tablet-768-en.png) · [手機（390px）](media/external-bots-phone-390-en.png) · [窄螢幕（320px）](media/external-bots-phone-320-en.png) · [側邊欄 External Bots 群組](media/external-bots-sidebar-en.png) · [Bot 端專案看板 MCP App（桌面深色）](media/external-bots-mcpapp-project-desktop-1280-dark.png) · [Bot 端待處理摘要 MCP App（桌面）](media/external-bots-mcpapp-attention-desktop-1280.png) · [Bot 端任務狀態 MCP App（桌面）](media/external-bots-mcpapp-task-desktop-1280.png)
