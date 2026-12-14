[English](docker.md) | **繁體中文**

# 用 Docker 執行

把 Harness Relay 的伺服器和建置好的介面放進容器，用 Docker Compose 在你自己的電腦或你的雲端機器上啟動。agent、你的專案和各 CLI 的登入都留在那台機器上，存在 Docker volume 和你選的資料夾裡。這不是[桌面 app](user-guide.zh-TW.md#桌面-app)：沒有視窗、系統匣選單，也不會自己更新；跟 `npm start` 一樣在瀏覽器裡打開對話，要更新就再建置一次映像檔，或從 [Docker Hub](#docker-hub-上的映像檔) 拿新版的映像檔；每個正式版在那裡也有一個離線映像檔，附有語音輸入的檔案和 Cua 的程式（電腦本身在它旁邊執行：[電腦工具](#電腦工具)）。其他差異見[有哪些不同](#有哪些不同)。

```mermaid
flowchart LR
  B["你的瀏覽器"] -- "http://127.0.0.1:8787<br/>（或 SSH tunnel、Tailscale、HTTPS）" --> P["那台機器的<br/>127.0.0.1:8787"]
  P --> R["Harness Relay<br/>（容器，使用者 node）"]
  R --> A["agent 的 CLI<br/>（從設定頁安裝）"]
  R --- D[("data volume<br/>/data")]
  R --- H[("home volume<br/>/home/node")]
  R --- W["你的資料夾<br/>/workspace"]
  R -. "電腦工具<br/>（compose.computer.yaml）" .-> C["Cua 桌面<br/>（容器）"]
```

## 目錄

- [需要準備](#需要準備)
- [啟動](#啟動)
- [Docker Hub 上的映像檔](#docker-hub-上的映像檔)
- [加入成員](#加入成員)
- [你的專案](#你的專案)
- [設定](#設定)
- [從另一台電腦連線](#從另一台電腦連線)
- [在雲端機器上](#在雲端機器上)
- [電腦工具](#電腦工具)
- [沒有網際網路的機器](#沒有網際網路的機器)
- [容器裡的沙箱](#容器裡的沙箱)
- [安全性](#安全性)
- [有哪些不同](#有哪些不同)
- [更新、備份、移除](#更新備份移除)
- [測試過什麼](#測試過什麼)

## 需要準備

- **Docker Engine 與 Compose v2**（`docker compose`），在 Linux 上，x86_64 或 arm64：[Docker workflow](../.github/workflows/docker.yml) 在這兩種處理器上都會檢查映像檔。macOS 上用 OrbStack 也能跑（試過 arm64，內建它的 CLI）；macOS 和 Windows 的 Docker Desktop 都沒有試過。
- **Git**，用來取得這個 repository：映像檔在你的機器上從它建置，或建置在 [Docker Hub 的映像檔](#docker-hub-上的映像檔)上（`compose.yaml` 和 `Dockerfile` 在根目錄）。
- **約 1 GB 的磁碟空間**給映像檔（[Wolfi](https://github.com/wolfi-dev)，Chainguard 的精簡 Linux，Node.js 24 取自 Node 自己的映像檔，附有 Git、curl、Perl 和 Python，給 agent 的指令用；要編譯器和透過 SSH 使用 Git，就用 `RELAY_PACKAGES="build-base openssh-client"` 建置），另外還要留空間給你安裝的 CLI 和你的專案。瀏覽器工具的 Chromium（`RELAY_PACKAGES=chromium`）再多約 0.7 GB，[離線映像檔](#docker-hub-上的映像檔)再多約 2.9 GB，[電腦](#電腦工具)的桌面約 3.3 GB。

## 啟動

```bash
git clone --branch latest-release https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
mkdir -p workspace
docker compose up -d --build
docker compose logs relay
```

`latest-release` 是最新的正式版。如果它還沒有 `compose.yaml`，表示加入 Docker 的那一版還沒發布：改用 `main`（拿掉 `--branch latest-release`）。

- **在 Linux 上，先讓它以你自己的使用者執行**，這樣 agent 在 `workspace` 裡建立的檔案才屬於你，而不是另一個使用者：在 `docker compose up` 之前，把你的 id 寫進 `compose.yaml` 旁邊的 `.env` 檔（Compose 會自己讀它；git 會忽略它）：

  ```bash
  printf 'RELAY_UID=%s\nRELAY_GID=%s\n' "$(id -u)" "$(id -g)" > .env
  ```

  預設是 1000，也就是大多數 Linux 系統的第一個使用者。root（0）會被拒絕。在 macOS 和 Windows 上，不論 id 是多少，Docker Desktop 都會把檔案交給你；macOS 的 OrbStack 也一樣。
- **先 `mkdir -p workspace`。** Docker 替 bind mount 建立的資料夾屬於 root，容器的使用者沒辦法寫入。發生這種情況時，容器會在它的 log 裡說明。
- **第一次建置要幾分鐘**（安裝 Harness Relay 的套件並建置介面）；之後的建置會重用沒變的部分。
- **也可以省掉這次建置**：在 `.env` 裡也寫上 `RELAY_BASE=agenticsystemlab/harness-relay:latest`。這樣 `docker compose up -d --build` 會從 Docker Hub 拿 Harness Relay 的映像檔（由正式版建置並檢查過），只在它上面建置屬於你的部分（你的 id），幾秒就好（[Docker Hub 上的映像檔](#docker-hub-上的映像檔)）。要等 Docker Hub 有那個正式版：它的 [tag 列表](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags)會列出來。

`docker compose logs relay` 會顯示登入連結：

```
Harness Relay API listening on http://0.0.0.0:8787
Sign this browser in (once, within an hour): http://127.0.0.1:8787/#code=ABCD-EF12
```

在同一台機器的瀏覽器打開它。伺服器在容器裡聽所有位址，但 `compose.yaml` 只把連接埠開在那台機器的 `127.0.0.1`，而且伺服器只接受送到 `localhost` 或 `127.0.0.1`（或 `RELAY_ALLOWED_HOSTS` 裡的名稱）、來自已登入瀏覽器的請求。之後要另一個連結時（第一個用過了，或超過一小時）：

```bash
docker compose exec relay npm run --silent login
```

它會印出一個十分鐘內可用一次的連結，以及它的代碼，代碼也可以在登入頁輸入。接著打開**設定**加入成員，跟[使用說明](user-guide.zh-TW.md#2-分別登入各個-agent設定)一樣。


## Docker Hub 上的映像檔

每個正式版都會把兩個映像檔放上 Docker Hub 的 [`agenticsystemlab/harness-relay`](https://hub.docker.com/r/agenticsystemlab/harness-relay)，各有 x86_64 和 arm64 兩種（`linux/amd64`、`linux/arm64`）：

- **映像檔**：就是 `docker compose` 從 repository 建置的映像檔（`Dockerfile` 的 `relay` 階段），沒有 agent CLI，使用者 `node` 用 Node.js 自己的 id（1000:1000）。
- **離線映像檔**：同一個映像檔，再加上沒有網際網路的機器沒辦法從設定頁下載的東西（`offline` 階段，多約 2.9 GB）：[語音輸入](user-guide.zh-TW.md#語音輸入)的引擎、它的三個模型和語者分離，以及[電腦工具](#電腦工具)用的 Cua 程式。電腦本身（agent 使用的桌面）不在裡面：要用 `compose.computer.yaml` 在它旁邊執行一台（[電腦工具](#電腦工具)）。它們跟從設定頁安裝時一樣安裝，在每種處理器上檢查過，在映像檔裡是唯讀的：設定頁把它們顯示為已附帶，不會提供下載或移除。給[沒有網際網路的機器](#沒有網際網路的機器)用，或任何你希望一開始就準備好它們的地方。

Release workflow 在每種處理器上各自建置每個映像檔、在那裡檢查它能啟動（離線映像檔還會檢查語音輸入能用它的檔案轉寫，以及 Cua 是設定頁安裝的版本），再連同它的 provenance 和 SBOM 一起發布；release candidate 不會發布。2026-12-12 之後的正式版（它們的 workflow 會簽署），Release workflow 發布的每個映像檔還附有 GitHub 簽署的建置來源證明（artifact attestation），證明它是這個 repository 的 Docker Hub workflow 從哪個 commit 建置的：用 `gh attestation verify oci://docker.io/agenticsystemlab/harness-relay:latest --repo Agentic-System-Lab/harness-relay` 檢查（任何 tag 都行，`offline` 也是）。Docker Hub 上只有它的 [tag 列表](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags)列出的正式版：沒有這些映像檔之前的正式版：commit 裡沒有含這兩種映像檔的 `Dockerfile` 的正式版（包括 2026-12-11 和更早的），永遠沒辦法發布到那裡。它沒有的正式版，就從 repository 建置，`RELAY_BASE` 維持原樣。版本的 tag 一經發布就不會再變：重新發布一個正式版會讓它保持原樣。

| Tag | 是什麼 |
| --- | --- |
| `<version>`（`YYYY-MM-DD` 或 `YYYY-MM-DD.N`） | 那個正式版的映像檔，以它的版本命名 |
| `latest` | 最新正式版的映像檔 |
| `<version>-offline` | 那個正式版的離線映像檔 |
| `offline` | 最新正式版的離線映像檔 |

**建置在它上面**（建議）：在同一個正式版的 repository 裡（`latest-release` 是最新的），把這行寫進 `.env`：

```bash
RELAY_BASE=agenticsystemlab/harness-relay:latest
```

寫成 `agenticsystemlab/harness-relay:offline` 就建置在離線映像檔上。之後 `docker compose up -d --build` 會拉下它，只在它上面建置 `Dockerfile` 的最後一個階段：你的 id（`RELAY_UID`、`RELAY_GID`）、你的套件（`RELAY_PACKAGES`），以及給沒有網際網路的機器用的 agent CLI（`RELAY_CLIS`）。這些都沒設時，什麼也不改。較新的 `latest` 要用 `docker compose build --pull` 拿（[更新](#更新備份移除)）；改寫成版本（`agenticsystemlab/harness-relay:<version>`，tag 列表列出的其中一個）的話，在你改掉之前都不會變。只用 repository 的話，`RELAY_BASE=offline` 會自己建置離線映像檔的階段，並下載它的檔案。

**或直接執行它**，什麼都不建置，只要 `compose.yaml`（在 Ubuntu 23.10 以後，再加上 `docker/harness-relay.apparmor`：[容器裡的沙箱](#容器裡的沙箱)），把這行寫進 `.env`：

```bash
RELAY_IMAGE=agenticsystemlab/harness-relay:latest
```

再執行 `docker compose up -d --no-build`（要拿較新的，先 `docker compose pull`）。它以 1000:1000 執行：在 Linux 上，除非那就是你，否則要把 workspace 交給它（`sudo chown 1000:1000 workspace`）。這時 `RELAY_UID`、`RELAY_GID`、`RELAY_PACKAGES` 和 `RELAY_CLIS` 都不起作用，因為它們要建置才會生效。兩種做法下，從設定頁安裝的成員都一樣能用。
## 加入成員

映像檔裡沒有任何 agent 的 CLI：由你選要裝哪些。（要給沒有網際網路的機器用，就建置一個附帶它們的映像檔：見[沒有網際網路的機器](#沒有網際網路的機器)。）

- **從設定頁**（建議）：**設定 → 成員**，該 CLI 的卡片，**安裝 <CLI>**。Harness Relay 會把它放進 data volume（`/data/clis/<cli>`），所以重新啟動和重新建置後都還在，也能在那裡更新或退回（[從設定頁安裝 CLI](user-guide.zh-TW.md#從設定頁安裝-cli)）。
- **在容器的 shell 裡**：`docker compose exec relay bash`，再 `npm install -g <套件>` 或用原廠的安裝程式。這些會裝進 home volume（`/home/node/.npm-global`、`/home/node/.local/bin`），它們在 `PATH` 上，也會一直留著。

**登入**是在容器裡進行，那裡不會打開瀏覽器。請選會顯示連結或代碼的方式，跟從手機登入一樣（[用手機連線 → 步驟 3](remote-access.zh-TW.md#3-用手機打開)）：Codex 選 *ChatGPT device code*，不要選瀏覽器登入；Copilot 選 *GitHub account (device code)*；Cursor 和 Antigravity 用它們的連結。各 CLI 的登入存在 home volume 裡。

容器裡沒有系統的 keyring：

- 你在設定頁存的 **API key** 會存在資料庫裡，用 `/data/secrets.key` 裡的金鑰加密，跟沒有桌面的 Linux 伺服器一樣（[API key](user-guide.zh-TW.md#api-key選用)）。權限低於完全存取的 agent 兩者都讀不到。
- **Copilot** 的 device 登入在沒有 keyring 時存不了它的 token（*Login succeeded, but the token was not saved…*）：在 `/home/node/.copilot/settings.json` 設 `"storeTokenPlaintext": true` 後重新登入，或把一個有「Copilot Requests」權限的 fine-grained GitHub token 存成它的 API key。
- **Antigravity** 的 Google 登入也存在 keyring 裡：改給它一把 Gemini API key。

要改用環境變數給 CLI key（例如 `ANTHROPIC_API_KEY`），見[設定](#設定)：每把模型 key 只會交給它自己的 CLI（[環境變數](user-guide.zh-TW.md#環境變數)）。

## 你的專案

`RELAY_WORKSPACE` 指定的資料夾（預設是 `compose.yaml` 旁邊的 `./workspace`）在容器裡是 `/workspace`，也是新對話預設的工作目錄。把你的專案放進去（在機器上 `git clone` 到裡面，或在容器的 shell 裡做），在新對話裡輸入路徑選它，例如 `/workspace/my-app`：容器裡沒有選資料夾的對話框。

要給 agent 更多資料夾，就在 `compose.yaml` 旁邊的 `compose.override.yaml` 裡掛載它們（Compose 會自己把它加到 `compose.yaml` 上；git 會忽略它）：

```yaml
services:
  relay:
    volumes:
      - /srv/repos:/repos
```

要用編輯模式，每個資料夾都必須讓容器的使用者能寫入（[啟動](#啟動)，`RELAY_UID`）。Harness Relay 把它的快照和 worktree 放在 data volume 裡，從不放進你 repository 的 `.git`。

## 設定

把這些寫進 `compose.yaml` 旁邊的 `.env` 檔，再執行 `docker compose up -d`（標示 *建置* 的要加 `--build`）：

| 變數 | 預設 | 作用 |
| --- | --- | --- |
| `RELAY_PORT` | `8787` | 連接埠，在那台機器的 `127.0.0.1` 上，也在容器裡 |
| `RELAY_WORKSPACE` | `./workspace` | 掛載到 `/workspace` 的機器上的資料夾 |
| `RELAY_BASE` | `relay` | 建置所根據的映像檔（*建置*）：Docker Hub 的 `agenticsystemlab/harness-relay:<版本>` 或 `:latest`（離線映像檔是 `:<版本>-offline` 或 `:offline`），而不是從 repository 建置（`relay`，`Dockerfile` 自己的階段；離線映像檔的是 `offline`）（[Docker Hub 上的映像檔](#docker-hub-上的映像檔)） |
| `RELAY_UID`、`RELAY_GID` | `1000` | 容器執行時使用者的 id（*建置*） |
| `RELAY_ALLOWED_HOSTS` | | 伺服器另外接受的名稱，以逗號分隔：tailnet 名稱，或你的 HTTPS 反向代理的名稱（[從另一台電腦連線](#從另一台電腦連線)） |
| `RELAY_APPARMOR` | `unconfined` | 容器的 AppArmor 設定檔：在 Ubuntu 23.10 以後，載入之後設為 `harness-relay`（[容器裡的沙箱](#容器裡的沙箱)） |
| `RELAY_PACKAGES` | | 要加進映像檔的套件，以空白分隔，用 Wolfi 的名稱（*建置*）：`chromium` 給[瀏覽器工具](user-guide.zh-TW.md#常用-app)用，設定頁沒辦法在容器裡安裝它：那是瀏覽器工具自己的 Chromium，也就是 Harness Relay 端對端測試所用版本的 Chrome for Testing（這個版本是 158），附上它要載入的函式庫，以及拉丁文字、中文、日文、韓文與 emoji 的字型，取代落後 Chromium 新版好幾個月的 Wolfi chromium 套件；`build-base` 是編譯器（gcc、make），`openssh-client` 給透過 SSH 使用 Git；或你專案的指令還需要的東西。用 `docker run --rm cgr.dev/chainguard/wolfi-base sh -c 'apk update -q && apk search <名稱>'` 可以找到套件。以前的名稱 `RELAY_APT_PACKAGES` 也一樣會加；在 Debian 的基底上（`RELAY_BASE` 是 Docker Hub 在改用 Wolfi 之前的映像檔）用 apt 安裝 |
| `RELAY_CLIS` | | 映像檔附帶的 agent CLI，給沒有網際網路的機器用（*建置*）：`all`，或 `claude codex copilot opencode goose cline openhands pi` 中的幾個（[沒有網際網路的機器](#沒有網際網路的機器)） |
| `RELAY_IMAGE` | `harness-relay:local` | 映像檔的名稱，或它在你的 registry 裡的名稱；寫 Docker Hub 的名稱就直接執行它（[Docker Hub 上的映像檔](#docker-hub-上的映像檔)） |
| `RELAY_COMPUTER_TOKEN` | | 用 `compose.computer.yaml` 時：Harness Relay 交給旁邊那台電腦的權杖（這時必填；用一個很長的隨機值）（[電腦工具](#電腦工具)） |
| `RELAY_COMPUTER_IMAGE` | Cua 的 `ghcr.io/trycua/linux:24.04`，以它的 digest 固定 | 用 `compose.computer.yaml` 時：電腦的桌面映像檔，例如它在你的 registry 裡的副本（[電腦工具](#電腦工具)） |

伺服器的其他變數（[環境變數](user-guide.zh-TW.md#環境變數)、[開發者指南的清單](developer-guide.zh-TW.md#環境變數)）寫在 `compose.override.yaml` 的 `environment:` 底下：

```yaml
services:
  relay:
    environment:
      ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY}
      RELAY_PREVIEW_DOMAIN: preview.example.net
```

`HOST`、`PORT`、`RELAY_DATA_DIR`、`RELAY_DEFAULT_CWD` 和 `RELAY_KEYRING` 請維持映像檔設定的值。放在環境變數裡的 key 會進到容器的環境，任何能在那台機器上使用 Docker 的人都能用 `docker inspect` 看到；存在設定頁的 key 不會。

**同一台機器上跑兩個**（例如映像檔和離線映像檔）：給第二個一個自己的 Compose 專案（`-p`，它的 volume 也照它命名：`<專案>_data` 和 `<專案>_home`）、連接埠和 workspace。shell 裡設的值優先於兩者都會讀的 `.env`：

```bash
mkdir -p "$HOME/relay-offline"
RELAY_BASE=offline RELAY_IMAGE=harness-relay:offline RELAY_PORT=8788 RELAY_WORKSPACE="$HOME/relay-offline" \
  docker compose -p harness-relay-offline up -d --build
docker compose -p harness-relay-offline logs relay
```

之後它的每個指令都要加 `-p harness-relay-offline`（用它的電腦時再加 `-f compose.yaml -f compose.computer.yaml`）；會建置或建立它的容器的指令（`build`、`up`）也要再帶上同樣的變數，否則 Compose 只照 `.env` 建立它，用的是另一個的映像檔和連接埠。瀏覽器對每個主機名稱只保留一個登入，不管連接埠：一個用 `127.0.0.1` 打開，另一個用 `localhost`（`http://localhost:8788/#code=…`），否則登入其中一個，瀏覽器就會從另一個登出。

## 從另一台電腦連線

連接埠只開在那台機器的 `127.0.0.1`。絕對不要用純 HTTP 把它開在所有位址上（`0.0.0.0:8787:8787`）：任何連得到的人都能對著能寫入的 agent 嘗試登入代碼，也能在途中讀到對話。請改用：

- **SSH tunnel**，從你自己的電腦：`ssh -N -L 8787:127.0.0.1:8787 you@machine`，然後在你的電腦上照印出來的樣子打開登入連結（`http://127.0.0.1:8787/#code=…`）。不用再設定別的。
- **Tailscale**，裝在那台機器上（不是容器裡），跟[用手機連線](remote-access.zh-TW.md#1-把伺服器分享到-tailnet)一樣：`tailscale serve --bg 8787` 透過 HTTPS 把它分享到你的 tailnet；把它印出的名稱寫進 `.env`（`RELAY_ALLOWED_HOSTS=machine.tail1234.ts.net`），再執行 `docker compose up -d`。打開 `https://machine.tail1234.ts.net`，在登入頁輸入 `docker compose exec relay npm run --silent login` 印出的代碼。設定頁的**讓另一個裝置登入**在容器裡找不到 Tailscale：請改用這個代碼。
- **HTTPS 反向代理**，在那台機器上、`127.0.0.1:8787` 前面，保留請求的 `Host`，也不要緩衝 Server-Sent Events。[Caddy](https://caddyserver.com) 預設兩者都做到：

  ```
  relay.example.com {
    reverse_proxy 127.0.0.1:8787
  }
  ```

  再設 `RELAY_ALLOWED_HOSTS=relay.example.com`。用 nginx 的話，設定 `proxy_set_header Host $host;` 和 `proxy_buffering off;`。這會把登入頁放上網際網路：請限制誰能連到它（VPN、雲端業者的防火牆，或代理本身的登入），不要只靠登入代碼。

## 在雲端機器上

任何雲端業者、任何裝了 Docker 的 Linux 虛擬機器都可以：在那裡執行同樣的指令，再照[從另一台電腦連線](#從另一台電腦連線)從你的電腦連過去。需要知道的事：

- **規格**：agent 在那裡執行，每個回合是一個 CLI 加上它跑的指令；一次一兩個的話，2 顆 CPU、4 GB 記憶體可以當起點（沒有實際量過）。
- **Ubuntu 23.10 以後**（包括很多業者的映像檔用的 24.04）會用 AppArmor 限制 user namespace；機器需要什麼見[容器裡的沙箱](#容器裡的沙箱)。
- **在你機器上執行 Compose 檔的工具**（自架平台，例如 Coolify、Compose 模式的 Dokploy，或 Portainer 的 stack）只要保留它的 `security_opt`、`devices` 和 volume，就能執行 `compose.yaml`；會拿掉這些的工具，沙箱就缺少需要的東西。這些工具都沒有試過。
- **替你執行容器的平台**（Cloud Run、AWS Fargate、Azure Container Apps、Railway、Render 之類）通常不讓容器關掉 seccomp 和 AppArmor，也拿不到 `/dev/net/tun`，有些還沒有持久的磁碟：在那裡沙箱無法運作，只剩完全存取能用，容器是唯一的邊界。Harness Relay 沒有在其中任何一個試過，也不是為它們設計的：請用虛擬機器。

## 電腦工具

[電腦](user-guide.zh-TW.md#對話的電腦cua)是 agent 和你一起使用的 Linux 桌面。在容器外，Harness Relay 用機器自己的 Docker 替每個工作目錄建立一台，而容器裡沒有 Docker（[有哪些不同](#有哪些不同)）。所以在 Docker 裡改由 Compose 在它旁邊執行一台桌面，所有對話共用：`compose.computer.yaml` 會加上它，用的是 Cua 自己的 Linux 桌面映像檔（`ghcr.io/trycua/linux:24.04`，以它的 digest 固定；下載約 1.4 GB），不 publish 任何連接埠。Harness Relay 在 Compose 的網路上連到它（`RELAY_COMPUTER=direct:computer:3211`），用一個你建立的權杖，兩邊都以 Compose secret 拿到它。

1. 建立權杖，只要一次，寫進 `.env`：

   ```bash
   echo "RELAY_COMPUTER_TOKEN=$(openssl rand -hex 32)" >> .env
   ```

2. 用兩個檔案啟動兩者（或在 `.env` 裡寫 `COMPOSE_FILE=compose.yaml:compose.computer.yaml`，這樣單純的 `docker compose` 就會用兩個檔案）：

   ```bash
   docker compose -f compose.yaml -f compose.computer.yaml up -d
   ```

3. Harness Relay 仍需要 Cua 的程式來操作桌面：在**設定 → App 連線 → 開發與瀏覽 → 電腦（Cua）**安裝它（離線映像檔已附帶），並在那裡選擇可以使用電腦的成員。

之後設定頁的電腦（Cua）那一列會寫著 **Harness Relay 旁邊的電腦**和它的位址，沒有要下載的桌面映像檔，也沒有每個資料夾各一台的電腦，**檢查連線**會告訴你它有沒有回應。在對話的電腦面板裡，按鈕是**連線**和**中斷連線**，不是開機和關機：Harness Relay 只連到它，絕不建立、暫停或刪除它；它跟著 Harness Relay 由 Compose 啟動和停止。和每個資料夾各一台的電腦不同的地方：

- **所有對話共用它**，不管工作目錄是哪裡：它的檔案、裝在上面的程式、在上面登入的帳號，以及由誰操作（你在一個對話裡接手，所有對話的 agent 都會等）。
- **沒有 Cua 檢視器**：對話的面板顯示它，也接收你的點擊和按鍵；Cua 自己的檢視器不能開啟它。
- **它的檔案**存在它的容器裡：新的容器（`docker compose -f compose.yaml -f compose.computer.yaml up -d --force-recreate computer`，或較新的映像檔）是空的。想留的東西，先請成員複製到工作目錄（`computer_download`）。
- **它的網路**：機器上的容器連得到的地方它都連得到，包括網際網路，給它的 Firefox 用。在 Compose 的網路上，它也連得到 Harness Relay 的連接埠，那個網路上的任何東西都一樣；伺服器仍只回應用它自己的名稱連來、已登入的瀏覽器。
- **它的權杖**：Harness Relay 從檔案（`RELAY_COMPUTER_TOKEN_FILE`，也就是 `/run/secrets/relay_computer_token` 這個 secret）讀出權杖，只交給 Cua 的程式，絕不放進 agent 指令會繼承的環境變數；權限低於完全存取時，沙箱不讓 agent 讀這個檔案。有完全存取的 agent 讀得到它，並能用它操作電腦，就跟它本來就能透過電腦工具操作一樣。
- **換一個權杖**：在 `.env` 裡用新的取代舊的，再重新建立兩個容器（`docker compose -f compose.yaml -f compose.computer.yaml up -d --force-recreate`）：它們只在建立時讀取權杖，而電腦的檔案會隨它的容器一起清掉。

## 沒有網際網路的機器

機器連不到網際網路，但在它的網路裡連得到你的模型伺服器（vLLM、Ollama、LM Studio、llama.cpp，或任何提供 OpenAI 相容 API 的伺服器）和 Docker registry 時：在連得到網際網路的機器上，以[離線映像檔](#docker-hub-上的映像檔)（語音輸入的檔案和 Cua）為基礎、加上 agent CLI 建置映像檔，推到 registry，再到那台機器上拉下來。執行之後就不再下載任何東西。

**在那裡能用的**：在你自己的模型伺服器上、不需要原廠任何服務的 CLI（[模型連線](user-guide.zh-TW.md#模型連線)）。

| CLI | 沒有網際網路時 | 模型伺服器要提供的 API |
| --- | --- | --- |
| OpenCode、Goose、Cline、OpenHands、Pi | 能用：它們本來就只用你的模型連線（OpenCode 跟在任何 Linux 上一樣，只能用完全存取：[開源 agent → OpenCode](open-agents.zh-TW.md#opencode)） | Chat Completions（`/v1/chat/completions`） |
| Claude Code | 能用，不需要登入 | Anthropic Messages（`/v1/messages`） |
| Codex | 能用，不需要登入 | Responses（`/v1/responses`） |
| Copilot | 能用：在你的模型上它離線執行，完全不連 GitHub | Chat Completions |
| Grok | 不能用：啟動時一定要它自己的登入 | |
| Cursor、Antigravity、Muse Code | 不能用：它們的模型只在自己的服務上執行 | |

vLLM、Ollama、LM Studio 和 llama.cpp 三種都提供。只提供 Chat Completions 的伺服器，能跑 Copilot 和開源 agent。

**1. 在連得到網際網路的機器上**（處理器要和沒有網際網路的那台一樣，x86_64 或 arm64），在這個 repository 你要用的那個正式版上（`latest-release`，或 `git checkout <version>`），把這些寫進 `.env`，`<version>` 換成那個正式版的版本，也就是它的 [tag 列表](https://hub.docker.com/r/agenticsystemlab/harness-relay/tags)列出的其中一個：

```bash
RELAY_BASE=agenticsystemlab/harness-relay:<version>-offline
RELAY_CLIS=all
RELAY_IMAGE=registry.example.internal/harness-relay:<version>
RELAY_UID=1000
RELAY_GID=1000
```

再建置映像檔並推上去（registry 要求登入的話，先 `docker login registry.example.internal`）：

```bash
docker compose build
docker compose push
```

- `RELAY_BASE`：那個正式版的 [Docker Hub 離線映像檔](#docker-hub-上的映像檔)，附有語音輸入的引擎、模型和語者分離，以及 Cua。建置只在它上面加上 CLI 和你的 id，其他什麼都不建置。`agenticsystemlab/harness-relay:<version>` 是沒有它們的同一個映像檔，小約 2.9 GB；寫 `offline` 則改成從 repository 建置離線映像檔。
- `RELAY_CLIS`：`all`，或 `claude codex copilot opencode goose cline openhands pi` 中的幾個，以空白或逗號分隔；`all` 讓映像檔多出約 2.7 GB（其中 0.8 GB 是附帶自己的 Python 的 OpenHands）。每個都跟從設定頁安裝時一樣，由基底映像檔自己的 Harness Relay 安裝那個正式版檢查過的版本，放在 `/opt/relay-clis`，在 `PATH` 上。它們對容器的使用者是唯讀的，不會自己更新：較新的版本跟著下一個映像檔來。Grok、Cursor、Antigravity 和 Muse Code 不能放進去（建置會停下並說明原因）。
- `RELAY_UID`、`RELAY_GID`：*沒有*網際網路那台機器上、擁有 workspace 的使用者的 id（在那裡執行 `id -u`、`id -g`），因為映像檔是用它們建置的（[啟動](#啟動)）。
- `RELAY_IMAGE`：映像檔在你的 registry 裡的名稱，每次建置用一個新的 tag，沒有網際網路的機器才能改回前一個。
- 沒有 registry 時：`docker save registry.example.internal/harness-relay:<version> | gzip > relay.tar.gz`，把檔案帶過去，在那裡執行 `docker load -i relay.tar.gz`。

要用[電腦工具](#電腦工具)的話，也把 Cua 的桌面映像檔帶過去（同一種處理器），用你 registry 裡的名稱，並把它和電腦的權杖寫進 `.env`（兩台機器都要）：

```bash
docker pull ghcr.io/trycua/linux:24.04@sha256:b5f4912eb32839b2bd86bb37dc8c601e06b6dac0e11888ce7882dae0cec18eed
docker tag ghcr.io/trycua/linux:24.04@sha256:b5f4912eb32839b2bd86bb37dc8c601e06b6dac0e11888ce7882dae0cec18eed registry.example.internal/cua-linux:24.04
docker push registry.example.internal/cua-linux:24.04
```

```bash
COMPOSE_FILE=compose.yaml:compose.computer.yaml
RELAY_COMPUTER_IMAGE=registry.example.internal/cua-linux:24.04
RELAY_COMPUTER_TOKEN=…   # openssl rand -hex 32
```

**2. 在沒有網際網路的機器上**，放一份這個 repository（需要的是 `compose.yaml`、`compose.computer.yaml` 和 `docker/`）和同一個 `.env`：

```bash
mkdir -p workspace
docker compose pull
docker compose up -d --no-build
docker compose logs relay
```

在那裡絕對不要加 `--build`：建置要下載映像檔和套件，沒有網際網路就會失敗。其餘和[啟動](#啟動)一樣：log 裡的登入連結；在 Ubuntu 23.10 以後要載入 AppArmor 設定檔（[容器裡的沙箱](#容器裡的沙箱)）。

**3. 在設定頁**，登入之後：

1. **設定 → 成員 → 模型連線 → 自訂端點 → ＋ 新增端點**：填容器連得到的模型伺服器位址，例如 `http://10.0.0.5:8000/v1`，按**載入模型**、勾選，再按**儲存**。`localhost` 是容器自己，不是那台機器：模型伺服器在同一台機器上時，在 `compose.override.yaml` 裡給容器加上 `host.docker.internal`，並讓伺服器聽在 `127.0.0.1` 以外的位址（Ollama 設 `OLLAMA_HOST=0.0.0.0`）：

   ```yaml
   services:
     relay:
       extra_hosts:
         - host.docker.internal:host-gateway
   ```

   再用 `http://host.docker.internal:11434/v1`（Ollama 的埠）。
2. 每位成員的模型，或每個 CLI 卡片上的預設模型，從模型選單的**你自己的端點**選。Claude Code、Codex 和 Copilot 用這些模型不需要登入，但它們的卡片仍會顯示尚未登入，所以[自動組隊](user-guide.zh-TW.md#自動組隊)不會用它們，只用開源 agent：請在你自己設定的團隊或範本裡把它們指派給成員。
3. **首席成員**（**設定 → 成員 → 首席成員**）：加入模型伺服器之後，Harness Relay 會選第一位能執行首席成員工作（都是唯讀）的就緒成員：Goose，用你伺服器的第一個模型（OpenCode 在 Linux 上只能用完全存取，Claude Code、Codex 和 Copilot 則算尚未登入）。想換的話，可以在那裡改成其他開源 agent 或你的其他模型。

**沒有網際網路時不能用的**：需要連到網際網路上某個服務的功能。分享（GitHub gist）、常用 App（郵件、行事曆、Drive、Slack、GitHub）、發布應用程式、瀏覽器工具開你網路以外的網站、agent 自己的網路搜尋、從設定頁安裝或更新 CLI，以及 npm 專案的[應用程式預覽](user-guide.zh-TW.md#預覽應用程式)（要下載套件）。在沒有語音輸入檔案的映像檔上，還有語音輸入的本機引擎和模型（要下載；用模型連線接你自己伺服器上的語音模型可以）。用離線映像檔的話，語音輸入和會議筆記（含語者分離）都能直接用，電腦工具也能搭配旁邊的桌面使用。

**更新**：在連得到網際網路的機器上，在新正式版的 repository 裡，把它的版本寫進 `RELAY_BASE` 和 `RELAY_IMAGE`，建置並推上去（`compose.computer.yaml` 改用較新的桌面映像檔時，也把它再帶過去一次）；在沒有網際網路的機器上把新的 `RELAY_IMAGE` 寫進去，再執行一次 `docker compose pull` 和 `docker compose up -d --no-build`。volume 和你的 workspace 都會留著。

## 容器裡的沙箱

權限低於完全存取時，agent 的指令會在 OS 沙箱裡執行，在 Linux 上是 bubblewrap（[各平台的 OS 沙箱](sandboxing.zh-TW.md#docker-與-dev-container)）。映像檔裡有它們需要的東西（bubblewrap、socat 和 ripgrep；Copilot 的還要 slirp4netns、iproute2 和 iptables），`compose.yaml` 也跟 [dev container](codespaces.zh-TW.md) 一樣，給容器 bubblewrap 需要的設定：`seccomp`、`apparmor` 和 `systempaths` 設為 unconfined（user namespace，以及新的 `/proc`），以及給 Copilot 網路用的 `/dev/net/tun`。少了它們，`bwrap` 會停在 *No permissions to create new namespace*，權限低於完全存取的每個指令都會失敗（不會在沙箱外執行）。

要在執行中的容器裡檢查 Harness Relay 自己的沙箱：

```bash
docker compose exec relay npx tsx scripts/sandbox-check.ts
```

**在 Ubuntu 23.10 以後**，AppArmor 不讓它沒有限制的程式照常建立 user namespace（`sysctl kernel.apparmor_restrict_unprivileged_userns` 是 `1`），而 `apparmor=unconfined` 讓容器裡的程式正是沒有限制的：在那裡檢查會失敗，顯示 *bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted*。請給容器一個自己的 AppArmor 設定檔 [`docker/harness-relay.apparmor`](../docker/harness-relay.apparmor)：和 `compose.yaml` 給的一樣不受限制，但允許建立 user namespace，而且只用在這個容器。在機器上（不是容器裡）載入它（重新開機後仍然載入），寫進 `.env`，再重新啟動容器：

```bash
sudo install -m 644 docker/harness-relay.apparmor /etc/apparmor.d/harness-relay
sudo apparmor_parser -r /etc/apparmor.d/harness-relay
echo 'RELAY_APPARMOR=harness-relay' >> .env
docker compose up -d
```

映像檔把 bubblewrap 放在 `/usr/local/bin/bwrap`（`/usr/bin/bwrap` 是指向它的連結），因為 AppArmor 是用程式執行時的路徑比對：機器為它自己的 `/usr/bin/bwrap` 準備的設定檔，也會套到容器裡的 `/usr/bin/bwrap`。較新的 Ubuntu 版本內建一個（`bwrap-userns-restrict`，GitHub 的 Ubuntu 26.04 runner 上有載入），它讓 bwrap 啟動的程式沒有任何 capability，所以 Harness Relay 的沙箱在 bubblewrap 的 namespace 裡再建的那一個會被拒絕（*apply-seccomp: … nested userns is capability-restricted*），不論容器的設定檔怎麼寫；[各平台的 OS 沙箱 → 在 Linux 上](sandboxing.zh-TW.md#在-linux-上)給的 `/usr/bin/bwrap` 設定檔也碰不到容器。為了容器，這兩者都不用改。

改成對所有程式解除限制（`sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`，直到下次重新開機）的做法，沒有用這個映像檔試過。

**不想放寬容器？**在 `compose.override.yaml` 裡換掉這些設定（Compose 2.24.4 以後）：

```yaml
services:
  relay:
    security_opt: !override ['no-new-privileges=true']
    devices: !reset []
```

這樣沙箱都無法啟動，只有完全存取的對話能用：容器是 agent 和機器之間唯一的邊界。

## 安全性

- **只有你的瀏覽器**：連接埠在那台機器的 `127.0.0.1` 上，伺服器會檢查每個請求的 `Host` 和 `Origin`，只接受用一次性代碼登入的瀏覽器（[架構 → 安全性](architecture.zh-TW.md#安全性)）。
- **不是 root**：一切都以映像檔自己的使用者（`node`，用你的 id）執行，沒有 `sudo`，設了 `no-new-privileges`，映像檔裡 Harness Relay 自己的檔案（`/app`）屬於 root，它改不了。Claude Code 拒絕以 root 使用完全存取；容器被設成以 root 執行時，entrypoint 會提出警告。
- **容器設定的代價**：seccomp 和 AppArmor 設為 unconfined 後，容器裡的程式可以呼叫所有系統呼叫、建立 user namespace；這是 bubblewrap 需要的，但也讓 agent 的指令能碰到比 Docker 預設更多的 kernel 功能。容器不會拿到 Docker 預設以外的 capability，沒有 `privileged`，也沒有 Docker socket（agent 拿到它就等於拿到整台機器）。請在專門用來做這件事的機器上執行，不要用存著別人資料的機器。
- **完全存取**：有完全存取的 agent 能做容器使用者能做的任何事：讀寫你的 workspace、home volume 裡各 CLI 的登入、data volume 裡的資料庫和 `secrets.key`（因此也包括你存的 API key），以及連上網路。權限低於完全存取時，沙箱不讓 agent 碰資料資料夾和資料庫（[agent 不能讀寫的地方](sandboxing.zh-TW.md#agent-不能讀寫的地方)）。
- **你的資料**：data volume 裡有資料庫和替它的密鑰加密的金鑰；home volume 裡有各 CLI 的登入。任何能在那台機器上使用 Docker 的人（`docker` 群組等同 root）都讀得到兩者。
- **已知漏洞**：每個正式版都會用套件的最新版本重新建置映像檔。專案每天掃描發布的映像檔，為可修正的漏洞維護 issue，每個來源一個，也列在 repository 的 code scanning alert 裡（[開發者指南](developer-guide.zh-TW.md#持續整合ci)的安全性監看）；`docker compose pull`（或 `--build --pull`）會拿到較新正式版的映像檔。
- **旁邊的電腦**（[電腦工具](#電腦工具)）：它自己的容器，用 Docker 的預設選項加上 `no-new-privileges`，不 publish 連接埠，沒有 Docker socket；Harness Relay 只用它的權杖連到它，而權杖是一個檔案，權限低於完全存取時沙箱不讓 agent 讀，只讀進 Cua 自己程序的環境變數（[沙箱](sandboxing.zh-TW.md#對話的電腦)說明這還留下什麼）。

## 有哪些不同

- **沒有桌面 app**：沒有視窗、系統匣選單、登入時開啟、保持喚醒、**分享到手機（Tailscale）…**或自動更新；要[更新](#更新備份移除)就再建置一次，或拉下較新的映像檔。設定頁的版本卡片顯示 `source`，沒有 commit（映像檔裡沒有 `.git`）。
- **沒有選資料夾的對話框**：在新對話裡輸入工作目錄的路徑。
- **沒有系統管理員權限**：設定頁沒辦法在容器裡安裝系統套件。沙箱需要的東西映像檔裡已經有了；瀏覽器工具要用 `RELAY_PACKAGES=chromium` 建置，要編譯器（沒有預先編譯版本的原生 npm 或 pip 套件）或透過 SSH 使用 Git，就加上 `build-base` 和 `openssh-client`；映像檔不放它們，讓要持續修補的東西少一點。
- **容器裡沒有 Docker**：需要 Docker 引擎的功能在容器裡不能用，而且刻意不把 Docker socket 給它：npm 專案、`Dockerfile` 和 Compose 檔的[應用程式預覽](user-guide.zh-TW.md#預覽應用程式)（靜態網站的預覽可以用），以及每個資料夾各一台的[電腦](user-guide.zh-TW.md#對話的電腦cua)：改用[電腦工具](#電腦工具)在它旁邊執行一台。
- **Safari 裡的預覽**：Safari 不會在純 HTTP 的 `*.localhost` 上保留 secure cookie，而 Harness Relay 為此準備的替代做法只接受來自伺服器自己 loopback 的連線，經過 publish 的連接埠不算，所以預覽在 Safari 裡可能打不開（依程式碼判斷；沒有試過）。Chrome、Edge 和 Firefox 不受影響。
- **Copilot 和 Antigravity** 需要用別的方式登入（[加入成員](#加入成員)）。

## 更新、備份、移除

**更新**到最新的正式版：

```bash
git pull --ff-only
docker compose build --pull
docker compose up -d
```

每次發布都會把 `latest-release` 往前移。`--pull` 會拿建置所根據的最新映像檔：`RELAY_BASE` 寫的是 Docker Hub 的 `latest` 時就是它（寫的是版本的話，先換成新正式版的版本），否則是 Wolfi 和 Node.js 的映像檔，連同它們當時有的更新。直接執行 Docker Hub 映像檔的話：`docker compose pull`，再 `docker compose up -d --no-build`。用電腦工具時，除非 `.env` 裡的 `COMPOSE_FILE` 已寫了兩個檔案，每個指令都要加上 `-f compose.yaml -f compose.computer.yaml`。萬一 `git pull` 拒絕，`git fetch origin latest-release && git reset --hard FETCH_HEAD` 會直接採用那一版（你的 `.env` 和 `compose.override.yaml` 不在 git 裡，會留著）。volume 和你的 workspace 都會留著。正在工作的 agent 會隨舊容器停下，等新容器起來後繼續執行，跟伺服器任何一次重新啟動一樣（[架構 → 失敗的回合與停止的伺服器](architecture.zh-TW.md#失敗的回合與停止的伺服器)）。從設定頁安裝的 CLI 留在 data volume 裡：在它們的卡片上更新。

從 2026-12-11.1 之後的正式版起，映像檔改建置在 Wolfi（Chainguard 的精簡 Linux）上，並套用建置當時它所有的更新，不再是 Debian 12 完整版的 Node.js 映像檔，掃描工具在那裡找到數百個已知漏洞。你的對話、登入和設定頁安裝的 CLI 都在 volume 裡，會留著；改變的是：

- **你的套件是 Wolfi 的**，用 apk 安裝：`RELAY_PACKAGES` 用 Wolfi 的名稱，大多和 Debian 一樣（`openssh-client`、`git-lfs`），但不一定（`build-essential` 是 `build-base`）。以前的名稱 `RELAY_APT_PACKAGES` 仍然有效，同樣用 Wolfi 的名稱。
- **`chromium` 是瀏覽器工具自己的 Chromium**：端對端測試所用版本（158）的 Chrome for Testing，而不是發行版的套件（Debian 的是 156，Wolfi 的是 149），和以前一樣在 `/usr/bin/chromium`，瀏覽器工具和 agent 的指令都用它，並附上中文、日文、韓文與 emoji 的字型，Debian 的套件沒有（只有 DejaVu）。
- **附帶的東西變少了**：完整版有的編譯器（gcc、make）、ssh、wget、`file`、`patch`、gpg、Mercurial、Subversion、ImageMagick、`pkg-config` 和函式庫的標頭檔都沒有了。如果你的 agent 會用到，更新時把它們加回來，例如在 `.env` 寫 `RELAY_PACKAGES="build-base openssh-client wget file patch gnupg"`，再 `docker compose up -d --build`。
- **Python 是 3.13**（以前是 3.11）：用舊版建立的虛擬環境（在你的 workspace 或 home volume 裡）要重新建立；在 home volume 裡用 `npm install -g` 或 `pip install --user` 安裝、會載入完整版有的函式庫的程式，可能要把那個函式庫加進來，或重新安裝。

**備份**兩個 volume（先停下它，讓資料庫不在寫入中）：

```bash
docker compose stop
docker run --rm -v harness-relay_data:/data -v harness-relay_home:/home/node -v "$PWD":/backup debian:bookworm-slim \
  tar czf /backup/relay-backup.tgz /data /home/node
docker compose start
```

這個封存檔裡有 `secrets.key` 和它能解開的資料庫，以及各 CLI 的登入：請像那台機器一樣保密。

**移除**：`docker compose down` 會停止並移除容器，保留 volume；`docker compose down -v` 連 volume 一起刪除（對話、key 和登入）。兩種做法都會留下你的 workspace 資料夾。`docker image rm harness-relay:local` 移除映像檔（`docker image rm agenticsystemlab/harness-relay:latest` 移除 Docker Hub 的，`:offline` 是它的離線映像檔）。用電腦工具時，`docker compose -f compose.yaml -f compose.computer.yaml down` 也會移除電腦的容器和裡面的一切。

## 測試過什麼

建置在 Wolfi 上的映像檔，2026 年 12 月 12 日，在 macOS（arm64）的 OrbStack（Docker Engine 29.8、Compose 5.5）上：

- 用 `RELAY_PACKAGES=chromium` 建置，`node scripts/docker/check.ts` 的 23 項全部通過：下面映像檔自己的檢查、Copilot 沙箱的 `iptables` 用 nf_tables 後端、`/usr/bin/chromium` 是 Chrome for Testing 158.0.8127.18，以及瀏覽器工具以容器的使用者、讓 Chromium 跑在它自己的沙箱裡，開啟它自己的網頁、點一個連結、截一張圖，並透過它們的代理開啟 `https://example.com`。容器裡 Harness Relay 自己的沙箱檢查 79 項全部通過。映像檔不含瀏覽器是 869 MB，含瀏覽器是 1.6 GB。
- Trivy 在 Wolfi 的套件裡（包括瀏覽器的函式庫）找不到任何已知漏洞；在 npm 自己附帶的套件（`tar`、`glob`、`minimatch`）裡找到 22 個 High 與 6 個 Medium，只有它們的新主版本修好了，而目前還沒有任何 npm 版本採用（npm 12.2.3 附帶的也是同樣的版本）。（2026-12-11.1 的 Debian 映像檔：22 個 Critical 與 775 個 High。）
- 從設定頁，十二個 CLI 都從各自的卡片安裝成功。在網路上另一台機器的模型伺服器上（Ollama 的 Gemma 4 26B），能用模型連線執行的八個（Claude Code、Codex、Copilot、OpenCode、Goose、Cline、OpenHands、Pi）都回答了問題，並且在「編輯」權限下，各自在它的沙箱裡寫了一個檔案、執行了一個指令；Grok 沒有它自己的 xAI 登入就不會啟動。Copilot 的 `iptables` 改用 nf_tables 後端之前，它的沙箱拒絕每個指令，現在映像檔就是這樣設定的。
- 語音輸入的引擎和它的 `small` 模型從設定頁安裝，6 秒內轉寫完一段錄音。
- Cua 0.31.7 從設定頁安裝；旁邊有電腦時（`compose.computer.yaml`），一個對話 2 秒內連上它、拿到它的畫面，並把一個檔案傳進去再拿回來。

下面幾項是映像檔改用 Wolfi 之前、在 Debian 上測試的。

2026 年 12 月 10 日，在 Linux（x86_64，kernel 6.18）上，Docker Engine 29.9、Compose 5.7：

- `node scripts/docker/check.ts` 通過所有檢查：映像檔能建置並啟動為 healthy，在 `127.0.0.1` 和 publish 的連接埠上印出登入連結，用它的代碼讓瀏覽器登入，拒絕送到其他名稱的請求，`npm run login` 印出的連結沒有 `npm run dev` 的那一行，以指定的 id 而非 root 執行，改不了 `/app`，也沒有 `NODE_ENV`，以擁有者身分寫入 workspace，重新啟動後仍保持登入，在一秒內乾淨地停止，而且在寫不了資料資料夾時說明怎麼修。
- 用登入連結在 Chromium 打開對話，已登入。
- 容器裡的 `scripts/sandbox-check.ts`，照 `scripts/docker/check.ts` 的方式在 `/workspace` 執行，通過 78 項中的 72 項，並把 agent 的記憶體列在略過的項目中：那台機器的核心沒有 Yama，所以不論在不在沙箱中，指令都讀得到它的 agent 的記憶體（[沙箱 → 沙箱管不到的事](sandboxing.zh-TW.md#沙箱管不到的事)）。另外六項中，兩項在那台機器上不用 Docker 時一樣失敗，因為它只能透過一個代理連上網際網路，而檢查不認得那個代理的憑證；四項需要直接連上網際網路，而那台機器的容器沒有這種連線。改在容器自己的 `/tmp`（overlay 檔案系統）執行時，最慢的專案祕密情境會超過它的 20 秒上限（兩次分別是 20.4 與 22.1 秒；在 `/workspace` 是 3.3 秒）。
- 沒有那些容器設定時，`bwrap` 停在 *No permissions to create new namespace*。
- 用 `RELAY_APT_PACKAGES=chromium` 建置後，瀏覽器工具自己會啟動真正瀏覽器的測試（`test/browser.test.ts`，共 21 項）在容器裡、以容器的使用者、用 `compose.yaml` 的設定全部通過，Chromium 跑在它自己的沙箱裡。

給沒有網際網路的機器用的映像檔，2026 年 12 月 11 日，在 macOS（arm64）的 OrbStack（Docker Engine 29.8、Compose 5.5）上：

- 用 `RELAY_CLIS=all` 建置：八個 CLI 都是這個版本檢查過的版本，在建置中約花四分鐘（Goose 和 OpenHands 的下載最久），映像檔 4.3 GB。在裡面，每個 CLI 都能以容器的使用者回答 `--version`，而這個使用者不能寫入 `/opt/relay-clis`。
- `node scripts/docker/check.ts --offline` 的 29 項全部通過：上面映像檔自己的檢查，接著在一個連不到其他地方的 Compose 網路上：連不到 npm 的 registry 和直接的 IP 位址、連得到旁邊的腳本模型、`PATH` 上有八個 CLI、把那個模型加為端點、自動選 Goose 當首席成員，以及八個 CLI 都在那個模型上 6 秒內回答一輪，唯讀（OpenCode 用完全存取），其他開源 agent 在 Harness Relay 自己的沙箱裡。
- 把那個模型換成轉送到網路上另一台機器的真實 OpenAI 相容伺服器（Qwen4 35B-A3B），容器仍連不到網際網路：自動選的首席成員 Goose 為一個問題設計了三人團隊，他們也在那台伺服器上回答了。
- `docker compose push` 到同一台機器上的 registry，接著刪掉映像檔，再 `docker compose pull` 與 `docker compose up -d --no-build`：它健康地啟動，附帶它的 CLI，並印出登入連結。（只用 `up --no-build` 也會拉取缺少的映像檔。）

在 GitHub 的 Ubuntu 26.04 runner 上（x86_64，2026 年 11 月 29 日的映像檔），[Docker workflow](../.github/workflows/docker.yml) 每次改到映像檔的組成都會建置映像檔並執行同樣的檢查。在那裡，`kernel.apparmor_restrict_unprivileged_userns` 是 `1`，Ubuntu 自己給 `/usr/bin/bwrap` 的設定檔也有載入：用 `apparmor=unconfined` 時沙箱起不來（*Failed RTM_NEWADDR*）；用 `RELAY_APPARMOR=harness-relay` 時起得來，AppArmor 像重新開機那樣重新載入設定檔之後也一樣，`scripts/docker/check.ts` 的 17 項全部通過，其中沙箱檢查的 80 項也全過（agent 的記憶體在那裡被 Yama 拒絕）。在映像檔把 bubblewrap 放到 `/usr/local/bin` 之前，那裡的沙箱不論用容器的設定檔或解除限制都起不來（*nested userns is capability-restricted*），只有換掉 Ubuntu 的設定檔才行。

給沒有網際網路的機器用的映像檔，2026 年 12 月 11 日在那個 runner 與 GitHub 的 Arm runner 上（Ubuntu 24.04，arm64，2026 年 12 月 7 日的映像檔，那裡的 `kernel.apparmor_restrict_unprivileged_userns` 也是 `1`）：workflow 的第二個 job 以離線映像檔為基礎、用 `RELAY_CLIS=all` 建置它，八個 CLI 在建置中花 40 到 50 秒，再用 `compose.computer.yaml` 執行，`scripts/docker/check.ts --offline` 的 40 項在兩邊都全部通過（用 `RELAY_APPARMOR=harness-relay`）：

- 上面那 29 項，自動選 Goose 當首席成員，開源 agent 的各輪在 Harness Relay 自己的沙箱裡；
- 語音輸入的引擎、三個模型和語者分離都是隨附的，用它們轉寫了一段錄音（x86_64 上 5 到 10 秒、arm64 上 26 到 27 秒），拒絕安裝，Cua 0.31.7 是設定頁會安裝的版本，這些資料夾對容器的使用者是唯讀的；
- 2 秒內連上旁邊的 Cua 桌面（`ghcr.io/trycua/linux`），它的畫面出現在對話的面板上，用 Cua 的 `sb cp` 把一個檔案傳進去再原樣拿回來，它的權杖照 `.env` 的方式由 env 檔給，不在任何程序的指令列上，除了 `cua` 的程序以外也不在任何環境變數裡（agent 回答時也查看了它們的程序；沙箱的 seccomp 輔助程式在啟動它包住的指令之前把自己設成讀不到，只列出名稱、不讀）。

它們第一次執行時，發現語音輸入引擎所在的資料夾屬於使用者 1001（壓縮檔裡就是這樣），而那正是 runner 的使用者，也就是容器的使用者（`RELAY_UID`）：它可以寫入那些資料夾。映像檔現在會先把它們和 CLI 的資料夾交給 root，再設成唯讀。這個 job 在同樣的改動、每次推送到 `main` 與手動時執行。

發佈的 job 也在同樣的改動時在那裡演練，每種映像檔在自己的 runner 上、旁邊放一個 registry：建置、檢查、依 digest 推送、組成 GitHub 最新正式版的 tag、再發佈一次而那個 tag 一個位元組都沒變，接著把它的移動 tag（`latest`、`offline`）指向它，另一種的因為還沒發佈而留在原處。2026 年 12 月 11 日都通過了。

離線映像檔，2026 年 12 月 11 日在 Linux（arm64，kernel 7.0）上，Docker Engine 29.6 與 Compose 5.2：

- `offline` 階段花 13 分鐘建置完成，大部分時間是語者分離 30 MB 的引擎在那裡從 GitHub 下載得很慢；它讓映像檔多出 2.9 GB。語音輸入的 arm64 引擎、三個模型、語者分離和 Cua 0.31.7 都照設定頁的方式安裝。
- `node scripts/docker/publish.ts smoke <映像檔> --flavor offline` 的檢查全部通過：healthy、登入連結、Node 自己的 id、`/app` 唯讀、沒有 CLI、沒有 `NODE_ENV`，以及語音輸入的引擎、三個模型和語者分離都是隨附的，4 秒內用它們轉寫了一段錄音，拒絕安裝，Cua 0.31.7 在 `/usr/local/bin/cua`，這些資料夾對容器的使用者是唯讀的。

沒有試過：Docker Desktop（macOS 和 Windows 的）、雲端業者的機器、容器裡各 agent CLI 自己的沙箱（離線檢查的各輪不執行指令）、在那裡登入每個 CLI，在 GitHub 的 runner 以外接上 Harness Relay 旁邊的電腦（上面那台 arm64 的機器從 GitHub 的 registry 下載不了它 3.3 GB 的映像檔），以及真的發佈到 Docker Hub，這要等這些映像檔之後的第一個正式版。
