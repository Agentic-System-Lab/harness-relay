[English](user-guide.md) | **繁體中文**

# 使用者說明

這份說明介紹如何安裝 Harness Relay、登入各個 agent（或替開源 agent 設定模型來源）、開始對話（首席成員會從你的範本出發，為每個問題組隊），以及跟團隊對話。

## 1. 安裝與啟動

需要 Node.js 24.11 以上（Node 24 LTS），以及至少一個 agent CLI：`claude`（Anthropic Claude Code）、`codex`（OpenAI Codex）、`grok`（xAI Grok）、`agy`（Google Antigravity）、`copilot`（GitHub Copilot）、`muse`（Meta Muse Code），或五個開源 agent 之一（`opencode`、`goose`、`cline`、`openhands`、`pi`）。各自去哪裡取得、Harness Relay 以哪些版本驗證過，見下方的[安裝 agent 的 CLI](#安裝-agent-的-cli)。編輯與平行模式還需要 [Git](https://git-scm.com/downloads)，Harness Relay 用它做快照與 worktree。

```bash
npm install
npm run build
npm start
```

手邊沒有能安裝它的電腦？可以[在 GitHub Codespaces 試用](codespaces.zh-TW.md)：GitHub 雲端上一台屬於你的 Linux 機器，已經裝好六個非開源的 agent 並啟動 Harness Relay。

**在伺服器或雲端機器上，用 Docker。** 在 repository 裡執行 `docker compose up -d --build`，會建置一個含有伺服器、建置好的介面與 Linux 沙箱需要的東西的映像檔，並以它自己的使用者執行，資料存在 Docker volume 裡，連接埠只開在機器的 `127.0.0.1`；不需要 Node.js。成員在那裡的設定頁安裝。怎麼做，以及跟 `npm start` 和桌面 app 有哪些不同：[用 Docker 執行](docker.zh-TW.md)。

**在 Windows 上，請用 WSL2。** 在原生 Windows 上，Claude Code 與開源 agent 都沒有沙箱：請改在 WSL2 裡執行 Harness Relay（試過 Ubuntu 24.04）。[桌面 app](#桌面-app) 預設就會替你這樣做（[它的伺服器在 WSL2 中執行](#它的伺服器在-wsl2-中執行windows)）。從原始碼執行時，照上面的步驟在 WSL 裡安裝 Node.js、git 與 Harness Relay，再用 Windows 上的瀏覽器打開登入連結：WSL 會把 `127.0.0.1` 與 `localhost` 轉過去。在 WSL 裡，Harness Relay 執行的是 Linux 版的 CLI，設定頁會把它們裝在 WSL 裡，沙箱也和在 Linux 上一樣設定（[安裝沙箱需要的元件](#安裝沙箱需要的元件)）；你裝在 Windows 上的 CLI 不會被拿來用。詳情見[各平台的作業系統沙箱 → 在 WSL2 上](sandboxing.zh-TW.md#在-wsl2-上)。

打開 `npm start` 在終端機印出的登入連結（`http://127.0.0.1:8787/#code=…`）：Harness Relay 只接受登入過的瀏覽器，所以你電腦上的其他程式，包括 agent 執行的程式碼，都無法操作它。這個連結只能用一次，一小時內有效；之後要讓另一個瀏覽器登入，請執行 `npm run login`，或使用「**設定 → 通知 → 在其他裝置打開 → 讓另一個裝置登入**」。如要查看或登出瀏覽器，請到「**設定 → 進階 → 已登入的瀏覽器**」。還沒登入的瀏覽器會顯示「**在這台裝置繼續**」和怎麼取得連結：把連結（或它的代碼）貼進「**貼上連結或代碼**」，按「**繼續**」。連結已經用過或過期時會這樣說明，並告訴你怎麼取得新的；連不上 Harness Relay 時則說明連不上。`git pull` 之後，請重新執行 `npm install` 和 `npm run build`，再執行 `npm start`。（要開發 Harness Relay 本身，改用 `npm run dev` 並打開 <http://localhost:5173>；詳見[開發者說明](developer-guide.zh-TW.md)。）

側邊欄底部的圓點代表各 agent 的狀態：綠色＝可以使用、橘色＝尚未登入（開源 agent 則是還沒有模型來源）、紅色＝找不到 CLI。開源 agent 要等它的 CLI 安裝好才會出現圓點。這些圓點排成一行，後面是可用的數目（*4/11 可用*）；把滑鼠移到圓點上可以看到它的名稱與狀態，點它會打開那個 agent 的設定。圓點後面的虛線 **＋**（**加入成員**）會打開設定裡的成員清單，列出還不能用的成員和各自還缺什麼。旁邊的箭頭可以顯示名稱，再按一次就收起來；這個瀏覽器會記住你的選擇。

要用手機、平板或另一台電腦使用 Harness Relay，用 `tailscale serve` 把它分享到你的 tailnet，也可以加到手機主畫面：詳見[用手機連線（Tailscale）](remote-access.zh-TW.md)。在電腦上，Chrome 與 Edge 也能把它安裝成 App（網址列的安裝按鈕），macOS 的 Safari 則能把它加到 Dock（**檔案 → 加入 Dock**）。

### 安裝 agent 的 CLI

不需要全部都裝，任何組合都能用。把想用的裝好、放上 `PATH`，再到「**設定**」分別登入（[2. 分別登入各個 agent](#2-分別登入各個-agent設定)）；開源 agent 沒有登入流程，改在那裡設定[模型來源](#模型連線)。

要登入的六個：

- [Anthropic Claude Code](https://docs.claude.com/en/docs/claude-code)（`claude`；以 2.1.358 驗證過；需要 2.1.83 以上）
- [OpenAI Codex](https://github.com/openai/codex)（`codex`；以 0.180.0 驗證過；需要 0.133.0 以上）
- [xAI Grok](https://github.com/xai-org/grok-build)（`grok`；以 1.0.77 驗證過；需要 1.0.0 以上）
- [Google Antigravity](https://antigravity.google/download)（`agy`；在 macOS 與 Linux 上以 1.6.7 驗證過，Windows 上以 1.5.6 驗證過；需要 1.5.0 以上），用你的 Google 帳號或 Gemini API key 登入，而且只用 Google 自己的 Gemini 模型執行（見[登入](#登入)）
- [GitHub Copilot](https://github.com/features/copilot/cli)（`copilot`，npm `@github/copilot`；在 macOS 與 Linux 上以 1.0.129 驗證過，Windows 上以 1.0.109 驗證過；需要 1.0.103 以上），用你的 GitHub 帳號或 GitHub token 登入。在 Linux 上，完全存取以外它的沙箱需要 bubblewrap、slirp4netns，以及 unprivileged user namespace 與 network namespace（見[各平台的作業系統沙箱 → Linux](sandboxing.zh-TW.md#linux)）。
- [Meta Muse Code](https://dev.meta.ai/products/muse-code/)（`muse`；在 macOS 與 Linux 上以 1.5.1 驗證過，Windows 上以 1.4.18 驗證過；需要 1.4.18 以上），用你的 Meta 帳號或 Meta API key 登入

Muse Code 在 macOS 與 Linux 上用 `curl -fsSL https://dev.meta.ai/install.sh | bash` 安裝，在 Windows PowerShell 用 `irm https://dev.meta.ai/install.ps1 | iex`；它的安裝程式會透過你 shell 的設定檔把一個啟動器放上 `PATH`，啟動器會自己把 Muse 保持在最新版（在 Windows 上是 `muse.cmd`，Harness Relay 會啟動它指名的版本）。在 Windows 上，Muse Code 1.4.18 在 Harness Relay 裡完全存取以外的權限不執行任何指令，完成 Muse 自己的沙箱設定（`muse sandbox windows setup`）後也一樣：Harness Relay 驅動它的那個模式在那裡不用沙箱，所以它的指令會失敗，而不會在沙箱外執行；它的檔案工具能用，完全存取時也能執行指令。

五個開源 agent，以及 Harness Relay 驗證過的版本（其他版本在轉接器依賴的地方可能不同）：

| Agent | 安裝 | 驗證過的版本 | 至少需要 |
| --- | --- | --- | --- |
| [OpenCode](https://www.npmjs.com/package/opencode-ai)（`opencode`） | `npm install -g --allow-scripts=opencode-ai opencode-ai@1.19.6` | 1.19.6 | 1.4.8 |
| [Goose](https://formulae.brew.sh/formula/block-goose-cli)（`goose`） | `brew install block-goose-cli` | 1.64.0 | 1.38.0 |
| [Cline](https://www.npmjs.com/package/cline)（`cline`） | `npm install -g --allow-scripts=cline cline@3.0.77` | 3.0.77 | 3.0.0 |
| [OpenHands](https://pypi.org/project/openhands/)（`openhands`） | `uv tool install --with authlib==1.9.10 openhands==1.16.0`（需要 [uv](https://docs.astral.sh/uv/)） | 1.16.0 | 1.12.0 |
| [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)（`pi`） | `npm install -g @earendil-works/pi-coding-agent@1.12.0`（需要 Node.js 22.19 以上） | 1.12.0 | 1.0.4 |

#### 從設定頁安裝 CLI

也可以在「**設定**」裡，從每個 CLI 自己的卡片分別安裝它。Harness Relay 找不到某個 CLI 時，它的卡片會顯示「**安裝 <CLI>**」按鈕，以及會裝進哪個資料夾。按一下就會在背景把它裝進那個專屬的資料夾 `data/clis/<cli>`（在[桌面 app](#桌面-app) 裡是它資料夾中的 `clis/`），一邊安裝一邊顯示安裝程式的輸出（最前面是它執行的指令）（可以「**取消安裝**」），確認程式能執行，再把這個 CLI 的「**執行檔**」設成它。CLI 不會放到其他地方：不會放上你的 `PATH`，也不會改你 shell 的設定檔，所以這樣裝的 CLI 只給 Harness Relay 用（安裝程式若仍在你 `PATH` 上的資料夾放了指向它程式的連結，裝完就會拿掉；在 Windows 上，不論安裝程式對你使用者的 `PATH` 做了什麼，它跑完後都會還原成執行前的樣子，所以 Windows 上的安裝一次只跑一個）。npm 與 uv 下載的檔案也不會留在你自己的快取裡：每次安裝都把自己的快取放在那個資料夾，裝完就刪掉。之後卡片會顯示「**由 Harness Relay 安裝在 …**」與「**移除**」按鈕：移除會刪掉那個資料夾，並把執行檔設定改回安裝前的樣子；CLI 的登入、設定與對話紀錄都留在它自己的家目錄。用其他方式安裝的 CLI 不會出現移除按鈕。各 CLI 的安裝方式：

- 用 npm（隨 Node.js 一起安裝），以全域安裝的方式裝進那個資料夾（`npm install -g`），各裝 Harness Relay 測試過的版本：Claude Code（`@anthropic-ai/claude-code@2.1.358`）、Codex（`@openai/codex@0.180.0`）與 Copilot（`@github/copilot@1.0.129`），以及 OpenCode、Cline 與 Pi（下表的版本）。需要自家 `postinstall` 放置原生執行檔的套件（Claude Code、OpenCode 與 Cline）會明確加上 `--allow-scripts=<套件名稱>`，讓 npm 12+ 或嚴格的 npm 設定只執行該套件的腳本；其餘套件（Codex、Copilot 與 Pi）則加上 `--ignore-scripts`。`PATH` 上沒有 npm 時（[桌面 app](#桌面-app) 不需要 Node.js），Claude Code、Codex 與 Copilot 照樣能安裝：會先把適合你系統的 Node.js 26.15.0 官方版本放進那個資料夾，用 `curl` 從 nodejs.org 下載，和 Harness Relay 記下的檢查碼核對過，再用 `tar` 解開（只取出 Node 與它的 npm），然後由它的 npm 安裝 CLI。這份 Node 會留在資料夾裡，Codex 與 Copilot 的程式就是用它執行的（它們是 npm 連結的 Node 腳本），移除 CLI 時一起刪除；它不會被放上你的 `PATH`，agent 自己執行的指令也拿不到它。安裝前卡片會先說明。在 Linux 上，這個版本需要 libatomic，桌面系統通常都有，精簡的系統可能沒有（Debian 與 Ubuntu 的 `libatomic1`、Fedora 的 `libatomic`），下載則需要 curl，而 Ubuntu 桌面版沒有：在桌面 app 中，[安裝沙箱需要的元件](#安裝沙箱需要的元件)會把兩者都裝好。安裝時會先確認 Node 能執行，才讓 npm 在上面跑，不能執行時會說明原因。Node.js 沒有給使用 musl 的 Linux（Alpine）或 32 位元系統的官方版本，在那些系統上請自行安裝 Node.js。開源 agent 的 npm 安裝（OpenCode、Cline、Pi）仍然需要 `PATH` 上的 npm；Cline 與 Pi 也用那份 Node.js 執行，Harness Relay 自己的沙箱就是用它啟動它們。
- 用它官方的安裝腳本，以 `curl` 下載，並把那個資料夾當作它的家目錄執行，所以它在程式旁邊寫的東西（shell 設定檔、快取）也都留在裡面：Grok、Antigravity 與 Muse Code（最新版），以及 Goose（1.64.0）。在 macOS 與 Linux 上執行各自的 `bash` 腳本；在 Windows 上 Grok、Antigravity 與 Muse Code 執行它們的 PowerShell 安裝程式（`irm … | iex`），Goose 則在 Git for Windows 附的 bash（Git Bash）裡執行它的 `bash` 腳本，它本來就支援。
- 用 [uv](https://docs.astral.sh/uv/)（`uv tool install`），它替這個工具下載的 Python 也放在那個資料夾裡：OpenHands。在 Windows 上它用 x64 的 Python 3.12，在 Windows on Arm 上也一樣（在那裡以模擬方式執行），因為它的一些套件沒有給 Arm 的版本。你的 `PATH` 上沒有 uv 時，會先用 uv 自己的安裝程式把 uv 裝進那個資料夾，移除 OpenHands 時一起刪掉。

**更新。** 較新的 Harness Relay 會用較新版本的 CLI 測試。Harness Relay 安裝的那份比這個 Harness Relay 測試過的版本舊時（是先前的版本裝的），它的卡片會寫出這份的版本與測試過的版本，並提供「**更新到 v…**」，它在「**設定 → 成員**」的那一列也會寫「可更新到 v…」。更新會在同一個資料夾裝上那個版本：原本那份先移到旁邊（同一層的 `<cli>.moving`），直到新版能執行；安裝失敗或你取消時，原本那份會移回來，照舊使用，卡片也會說明更新的結果。CLI 的登入、設定與對話紀錄都照舊。和移除一樣，有 agent 在工作時會被拒絕：請等它們都結束。

**退回先前的版本。** 新版能執行後，被換下的那份會留在旁邊（`<cli>.previous`），新版有問題時可以退回去：卡片會寫出留著的是哪個版本，並提供「**退回 v…**」。會先問你，再立刻把那份放回來，不用下載，並刪除較新的那份；之後卡片和那位成員的那一列會再提供「**更新到 v…**」，想再用時就會裝回來。一次只留一份（每次更新都留下被換下的那份，取代先前留的），只留較早的版本，太舊而不能執行的不留；「**移除**」會連它一起刪掉。有 agent 在工作時，退回也會被拒絕。Grok、Antigravity 與 Muse Code 裝的是它們官方安裝程式給的最新版（它們的安裝程式不能指定版本），所以卡片上不會出現這種更新；你自己安裝的那份由你自己更新。

找不到安裝需要的程式（開源 agent 需要的、隨 Node.js 一起安裝的 npm；`curl`；解開 Node.js 下載檔用的 `tar`（在 Windows 上是 System32 裡的那個）；`bash`，或在 Windows 上的 Git for Windows bash 或 Windows PowerShell；在 macOS 與 Linux 上，解開 Goose 下載檔用的 `bzip2`，WSL 裡剛裝好的 Ubuntu 就沒有）時，卡片會說明缺了什麼。在 Windows 上缺少 Git Bash 時，卡片會提供「**安裝 Git**」。安裝失敗或取消都不會留下任何檔案；失敗的原因與輸出會留在卡片上，直到你再試一次。有 agent 在工作時不能移除，桌面 app 的更新也會等到沒有 CLI 正在安裝。會自行更新的 CLI（Claude Code、Muse Code 的啟動器、Grok）照它官方更新程式的方式更新，可能寫到那個更新程式會寫的地方；在 Windows 上，Grok 會到你自己的 `%LOCALAPPDATA%` 找它安裝程式下載的那份 Git，而不是到資料夾裡找，所以請讓你的 `PATH` 上有 Git for Windows 給它用。（設定頁顯示的版本是程式自己說的，所以自己更新到比測試過的版本還新的 CLI，不會被要求換回舊版。）[GitHub codespace](codespaces.zh-TW.md) 裡已經裝好六個非開源的 CLI；開源的那幾個在那裡也一樣從設定頁安裝。Node.js 不會替你裝到 `PATH` 上：從原始碼執行時你已經有了（`npm start` 就是用它跑的），[桌面 app](#桌面-app) 則從你登入 shell 的 `PATH` 找它；沒有的話，只有上面說的、放在 CLI 資料夾裡的那一份。

完全存取以外，它們在 Harness Relay 自己的沙箱中執行（[開源 agent → Harness Relay 的沙箱](open-agents.zh-TW.md#harness-relay-的沙箱)）。macOS 上不需要另外安裝（在[桌面 app](#桌面-app) 裡則需要 `PATH` 上有 Node.js 22.12 以上，或設定頁裝的那一份）；Linux 上請安裝 `bubblewrap`、`socat` 與 `ripgrep`（`sudo apt-get install bubblewrap socat ripgrep`），Ubuntu 23.10 以上還要加上[各平台的作業系統沙箱 → 在 Linux 上](sandboxing.zh-TW.md#在-linux-上)裡 `/usr/bin/bwrap` 的 AppArmor 設定檔。這些 Harness Relay 都能替你安裝：見[安裝沙箱需要的元件](#安裝沙箱需要的元件)。在原生 Windows 上它們只能以完全存取執行（要有沙箱請用 WSL2），Linux 上的 OpenCode 也一樣（Harness Relay 在那裡無法監看它的伺服器）。

#### 版本太舊的 CLI

Harness Relay 啟動 CLI 時不給它終端機，而太舊的 CLI 會把它不認得的子指令當成 prompt：例如 Codex 0.27 沒有 `app-server`，會改開它的終端畫面，並以「Device not configured (os error 6)」失敗；Claude Code 2.1.39 及更舊的版本則會把 `auth status` 送給模型。所以比上面列出的最低版本還舊的 CLI，除了 `--version` 之外 Harness Relay 什麼都不會啟動：側邊欄與它的卡片顯示**版本太舊**、它的版本與需要的版本，不會登入、查用量或執行它，在它上面的回合也會在啟動前就失敗，並說明需要哪個版本。

請在你安裝它的地方更新它（Homebrew、npm、它自己的更新程式），然後在設定頁按**重新檢查狀態**；或直接按它卡片上的**安裝 <CLI>**，在 Harness Relay 自己的資料夾另裝一份新版（[從設定頁安裝 CLI](#從設定頁安裝-cli)）：之後 Harness Relay 就用這一份，你自己安裝的那份維持原樣，在終端機照常使用，它的登入與設定也照舊。太舊的若正是 Harness Relay 自己安裝的那份，卡片上會有**更新**，它會在同一個資料夾裝上新版，新版能執行之前那份都留著（見[更新](#從設定頁安裝-cli)）。

在 macOS 上，Codex 0.47 到 0.130 一啟動就會被系統停止（它的簽章已不再被信任），連版本都說不出來：它的卡片會說明這件事，處理方式相同。

#### 安裝沙箱需要的元件

在完全存取以外，agent 執行的指令都在系統的沙箱裡跑；沙箱缺少需要的東西時，Harness Relay 不會讓指令在沙箱外執行，那些 agent 的指令就會直接失敗。所以 Harness Relay 會檢查這台電腦上沙箱需要的東西，能裝的就替你裝。有東西缺少時，按**新對話**會先跳出一個對話框，列出缺少的東西、哪些 agent 的沙箱需要，並強烈建議安裝：按**安裝（強烈建議）**就在那裡安裝，邊裝邊顯示輸出；按**先不要**會關掉它，這個瀏覽器之後不再詢問（按 Escape 或 × 則只關到下次開啟頁面）。**設定 → 進階 → 沙箱**一直列著同樣的清單，附**安裝**按鈕，什麼都不缺時也會說明。依系統，它涵蓋：

- **Linux**：沙箱要用的套件，用你的套件管理工具（apt、dnf、pacman 或 zypper）安裝：`bubblewrap`（Claude Code、Codex、Grok、Copilot 與開源 agent）、`socat`（Claude Code 與開源 agent）、`ripgrep`（開源 agent），以及 Copilot 的沙箱需要的 `slirp4netns`、`iproute2`、`iptables` 與 `util-linux`；在 Ubuntu 23.10 以上（預設不讓程式建立 user namespace），再加上讓 `/usr/bin/bwrap` 能建立它的 AppArmor 設定檔（`/etc/apparmor.d/harness-relay-bwrap`，就是 Claude Code 文件給的那份；你已經有一份時就不加）。Ubuntu 26.04 另有一份自己給 `/usr/bin/bwrap` 的設定檔（`bwrap-userns-restrict`），會讓 bubblewrap 啟動的程式建不了沙箱需要的 namespace：安裝時會把它關掉（在 `/etc/apparmor.d/disable` 放一個連結，重開機後也維持關閉），清單上會先說明。這些需要系統管理員權限，只問一次：以 root 執行、`sudo` 不需要密碼時用 `sudo`，或用 `pkexec`，由你的桌面環境跳出密碼視窗（視窗有它自己的取消）。這些方法都不行的地方（例如透過 SSH），清單會附上要在終端機執行的指令，以及**複製**按鈕。套件管理工具開始執行後，安裝就不能取消：中途停止可能讓它的資料庫需要修復。加了 AppArmor 設定檔後，Ubuntu 的那項限制就不再管 bubblewrap，對這台電腦的每個使用者都是，跟 Claude Code 文件說的一樣；在 Ubuntu 26.04 上，關掉它自己的設定檔之後，也和 Ubuntu 24.04 加了設定檔時一樣。
- **macOS 與 Linux 上的桌面 app**，登入 shell 的 `PATH` 上沒有 Node.js 22.12 以上時：給 Harness Relay 自己的沙箱（開源 agent 的）用的 Node.js 26.15.0 官方版本，跟[安裝 CLI](#從設定頁安裝-cli) 時一樣核對檢查碼，放進 app 資料夾裡的 `clis/sandbox-node`，不需要系統管理員權限。它用 curl 下載，在 Linux 上要有 libatomic 才能執行：缺少其中之一時（Ubuntu 桌面版預設沒有 curl），它會先跟套件一起安裝，再放進 Node.js。

這裡裝不了的東西（例如沒有系統管理員權限）不會擋住其他東西的安裝：裝完後，清單留下剩下的部分與它們的指令。
- **Windows**：沒有要裝的。Codex 與 Copilot 的沙箱不需要另外安裝，其他 CLI 在那裡沒有沙箱（見[各平台的作業系統沙箱](sandboxing.zh-TW.md#windows)）。在 WSL2 裡則和 Linux 一樣：WSL 裡剛裝好的 Ubuntu 24.04 沒有 bubblewrap、socat、ripgrep、slirp4netns 與 iptables，不需要 AppArmor 設定檔，而且 `sudo` 會要你的密碼，所以清單會列出要在 WSL 的終端機裡執行的指令（試過；[在 WSL2 上](sandboxing.zh-TW.md#在-wsl2-上)）。

安裝這些元件時，不會替所有程式解除 user namespace 的限制（`kernel.apparmor_restrict_unprivileged_userns=0`），那會削弱整個系統的保護：有了 AppArmor 設定檔，Copilot 的沙箱就不需要這樣做（以 Copilot 1.0.125 試過；[各平台的作業系統沙箱 → 在 Linux 上](sandboxing.zh-TW.md#在-linux-上)）。

有兩個功能用到時才需要多裝一點。[語音輸入](#語音輸入)開啟時會自動安裝：Apple Silicon Mac 會自動下載預編譯的 Metal 版引擎（Intel Mac 需要 [Homebrew](https://brew.sh)）；Linux 的預先編譯引擎需要 glibc 2.34 以上（Ubuntu 22.04、Debian 12 或更新）。把[對話分享](#分享對話)成連結需要 [GitHub CLI](https://cli.github.com)（`gh`）2.66.0 以上，可直接到 **設定 → 工具 → 常用 App → GitHub** 安裝並登入（或於分享對話框／終端機用 `gh auth login` 登入），附上檔案時還需要 `git`。

### 桌面 app

除了在終端機執行 `npm start`，也可以把 Harness Relay 安裝成桌面 app，支援 macOS（13 Ventura 以上，Apple Silicon）、Windows 10 以上（x64 或 Arm64），以及有桌面環境的 Linux（x64 或 Arm64）。它在背景執行同一個伺服器，並在它自己的視窗裡顯示已登入的對話，沒有網址列。關掉視窗後，伺服器會繼續執行，選單列或系統匣留著一個圖示，所以手機照常能用。跟 `npm start` 一樣，它需要 agent 的 CLI（可以[從設定頁安裝](#從設定頁安裝-cli)，Claude Code、Codex 與 Copilot 不需要 Node.js 也能裝），編輯與平行模式需要 Git，缺少時會提供安裝按鈕。但不需要 Node.js，只有開源 agent 在完全存取以外執行時例外：它們所在的 Harness Relay 自己的沙箱，需要登入 shell 的 `PATH` 上有 Node.js 22.12 以上，或[設定 → 進階 → 沙箱](#安裝沙箱需要的元件)裝進 app 資料夾的那一份（兩者都沒有的話，它們只能以完全存取執行）。

**安裝。** 從[網站](https://harnessrelay.app/zh-TW/)（提供最新的正式版本，不提供候選版本：版本結尾是 `-rc` 的，見[版本](#版本)）或 [Releases](https://github.com/Agentic-System-Lab/harness-relay/releases)（也有候選版本）下載你系統的安裝檔。安裝之後，app 會自己更新：正式版本只更新到下一個正式版本，候選版本則會更新到之後的候選版本或正式版本（見下方 **更新**）。

- **macOS**：`Harness-Relay-<版本>-mac-arm64.dmg`，給 Apple Silicon 的 Mac。打開後把 Harness Relay 拖到「應用程式」。Intel Mac 沒有 app：請在那裡從原始碼執行 Harness Relay（`npm start`，見[快速開始](../README.zh-TW.md#快速開始)）。2026-11-11 與它的候選版本的 Mac app 是兩種 Mac 通用的，它們的選單找不到之後的版本：請從網站重新下載一次新版。
- **Windows**：`Harness-Relay-<版本>-win-x64.exe`，Windows on Arm 用 `Harness-Relay-<版本>-win-arm64.exe`。只安裝給你的帳號，不需要系統管理員權限。Windows 11 on Arm 也能執行 x64 版（透過模擬），Windows 10 on Arm 則不行；Arm64 版在兩者上都是原生執行。
- **Linux**：`Harness-Relay-<版本>-linux-x86_64.AppImage`，64 位元 Arm（aarch64）用 `Harness-Relay-<版本>-linux-arm64.AppImage`。加上執行權限（`chmod +x`）後執行。

網站的下載按鈕會寫出你的系統；瀏覽器有提供處理器時也會分辨（Windows on Arm 上的 Chrome 與 Edge，以及 Linux on Arm 上的任何瀏覽器）。點[下載按鈕旁的安裝指南](https://harnessrelay.app/zh-TW/#start)即可查看各系統的安裝檔。[查看下載區畫面](media/home-download-zh-TW.webp)。

也可以在 clone 下來的資料夾執行 `npm install` 之後自己建置。建置所在系統的安裝檔會放在 `desktop/release/`；`npm run desktop` 則是不安裝、直接執行：

```bash
npm install --prefix desktop
npm run desktop:dist
```

有 Harness Relay 正從 `desktop/release/` 執行時，`npm run desktop:dist` 會拒絕開始，因為它會替換那些檔案：請先結束那一個，或用 `npm run desktop:dist -- --output <資料夾>` 建置到其他地方。打開新建置的 app 之前，也要先結束正在執行的 Harness Relay，否則 macOS 只會把正在執行的那一個帶到前面（同時只會有一個 Harness Relay 在執行）。之後可以用 `npx tsx desktop/scripts/check-package.ts` 像檢查正式版本一樣檢查剛建置的 app。

macOS 安裝檔已完成 Apple Developer ID 簽章與公證，可直接開啟。Windows 安裝檔是否已簽章，以該版本的 [GitHub Release](https://github.com/Agentic-System-Lab/harness-relay/releases) 為準；Linux 安裝檔目前則未為發佈簽章：

- **Windows**：Windows 安裝檔是否已簽章，以該版本的 GitHub Release 說明為準。未簽章的版本，或剛發佈、尚未累積足夠信譽的版本，都可能出現 SmartScreen（「Windows 已保護您的電腦」— 按 **其他資訊**，再按 **仍要執行**）或防毒軟體（如 McAfee）的啟發式警告。允許或加入排除前，可以先用下方指令驗證安裝檔的建置來源證明。
- **Linux**：在 Ubuntu 24.04 這類限制非特權 user namespace 的系統上，AppImage 可能一啟動就結束，並提到 *SUID sandbox helper*。請加上 `--no-sandbox` 啟動（`./Harness-Relay-….AppImage --no-sandbox`）；之後 **登入時自動啟動** 也會這樣啟動它。

想驗證下載到的安裝檔（macOS、Windows 或 Linux）確實來自這個儲存庫的發佈流程，可以用 [GitHub CLI](https://cli.github.com/) 執行 `gh attestation verify <安裝檔> --repo Agentic-System-Lab/harness-relay`。

**登入。** App 會向它的伺服器拿一個一次性的登入連結來打開對話，所以視窗不用輸入代碼就已登入；**在瀏覽器打開** 則在預設瀏覽器做同樣的事。這個連結不會印出，也不會寫進記錄檔，而且只在一分鐘內有效。視窗本身就是一個獨立的瀏覽器：它會列在 **設定 → 進階 → 已登入的瀏覽器** 裡，使用導覽與介面語言也是它自己的。要讓手機登入，在選單選 **分享到手機（Tailscale）…**，依[手機配對說明](remote-access.zh-TW.md#用桌面-app)安裝 Tailscale 並掃描登入碼。如果視窗出現登入頁（它的登入被撤銷，或登入連結沒有及時使用），從 app 的選單選 **打開 Harness Relay**：視窗會用新的連結重新登入。如果是瀏覽器出現登入頁，就選 **在瀏覽器打開**。視窗的登入資訊放在 app 資料夾裡的 `browser` 資料夾，權限低於完全存取的 agent 讀不到它（在 macOS 與 Linux 上，由它們的沙箱強制執行）。

**視窗。** 關掉視窗後，Harness Relay 會繼續在選單列或系統匣執行（macOS 上它的 Dock 圖示會消失，直到視窗再次打開）；選 **結束**（macOS 上是 ⌘Q）才會停止。連到其他網站的連結會在預設瀏覽器打開，從對話下載的檔案則透過一般的儲存對話框儲存。第一次使用語音輸入時會詢問麥克風權限；影片本身的全螢幕按鈕也能用。在 Windows 與 Linux 上，按 Alt 會顯示視窗的選單列，裡面也有 **結束**。

**選單。** App 的圖示是 Harness Relay 的三個圓點，在 macOS 的選單列，或 Windows 與 Linux 的系統匣。在 Windows 上，點一下圖示會打開對話，選單在右鍵。選單使用 app 視窗裡對話介面的語言，視窗的選單列與 app 的對話框也一樣：在視窗的 **設定 → 外觀 → 介面語言** 切換後，它們會立刻跟著換，下次啟動也一樣（視窗還沒打開過之前，它們跟著系統的語言；在其他瀏覽器例如手機選的語言不會改變它們）。選單有：

| 項目 | 作用 |
| --- | --- |
| 「執行中：<http://127.0.0.1:8787>」 | 伺服器的狀態：啟動中、執行中、停止中或已停止。 |
| **打開 Harness Relay** | 顯示對話視窗。再次打開 app（從 Dock、啟動台或「開始」選單）也一樣。 |
| **在瀏覽器打開** | 改用預設瀏覽器打開已登入的對話。 |
| **分享到手機（Tailscale）…** | 把伺服器分享到你的 tailnet，也就是[用手機連線](remote-access.zh-TW.md#用桌面-app)的第 1、2 步，並顯示手機要打開的網址。分享之後，**複製手機網址** 會複製它。 |
| **登入時自動啟動** | 登入電腦時啟動 app，但不打開視窗（新安裝預設開啟）。 |
| **執行時不讓電腦睡著** | App 執行時，電腦不會自己進入睡眠，手機才連得到（新安裝預設開啟）。MacBook 闔上蓋子還是會睡眠。 |
| **打開資料夾**、**查看記錄檔** | App 的資料夾（見下方）與伺服器的記錄檔。 |
| **重新啟動伺服器…**、**啟動伺服器** | 重新啟動伺服器（正在回覆的對話會中斷），或在它停止後再啟動。 |
| 「版本」 | App 的版本（見[版本](#版本)）。 |
| **更新到 2026-11-12…** | 有更新的版本時出現（正式版本只看正式版本；候選版本看正式版本與候選版本）：更新 app（見下方 **更新**）。更新進行中，這一項會顯示下載進度（選單開著時也會即時更新）；還有對話在回覆時，則顯示「更新已就緒，等回答結束後切換」。 |
| **立即切換到新版…** | 更新在等回覆結束時出現：詢問後立即切換，正在回覆的對話會被中斷。 |
| **在 WSL2 中執行（建議）** | 只在 Windows 上：伺服器在哪裡執行，在 WSL2 裡（新安裝預設開啟）或在 Windows 上。切換前會先詢問，再讓伺服器在那裡重新啟動（見下方[它的伺服器在 WSL2 中執行](#它的伺服器在-wsl2-中執行windows)）。 |
| **結束 Harness Relay** | 停止伺服器（它會先停止所有 agent），然後結束。 |

有些 Linux 桌面會隱藏系統匣圖示（例如沒有 AppIndicator 擴充套件的 GNOME）。在那裡，再次打開 app 會顯示視窗（或啟動已停止的伺服器），視窗的選單列（Alt）除了編輯、縮放與視窗之外，還有 **在瀏覽器打開** 與 **結束**。選單的其他項目（**分享到手機**、**登入時自動啟動**、**執行時不讓電腦睡著**、**重新啟動伺服器…**、記錄檔、資料夾與更新）在那裡都用不到：請安裝 AppIndicator 擴充套件，或改用終端機（`tailscale serve`，見[用手機連線](remote-access.zh-TW.md)）。

<a id="它的伺服器在-wsl2-中執行windows"></a>

**它的伺服器在 WSL2 中執行（Windows）。** 在 Windows 上只有 Codex 與 Copilot 有沙箱：Claude Code 與 Grok 的指令不在沙箱裡執行，Muse Code 的指令與開源 agent 只能在完全存取下執行（[各平台的作業系統沙箱](sandboxing.zh-TW.md#各平台)）。所以 app 預設讓它的伺服器在 WSL2 裡執行，在那裡 agent 和在 Linux 上一樣有它們的 Linux 沙箱（在 Linux 上，Antigravity 自 `agy` 1.6.2 起在支援 unprivileged user namespaces 時使用其終端機沙箱，否則改為詢問；OpenCode 只能用完全存取，Grok 的沙箱還沒在 WSL2 試過），[背景工作](#背景工作)也能用。它用一個自己的 WSL 發行版 `HarnessRelay`，第一次會先設定好（需要幾分鐘，會有通知告訴你）：Ubuntu 24.04（用 `wsl --install` 安裝，不論你預設的版本是什麼都裝成 WSL2）、沙箱需要的套件、Chromium 所需的系統函式庫與字型（讓設定頁的**安裝瀏覽器**與 Playwright 的 Chromium 免 root、免 Snap 就能執行）、一個自己的使用者，以及 Node.js 24（核對過檢查碼）；之後每週更新一次它的套件，每次啟動時，它在那裡設定的東西如果被改過，也會改回來。裡面的任何東西都無法啟動 Windows 的程式（那裡關掉了 WSL 的 interop）。它的磁碟在 `%LOCALAPPDATA%\Harness Relay\wsl`。在還沒有任何 WSL 發行版的電腦上，Windows 可能會在這段時間打開 WSL 自己的「Welcome to Windows Subsystem for Linux」視窗（在 GitHub 的 runner 上看到過）：關掉它即可。視窗、選單與更新仍然在 Windows 上；選單會顯示「在 WSL2 中執行」。

- **什麼時候。** 新安裝會在 WSL2 中執行，在那裡執行過之後就一直在那裡，即使 WSL2 有一次無法啟動、改在 Windows 上執行過也一樣。第一次設定因為可能會過去的原因（下載、套件鏡像站）沒有成功時，伺服器那一次在 Windows 上執行，app 會在接下來兩次啟動時再試 WSL2（**重新啟動伺服器** 會立刻再試）；在那之前開始的對話會留在 Windows 上的伺服器。伺服器已經在 Windows 上執行過（或設定了 `RELAY_DATA_DIR`）的 app 會繼續在那裡執行（對話也在那裡），直到你在選單打開 **在 WSL2 中執行**，或在 **設定 → 進階 → 沙箱**（或新對話的設定對話框）啟用；在選單關掉它，伺服器就回到 Windows 上執行。
- **需要什麼（與一鍵引導安裝）。** WSL 2.4.4 以上（`wsl --version`；用 `wsl --update` 更新），以及虛擬化：沒有巢狀虛擬化的虛擬機不行（例如 Apple silicon 上 Parallels 裡的 Windows 11 on Arm）。當系統尚未安裝 WSL、未開啟「虛擬機器平台」、WSL 低於 2.4.4 或 `HarnessRelay` 以 WSL1 執行時，**設定 → 進階 → 沙箱**、新對話的設定對話框與 app 的警告對話框都會提供引導按鈕（**安裝 WSL 並套用 WSL2**、**更新 WSL 並套用 WSL2** 或 **升級為 WSL2**）。安裝或更新 WSL 時會跳出 Windows 系統管理員權限（UAC）確認視窗，執行 `wsl --install --no-distribution` 或 `wsl --update`：更新完後會立刻自動套用 WSL2；全新安裝 WSL 後請重新啟動電腦，下次打開 Harness Relay 就會自動完成設定並切換到 WSL2（若已重新開機也可在設定頁按按鈕立即檢查並套用；若重開機後仍因虛擬化未開啟等原因失敗，會直接顯示真正原因而不會再要求重開機）。
- **一併複製原本 Windows 上的資料（選用）。** 首次切換到 WSL2、而且你在 Windows 上已有對話或設定（且 WSL2 裡尚未建立資料庫）時，Harness Relay 會讓你選擇一併把目前在 Windows 上的對話、專案、長期記憶、排程、工具設定與金鑰複製到 WSL2（在設定頁／新對話對話框預設勾選，系統匣選單的確認對話框也會提供）。資料夾路徑（`C:\…`）會自動轉成 `/mnt/c/…`，Windows 認證管理員裡的金鑰會以新的 `secrets.key` 加密寫入 WSL2 的資料庫，Windows 原本的資料夾不會被修改或刪除。原生 Windows 的工作樹（worktree）、CLI session 與 Windows 執行檔不會複製（如有尚未套用或分享的工作樹變更，請先在 Windows 上處理）。成員的 CLI 與帳號登入仍需在切換後到設定頁重新安裝與登入。只要 WSL2 裡已經有資料庫，切換就絕不會覆蓋它。你的 Windows 環境變數不會傳過去，只有 Harness Relay 自己的（`RELAY_…`）。
- **你的資料夾。** Windows 磁碟上的資料夾照常可用（`C:\Users\你\project` 在那裡是 `/mnt/c/Users/你/project`，沙箱在上面一樣守得住）；選擇資料夾的按鈕會打開 Windows 自己的對話框。你 Windows 上的 `AppData`（瀏覽器的設定檔、其他程式的登入、「啟動」資料夾）、文件資料夾裡 PowerShell 的資料夾（它啟動時會執行的設定檔），以及 app 在 Windows 上自己的資料夾，完全存取以外的 agent 都碰不到，就像任何系統上的瀏覽器資料夾一樣。**允許修改檔案** 會拒絕包含它們、或在它們裡面的資料夾，不論怎麼拼寫（Windows 不分大小寫，也認得短檔名，例如 `C:\Users\ANNSMI~1`）：你的 Windows 家目錄與文件資料夾都在其中，就像在任何地方拒絕家目錄一樣；請選它們裡面的專案資料夾。沙箱只依 Windows 的拼寫擋下對這些資料夾的讀取：換一種拼寫的指令仍然讀得到（能寫入的只有對話的資料夾）。請記得這一點，留意裡面放了什麼。git 在 WSL 自己的檔案系統裡比較快（在檔案總管是 `\\wsl.localhost\HarnessRelay\home\relay`）。
- **Windows 上的本機模型伺服器。** 在 Windows 上執行並監聽 `127.0.0.1` 或 `localhost` 的本機模型伺服器（例如 llama.cpp、Ollama、LM Studio、vLLM）與本機 HTTP MCP 伺服器，即使在 WSL2 預設的 NAT 網路模式下，也能直接使用原本設定的 `http://127.0.0.1:<port>` 網址，不需要修改 `.wslconfig` 或開啟 `networkingMode=mirrored`。當該埠在 WSL2 裡沒有監聽時，桌面 app 會自動將連線橋接到 Windows 本機（若服務本身跑在 WSL2 裡或已啟用 mirrored 模式，則直接連線不受影響）。
- **WSL2 裡的 Docker 與電腦（Cua）。** 因為 Harness Relay 跑在自己的 `HarnessRelay` WSL2 Linux 發行版裡，對話的電腦（Cua）與 app 預覽的 Docker 執行環境需要這個發行版裡的 Docker，而不是 Cua 的原生 Windows 虛擬機。在 **設定 → 工具 → 電腦（Cua）** 按 **在 WSL2 中安裝並啟動 Docker** 即可一鍵在 `HarnessRelay` 裡安裝並自動啟動 Ubuntu 的 Docker Engine（`docker.io`，不需要安裝 Docker Desktop 或 Windows 系統管理員權限；初次設定會短暫重新啟動伺服器讓 `relay` 使用者加入 `docker` 群組），也可以改在 Docker Desktop 開啟 `HarnessRelay` 的 WSL 整合。
- **還不支援的。** Harness Relay 的瀏覽器工具已可直接在**設定 → 工具 → 瀏覽器**按**安裝瀏覽器**下載驗證過的 Chromium（不需 root 或 Snap）；其他若設定頁顯示需要 `sudo` 的指令，則請在終端機用 `wsl -d HarnessRelay -u root -- <去掉 sudo 的指令>` 執行。設定頁的 **在其他裝置打開** 在那裡不會給手機網址：請用選單的 **分享到手機**。Windows on Arm 沒有試過。
- **移除它。** 解除安裝 app 不會移除發行版：`wsl --unregister HarnessRelay` 會刪除它，連同裡面的對話。

**跟 `npm start` 不同的地方：**

- **它有自己的資料夾。** App 把檔案放在 macOS 的 `~/Library/Application Support/Harness Relay`、Windows 的 `%APPDATA%\Harness Relay`、Linux 的 `~/.config/Harness Relay`：對話與設定在其中的 `data` 資料夾，app 自己的設定在 `desktop.json`。它不使用 clone 資料夾裡的 `data/`。要沿用原本的對話，先把兩者都結束，再把 clone 資料夾裡 `data/` 的內容複製到 app 的 `data` 資料夾，並在設定中重新輸入 API key 與 MCP 伺服器的祕密值（它們在金鑰儲存區裡另一個名稱下：見下一點）。或者在 shell 設定檔裡設定 `RELAY_DATA_DIR`，app 也會讀取。絕對不要讓兩者同時使用同一份資料。
- **它有自己的 API key。** 使用自己的資料夾時，app 把 API key 存在金鑰儲存區的 `harness-relay-desktop` 名下，跟 `npm start` 的（`harness-relay`）分開，所以在其中一邊儲存或移除 key，不會影響另一邊。設定了 `RELAY_DATA_DIR` 時，兩者共用資料，也都使用 `harness-relay`。
- **你的 shell 環境。** 在 macOS 與 Linux 上，app 會讀取登入 shell 設定好的環境（`~/.zshrc`、`~/.bashrc` 等檔案裡的 PATH、API key 與其他變數），所以會像終端機一樣找到 CLI。**重新啟動伺服器…** 與 **啟動伺服器** 時會再讀一次：安裝新的 CLI 或修改設定檔之後，選其中一個。在 Windows 上，app 在打開時從系統取得 PATH，並在 **重新啟動伺服器…** 與 **啟動伺服器** 時，從 Windows 重新讀取 PATH 與你的使用者變數。
- **一律使用 127.0.0.1、port 8787。** Shell 設定檔裡的 `PORT` 或 `HOST` 是給其他程式用的，app 不會採用。要改用其他 port，先結束 app，再修改它的 `desktop.json` 裡的 `"port"`（檔案不存在時就建立它：`{ "port": 8790 }`）。`npm start` 也使用 port 8787，所以除非其中一個改用其他 port，兩者不能同時執行（`npm run dev` 使用 8789，被佔用時改用下一個空的，絕不用 8787，所以能和 app 同時執行；和 `npm start` 同時執行則要在另一個 checkout，因為一個資料夾只能有一個伺服器）。如果 port 已被佔用（例如被用 `npm start` 啟動的 Harness Relay），app 會告訴你，並讓你再試一次。
- **上限、回合逾時與語音下載。** 影響團隊人數、首席成員自動組隊上限、專案規劃與任務協作上限（`RELAY_PROJECT_PLAN_MAX_THREADS`、`RELAY_PROJECT_ADJUSTMENT_LIMIT`、`RELAY_PROJECT_TASK_WAKES`、`RELAY_PROJECT_MAX_DEPENDS_ON`、`RELAY_PROJECT_MAX_CARDS`）、回合逾時、團隊檢查自動修正次數、CLI 帳號上限與[背景工作](#背景工作)的各項執行上限（`RELAY_MAX_TEAM_AGENTS`、`RELAY_MAX_AUTO_TEAM_AGENTS`、`RELAY_TURN_TIMEOUT_MIN`、`RELAY_CHECK_AUTO_FIXES`、`RELAY_MAX_ACCOUNTS`、`RELAY_JOBS_PER_CHAT`、`RELAY_JOBS_RUNNING`、`RELAY_JOB_MAX_HOURS`、`RELAY_JOB_WAKES_IN_A_ROW`），以及模型失敗的回合要重試、換模型幾次，與 Harness Relay 停止時中斷的執行要自動接續幾次的三項上限（`RELAY_TURN_RETRIES`、`RELAY_MODEL_SWITCHES`、`RELAY_RESTART_RESUMES`），還有 CLI 沒有動靜多久就重試它的回合、新的 session 照原文讀到多少對話這兩項上限（`RELAY_TURN_HEARTBEAT_MIN`、`RELAY_FRESH_HISTORY_MAX_CHARS`），以及自動化失敗的事件怎麼重送、等你回答多久就提醒、與自主執行的預設軟預算安全上限這五項上限（`RELAY_EVENT_RETRIES`、`RELAY_EVENT_RETRY_MIN`、`RELAY_PAUSE_REMINDER_HOURS`、`RELAY_AUTONOMOUS_BUDGET_USD`、`RELAY_AUTONOMOUS_BUDGET_TOKENS`），現在可以直接在 **設定 → 進階 → 執行上限與環境參數** 動態調整（分成五組，和工具庫的列一樣收合：**團隊與問答**、**專案**、**失敗與重新啟動**、**自動化**、**背景工作**，點一下展開；在設定裡搜尋一項上限的名稱或環境變數，會打開它所在的組）：儲存後立即生效、不需重啟伺服器，且優先於啟動時的環境變數，隨時可單項或全部還原。你仍然可以透過啟動環境變數設定它們，以及語音輸入的下載來源與存放資料夾（`RELAY_VOICE_MODEL_BASE_URL`、`RELAY_VOICE_ENGINE_BASE_URL`、`RELAY_VOICE_DIR`）；[開發者指南](developer-guide.zh-TW.md#環境變數)列出了它們的預設值與範圍。在 macOS 與 Linux 上，把它們 `export` 在 shell 設定檔裡（`~/.zprofile`、`~/.bashrc` 等）。在 Windows 上，請設成*使用者*變數：在 PowerShell 執行 `setx RELAY_MAX_TEAM_AGENTS 16`，或到 **系統內容 → 環境變數 → 使用者變數**；系統變數中，app 只會重新讀取 PATH。接著選 **重新啟動伺服器…**（進行中的回覆會停止）。在 Windows 上，刪掉的變數或系統變數，要結束 app 再重新打開才會生效。值不合法時伺服器不會啟動，app 的訊息會說明是哪一個。
- **預設資料夾**在新下載安裝的桌面 app 上預設為 `~/harnessrelay/chats`（Windows 上為 `C:\Users\你\harnessrelay\chats`，WSL2 對應 `/mnt/c/Users/你/harnessrelay/chats`），首次啟動會自動建立，讓**替我核准**與**允許修改檔案**一開始就能直接使用。既有已建立資料庫的安裝會維持原本預設（你的家目錄，直到你在設定中修改），而明確設定的 `RELAY_DEFAULT_CWD` 一律優先。允許修改檔案仍然不接受家目錄本身（agent 會在不詢問的情況下修改你的 shell 與工具設定）：編輯模式的對話請使用 `~/harnessrelay/chats` 或一個專案資料夾。
- **伺服器的記錄檔**在 macOS 是 `~/Library/Logs/Harness Relay/server.log`，在 Windows 與 Linux 是 app 資料夾裡的 `logs/server.log`。
- **macOS 可能會詢問** Harness Relay 能否存取「文件」或「桌面」等資料夾（agent 第一次在那裡工作時）、能否使用麥克風（第一次使用語音輸入時）、能否錄製系統聲音（會議筆記第一次擷取會議聲音時），以及更新後能否使用鑰匙圈裡它的金鑰。詢問的對象是這個 app，因為 agent 在它裡面執行。請選 **允許**（或 **永遠允許**）。
- **結束 app** 時會先停止所有 agent。強制結束 app（或 app 當機）時，正在回覆的 agent 可能會繼續執行，就像用 `kill -9` 停止 `npm start` 一樣。伺服器還在啟動時（例如在等鑰匙圈）結束 app，會立刻停止它：那時它還沒有執行任何 agent。

**更新。** App 啟動約 30 秒後，以及之後每小時，會向 GitHub（`api.github.com`）查詢它的版本，取版本最新的那一個。正式版本的 app 只取正式版本（`2026-11-11` 之後是 `2026-11-12`，絕不會是 `2026-11-12-rc`）；候選版本的 app 也取候選版本（`2026-11-12-rc.1` 之後可以是 `2026-11-13-rc`，也可以是 `2026-11-12`，更新到正式版本後就回到只取正式版本）。當那個版本比 app 新、並且有你系統的安裝檔時（在 Windows 與 Linux 上，是你執行的 app 所屬處理器的安裝檔），選單會出現 **更新到** 加上它的版本（例如 **更新到 2026-11-12…**），聊天介面也會提供：在 app 的視窗裡每個版本跳出一次對話框，寫出你目前的版本，並說明是否還有成員在工作（有的話會等他們做完再換上新版本）（按「稍後」就不再為那個版本跳出；用 Esc 或 × 關掉的，下次打開 app 時會再跳出；有其他對話框開著、或你正在打字或錄音時會先等），以及「設定 → 進階 → 版本」這張卡片，它也會顯示你目前的版本與上次檢查的時間。設定頁上方的「重新檢查狀態」會立刻再檢查一次 GitHub（最多每 5 分鐘一次）。GitHub 每小時只回答每個網路一定次數的這類查詢（60 次，同一個網路上所有的裝置和程式共用）：用完時，卡片會寫出 app 幾點會再檢查，它會在 GitHub 的限制結束幾秒後自己再查一次（GitHub 連續拒絕時一次比一次晚，最多一小時）；這不是你的 app 或網路出了問題。這段期間按「重新檢查狀態」還是會查，換到別的網路時就派得上用場。完全連不上 GitHub 時，卡片會改說連不上，app 會在下一次檢查時再試。不論哪一種，查詢失敗的原因都會寫進記錄檔（選單裡的「查看記錄檔」）。對話框裡的「團隊工作完就更新」或卡片裡的「更新」，和選單裡的效果一樣。不論你的版本之後出了幾個版本，它都只提供最新的那一個，一次更新到它。選了之後會先詢問；**查看變更內容**（對話框和卡片裡的「變更內容」也是）會打開 GitHub 上你的版本與新版本的比較頁，列出你的版本之後的每一個變更，不論中間出了幾個版本（每個正式版本自己的版本說明，會先用中英文說明每個變更是什麼、對你有什麼影響，而且只列出它前一個正式版本之後的變更）；自己建置的版本在 GitHub 上沒有對應的版本，打開的是該版本的頁面。接著 app 會下載安裝檔、用 GitHub 公布的 SHA-256 檢查碼檢查它，選單會顯示進度（選單開著時，大約每秒重新打開一次來顯示）。切換之前，它會等到沒有任何對話有 agent 在工作：正在回覆、正在組隊、在等你核准工具、正在修改隊伍、正在把對話分組、正在套用平行模式的回覆或建立分支，也會等從設定頁進行中的 CLI 安裝完成。在等你回答 agent 問題的對話不算：換成新版後，它一樣會等你回答。這段期間選單會顯示「更新已就緒，等回答結束後切換」，選 **立即切換到新版…** 則會在詢問後立即切換，並中斷正在回覆的對話。接著 app 會結束，再以新版重新打開：

- **macOS**：新的 app 會就地取代「應用程式」（或你放它的地方）裡的 app。這需要一個 app 能寫入的資料夾（系統管理員的「應用程式」資料夾即可），而且 app 不能直接從 `.dmg` 執行。如果 macOS 不讓 app 取代自己（可能會要求你允許 **App 管理**），會打開新版的 `.dmg`：把 Harness Relay 拖到「應用程式」、取代舊版即可。
- **Windows**：app 結束後，安裝檔會在背景安裝，並打開新版。
- **Linux**：新的 AppImage 會取代你執行的那一個。如果那一個是以版本命名的（下載時的名稱），新的會用它自己的版本命名，並刪除舊的；**登入時自動啟動** 也會跟著改。只有 AppImage 能自己更新。

切換之前，你執行的 app 都不會被改動：更新在等待時結束 app（或重新啟動伺服器、關機），會保留目前的版本，下次啟動時會刪掉更新下載的檔案（選單會再提供這次更新）。Windows on Arm 上的 x64 版會繼續更新成 x64 版；要改用 Arm64 版，請從網站或版本頁面安裝它。

Harness Relay 更新時開著的聊天頁面，會在一分鐘內（或你回到它的視窗時）自己重新載入，改用新版本的程式。

無法自己更新的 Harness Relay（用 `npm run desktop` 從原始碼執行的、放在不能寫入的資料夾裡的、安裝檔沒有檢查碼的）會說明原因，並改為提供該版本的頁面：照第一次的方式安裝新版即可。要關掉這些查詢，在 shell 設定檔（或 app 的環境）設定 `RELAY_UPDATES=off`。

**它把東西放在哪裡，以及解除安裝。** App 的資料夾在 macOS 是 `~/Library/Application Support/Harness Relay`，Windows 是 `%APPDATA%\Harness Relay`，Linux 是 `~/.config/Harness Relay`（有設定 `$XDG_CONFIG_HOME` 時是 `$XDG_CONFIG_HOME/Harness Relay`）。裡面有：`data`（對話與設定）、`browser`（視窗自己的瀏覽器資料，包括它的登入資訊）、`desktop.json`（app 的設定），在 Windows 與 Linux 上還有 `logs`。解除安裝的步驟：

1. 關掉 **登入時自動啟動**；如果分享過到手機，停止分享（`tailscale serve --https=443 off`，或 app 說它用的那個 HTTPS port：見[用手機連線](remote-access.zh-TW.md#安全性)），再結束 app。
2. 移除 app：把 Harness Relay 從「應用程式」拖到垃圾桶（macOS）；**設定 → 應用程式**（**已安裝的應用程式**，Windows 10 是 **應用程式與功能**）→ Harness Relay → **解除安裝**（Windows）；刪除 AppImage（Linux）。
3. 要連資料一起移除：刪除 app 的資料夾，在 macOS 上還有 `~/Library/Logs/Harness Relay`；在 Windows 上，`wsl --unregister HarnessRelay` 會刪除 app 的 WSL2 發行版，連同它的伺服器存在裡面的對話與 API key（存在那裡的資料庫裡），`%LOCALAPPDATA%\Harness Relay` 則是它磁碟所在的資料夾。API key 與 MCP 伺服器的祕密值在金鑰儲存區的 `harness-relay-desktop` 名下（macOS 的「鑰匙圈存取」、Windows 的認證管理員，或 Linux 的 keyring）：刪除這些項目。在 Linux 上，關掉 **登入時自動啟動** 後，`~/.config/autostart/harness-relay.desktop` 就會被刪除。對話建立檔案所在的 `~/harnessrelay/chats` 資料夾不會被移除，以保留你的工作檔案。

### 版本

版本就是發佈當天的日期（台灣時區）：`2026-11-10` 是正式版本，`2026-11-10-rc` 是候選版本，在正式版本之前先給大家試用：每個正式版本之前都有一個。同一天再發佈的修正會加上編號：`2026-11-10.1`、`2026-11-10-rc.2`。當天的正式版本發佈之後，當天的修正就是它的修正版，修正版也會先有自己的候選版本：先是 `2026-11-10.1-rc`、再來 `2026-11-10.1-rc.1`，然後才是 `2026-11-10.1`。選單會顯示 app 的版本，[Releases](https://github.com/Agentic-System-Lab/harness-relay/releases) 則把候選版本標成 pre-release。你自己建置的 app 會顯示建置的日期加上 `-dev` 與 commit，例如 `2026-11-10-dev (30f3d4f)`：當天或之後的任何版本（包括候選版本）都算比較新，會被提供為更新。

**更新退回前一版。** 每次更新切換到新版前，桌面 app 都會保留前一版程式（macOS 保留對調下來的 `.app`、Linux 保留前一份 AppImage、Windows 保留前一份已驗證的安裝檔，首次升級尚未快取時則於退回時下載並驗證該版官方簽章安裝檔），並於停止伺服器後為 `relay.db` 建立更新前快照（受沙箱保護、agent 無法讀取）。若新版遇到問題，你可以從 **設定 → 進階 → 版本**、系統列／選單列的 **退回前一版 …** 退回；若剛更新完伺服器就無法啟動，啟動失敗對話框也會直接提供一鍵退回。若新版未升級資料庫結構，你在新版建立的對話會完整保留；若已升級資料庫結構，你可以選擇「退回並還原更新前資料庫」（會先為目前資料庫另存安全備份，不遺失資料）或「只退回程式」。退回後，自動更新彈窗會略過剛退回的那個版本，直到有更新的修正版發佈為止。

### 介面語言與使用導覽

介面提供 **English** 與 **繁體中文**。第一次開啟時會依瀏覽器的語言決定（任何中文 → 繁體中文，其他 → English），並記在這個瀏覽器；之後隨時可以在 **設定 → 外觀 → 介面語言** 切換。伺服器傳來的錯誤訊息與系統訊息也會使用同一種語言。在[桌面 app](#桌面-app) 裡，app 自己的選單與對話框會跟著它視窗裡的介面語言。

介面的顏色會跟隨電腦或手機的淺色／深色模式。想不管系統怎麼設定都固定用其中一種，就在 **設定 → 外觀** 選 **淺色** 或 **深色**（選 **跟隨系統** 則回到跟隨系統）。這個選擇記在這個瀏覽器，所以電腦和手機可以各用各的；它會立刻生效，同一個瀏覽器的其他分頁也會跟著換，回覆裡的圖表也會用它重新繪製。你分享出去的頁面則跟隨讀者自己的模式。

**節慶外觀**預設開啟，位在 **設定 → 外觀** 同一張卡片裡：在符合目前介面語言的節日期間（繁體中文為跨年與元旦、農曆春節、情人節、元宵節、端午節、中秋節、萬聖節與聖誕節；英文為 New Year、Valentine's Day、Halloween、Thanksgiving 與 Christmas & Winter Holidays），畫面會套用柔和的環境微光、輕量背景粒子與品牌標誌小點綴。隨時可以取消勾選 **開啟節慶外觀** 關閉，這個設定同樣記在這個瀏覽器並同步至其他分頁；若系統已開啟「減少動態效果」，背景粒子會自動隱藏。

第一次開啟時，首頁提供 **試問一題**（還沒有可用的成員時是 **加入第一位成員**；**試問一題**，或之後的 **開始新對話**，旁邊接著和側邊欄一樣的 **▾**，有 **新專案**、**新自動任務** 與 **新群組**，在這裡選 **新群組** 會打開側邊欄和它的名稱欄位），旁邊是 **看導覽**：簡短的 **使用導覽**，清單裡有十一個主題，每個都有插圖與簡短說明，大多附一個直接帶你過去的按鈕（**開始新對話**、**在其他裝置打開**…）。順序隨你看（← / → 切換，Esc 關閉導覽），打開過的主題會打勾。隨時可以關掉：下次首頁角落會問你要不要看剩下的主題（**看看**，或 **不用了**，在主題有更新之前都不再問）。之後的版本改了你看過的主題時，會再問你一次，清單上也會標示 **有更新**。打勾的紀錄存在這個瀏覽器，所以換瀏覽器或清除網站資料後，導覽會重新開始。隨時可以按 **設定** 右上角的 **使用導覽** 再打開。

<a id="2-分別登入各個-agent設定與登入"></a>

## 2. 分別登入各個 agent：設定

點側邊欄底部的 **⚙ 設定**。左側是六個分類（手機上排成一列）：**成員**、**團隊**、**App 連線**、**通知**、**外觀**與**進階**；點一個分類只會換右欄，在別的分類打到一半的內容會留著。每張卡片仍有自己的網址（`#/settings/<卡片>`），打開時會切到它所在的分類。**成員**排第一：最上面是**可用的成員**，可用的成員每位一列（有多個帳號時也顯示可用帳號的名稱），接著是**＋ 加入成員**，展開後列出其餘成員和各自還缺什麼（安裝、登入或模型連線），按**連接**會打開它的卡片；清單下方是從這些成員中選出的**首席成員**，以及**自動為新對話命名**、**長期記憶**、**主動提議探索**與**重點閱讀**。還不能用的成員卡片與**模型連線**，只在從這裡或從連結過來時出現。還沒有可用的成員時，清單會自動展開。**團隊**放**團隊範本**（內建與自訂團隊，以及**＋ 新增範本**）；**App 連線**放常用 App 與登入設定；**通知**放通知與**在其他裝置打開**；**外觀**放介面語言與深淺色（**使用導覽**按鈕位在設定頁右上角、**重新檢查狀態**旁）；**進階**最上面是版本與預設資料夾，接著是語音輸入、工具庫、沙箱、密鑰與固定指令、成員的工作紀錄、發布到雲端、分享、已登入的瀏覽器，實驗室在最後。儲存設定後，改動的地方會顯示**已儲存**兩秒。已儲存的 API key 只顯示成**已儲存 ••••1234**（最後四個字元），旁邊是**更換**（再顯示輸入框）與**移除**。資料夾欄位顯示每個資料夾的完整路徑（窄螢幕會自動換行，滑鼠移上去也能看到完整路徑提示）。

**模型連線**排在成員卡片之後，在**＋ 加入成員**底下：五個開源 agent 用它執行，Claude Code、Codex、Grok 與 Copilot 也能用它的自訂端點執行（見[模型連線](#模型連線)）。每個 CLI 有一張卡片，顯示版本（找不到它時則顯示[安裝它](#從設定頁安裝-cli)的按鈕），並把它的每個帳號放在自己的框裡（只有預設帳號時也一樣），顯示帳號名稱、登入狀態，以及 CLI 回報的 email。帳號框裡的一切都屬於那個帳號：登入、API key、[預設模型與推理強度](#預設模型與推理強度)、預設的單輪／session 上限（例如 Claude Code 的**每一輪的費用上限（美元）**）、[它的 subagent 與 workflow](#subagent-與-workflow)，以及 CLI 在那裡[自己載入的內容](#各-cli-自己載入的內容)。只有 CLI 的 **執行檔** 與它的[環境變數](#環境變數)（位於該成員卡片下方）是所有帳號共用一個設定。五個開源 agent 沒有登入流程，所以也沒有其他帳號（OpenCode 與 Goose 同樣可以在各自的成員卡片裡設定預設的單輪上限）。

### 搜尋設定

分類上方（手機上在標題下方）有一個 **搜尋設定** 的框。輸入設定的名稱或它的其他說法（*深色*、*Gmail*、*API key*、*部署*），符合的設定就會取代右欄的分類：每一筆寫它的名稱、它的那一句說明（找到的字會標出來）與它在哪裡（**進階 › 工具庫**），名稱符合的排在前面。輸入的每個詞都要對到同一項設定。中文介面也認得大家常打的英文詞（*dark*、*Gmail*）。點一筆，或按 **Enter** 開第一筆，設定會打開到它自己的連結會去的地方：它所在分類裡的卡片；**App 連線** 或工具庫的某一列會展開；首席成員卡片裡的 **自動為新對話命名**、**長期記憶**、**主動提議探索** 或 **重點閱讀** 也會展開；搜尋隨即清空。**↓** 移到結果、**↑** 回到搜尋框；**Esc** 清空搜尋，回到原本分類捲到的位置；點任何分類也會清空搜尋。按著 Ctrl 或 ⌘ 點一筆，會像一般連結一樣在新分頁打開。它只找頁面上現在看得到的設定：例如 **環境變數**，要等某位成員的 CLI 有可以傳的變數時才找得到。

### 登入

選擇登入方式後按 **登入**。Harness Relay 會執行該 CLI 自己的登入指令，並顯示你需要的資訊：

| Agent | 方式 | 操作 |
| --- | --- | --- |
| Anthropic Claude Code | Claude 訂閱帳號 / Anthropic Console | 開啟連結並授權，把頁面顯示的授權碼貼到輸入框，按 **送出**。 |
| OpenAI Codex | ChatGPT 瀏覽器登入 | 會在這台電腦開啟瀏覽器，在瀏覽器完成登入。 |
| OpenAI Codex | ChatGPT 裝置碼 | 開啟連結、登入 ChatGPT，輸入畫面上的一次性代碼（點一下即可複製）。 |
| xAI Grok | xAI 瀏覽器登入 / xAI 裝置碼 | 在這台電腦開啟瀏覽器完成 OAuth 登入，或開啟連結並確認代碼。 |
| Google Antigravity | Google 帳號 | 在任何一台裝置的瀏覽器開啟連結（不會在這台電腦開瀏覽器）並登入 Google，再把頁面顯示的授權碼（或整個網址）貼到輸入框，按 **送出**。 |
| GitHub Copilot | GitHub 帳號（裝置代碼） | 在任何一台裝置的瀏覽器開啟 GitHub 連結（`https://github.com/login/device`），輸入畫面上的代碼（點一下即可複製）並授權。 |
| Meta Muse Code | Meta 帳號 | 在任何一台裝置的瀏覽器開啟連結（不會在這台電腦開瀏覽器）並登入你的 Meta 帳號，確認頁面上的代碼和連結下方顯示的一樣。 |

CLI 完成後，面板會變成綠色的 **登入成功 ✓**。若出了問題，展開 **CLI 輸出** 可以看到原始輸出。

> **Codex：**開始新的 Codex 登入時，會先登出目前的 Codex 帳號，頁面會先請你確認。

> **Antigravity：**預設帳號可以透過 agy 自己的登入流程（`agy acp --login`，也就是它的 `oauth-personal`）用你的 Google 帳號登入（Google AI 方案或免費方案），或用 Gemini API key 執行。agy 把 Google 登入存在系統的 keyring（macOS 鑰匙圈、Linux 的 Secret Service、Windows 認證管理員）；Harness Relay 不會讀取或搬動它。只有 Antigravity 的預設帳號用這種方式登入；Antigravity 的[其他帳號](#多個帳號)使用 Gemini API key。
>
> 不論怎麼登入，Harness Relay 都**只用 Google 自己的 Gemini 模型**執行 Antigravity。在 Google AI 方案上，agy 也提供其他廠商的模型（Claude Sonnet 與 Opus、GPT-OSS）：Harness Relay 不會把它們列進[模型清單](#預設模型與推理強度)和[方案用量](#方案用量)；成員指定了這類模型時會拒絕（這一輪不會開始）；session 一開始就在這類模型上時（例如你在 agy 自己設定的預設模型），會在送出 prompt 前先換到 Gemini 模型，沒有 Gemini 模型可換就不執行這一輪。
>
> **Google 允許怎樣用 Google 登入。** Google 的 [Antigravity 條款](https://antigravity.google/terms)（第 6 節）與[常見問題](https://antigravity.google/docs/faq)說，第三方軟體用消費者方案的登入存取 Antigravity 違反條款，帳號可能被停權，並建議第三方的 coding agent 改用 Gemini API key（或 Gemini Enterprise）。依 [替代方案有限公司的整理](https://altsol.tw/antigravity-acp-third-party-policy)，一位 Google 人員在 Google 開發者論壇的回覆（2026-11-02；常見問題至今沒有跟著更新）允許一種接法：官方未經修改的 agy，接進支援 ACP 的客戶端，用 agy 自己的 Google 登入，由一個人互動操作，而且只用方案內的 Gemini 模型。[一位 Google 協作者的回答](https://github.com/google-antigravity/antigravity-cli/issues/1493)（2026-11-12）把界線畫得更近：在消費者登入上，由另一個 agent、自主迴圈或背景工作佇列產生 prompt 並驅動 `agy acp` 是不允許的，覆寫 Antigravity 的系統身分指示也不行，而且單一帳號或個人使用也沒有例外。Harness Relay 強制它能做到的部分：原樣啟動你自己的 agy（`agy acp`），只透過 agy 自己的流程登入，不讀取也不複製它的登入，而且只用 Gemini 模型。它沒辦法讓團隊對話符合 Google 的描述：在團隊對話裡，Antigravity 收到的 prompt 帶著其他成員的回覆，接力模式中是其他成員的 @提及把回合交給它，團隊檢查也會自己把修正送給團隊，它的角色說明（「You are @…, one of several AI agents…」）則會加進 agy 的系統提示。它也不會把用 Google 登入的 Antigravity 排除在[首席成員](#首席成員)設計的團隊、[自動任務](#自動任務)，或 Antigravity 擔任首席時首席在背景做的事（組隊、替對話命名、審閱、**替我核准**）之外。所以用 Google 登入時，最接近 Google 允許範圍的，是只有 Antigravity、由你自己操作的對話；團隊、自動任務與任何沒人看著的執行，請改用 Gemini API key 或其他 CLI。條款是 Google 的，帳號的處置也由 Google 決定：不確定時，請用 Gemini API key。

> **Copilot：**它把 GitHub token 存在系統的金鑰儲存區（macOS 上是鑰匙圈），依你的 GitHub 帳號名稱存放，而不是依它的資料夾；登入的是誰則記在它的資料夾裡。它的每個[帳號](#多個帳號)都用這種方式登入。登入在 macOS 上確認過，也在一台沒有桌面環境的 Linux 上試過（裝置碼可以用，token 則如下所述沒有存下來）；Windows 與 GitHub Enterprise 都沒有確認。在沒有桌面金鑰圈的 Linux 上（例如沒有桌面環境的伺服器），`copilot login` 最後會說 *Login succeeded, but the token was not saved…*，Harness Relay 會把它顯示為登入失敗，因為下一次執行找不到 token：在帳號的 Copilot `settings.json`（`~/.copilot/settings.json`，或帳號資料夾裡的那一個）設定 `"storeTokenPlaintext": true`，讓 Copilot 可以用明文保存 token，再登入一次；或把 GitHub token 存成帳號的 API key（見下方「API key（選用）」）。

> **Muse Code：**在 macOS 上它把 Meta 登入存在登入鑰匙圈，名稱不隨它的資料夾改變。只有 Muse Code 的預設帳號用這種方式登入；Muse Code 的[其他帳號](#多個帳號)使用 Meta API key。Harness Relay 只以 Muse 的登入指令與它印出的內容驗證過，沒有用真正的 Meta 帳號試過，所以登入本身尚未確認。

**登出** 會讓這台電腦上的該 CLI 登出，也會影響你在其他地方使用這個 CLI。

### API key（選用）

每張卡片的 **API key** 區塊：

- **Claude Code**：以 `ANTHROPIC_API_KEY` 傳入（改為 API 計費，優先於訂閱登入）。
- **Grok**：以 `XAI_API_KEY` 傳入。
- **Codex**：交給 `codex login --with-api-key`，由 Codex 自己保存，會取代 ChatGPT 登入。
- **Antigravity**：Gemini API key，以 `GEMINI_API_KEY` 傳入；這次執行自己的設定也會加上 `modelProvider: "gemini"`，讓 Antigravity 改用 Gemini API（依用量計費），而不是你的 Google 登入。你自己的 Antigravity 設定檔不會被改動。有金鑰的帳號（預設帳號也包括從啟動 Harness Relay 時環境中的 `GEMINI_API_KEY` 拿到金鑰的）會顯示為以 *API key* 登入。用金鑰時和用 Google 登入時一樣，只用 Google 自己的 Gemini 模型執行。那個環境中的 Google Cloud Application Default Credentials（`AGY_ADC_AUTH`）、agy 自己的 LLM 閘道（`AGY_LLM_GATEWAY_*`）或讓金鑰改連其他伺服器的 `GOOGLE_GEMINI_BASE_URL`（它們都可能提供任何模型）都不會傳給 agy，從 Antigravity 的卡片轉交也一樣。
- **Copilot**：GitHub token，以 `COPILOT_GITHUB_TOKEN` 傳入，Copilot 會優先用它，而不是它保存的 GitHub 登入：請用有「Copilot Requests」權限的 fine-grained personal access token（Copilot 不接受 classic 的 `ghp_` token）。有 token 的帳號（預設帳號也包括從啟動 Harness Relay 時環境中的 `COPILOT_GITHUB_TOKEN`、`GH_TOKEN` 或 `GITHUB_TOKEN` 拿到的，依 Copilot 自己的順序）在 Copilot 接受它時，會顯示為以 *GitHub token* 登入：Harness Relay 會直接問 Copilot（在它自己的資料夾開一個 session，不送 prompt），所以 Copilot 不接受的 token（例如 classic 的）會顯示為未登入。
- **Muse Code**：Meta API key，以 `META_API_KEY` 傳入，Muse 會優先用它，先於它自己存的金鑰與你的 Meta 帳號登入（依 Meta API 計費）。你自己的 Muse 設定不會被改動。有金鑰的帳號（預設帳號也包括從啟動 Harness Relay 時環境中的 `META_API_KEY` 拿到金鑰的）會顯示為以 *API key* 登入。**登出** 會執行 `muse logout`，移除 Muse 自己存的金鑰與它的 Meta 登入，不包括 `META_API_KEY`。在 Windows 上，Muse 自己保存的金鑰（`muse auth set`）以純文字存在 `%USERPROFILE%\.config\muse\auth.json`；在這裡儲存的則和其他金鑰一樣放在金鑰儲存區。

Claude Code、Grok、Antigravity 與 Muse Code 的金鑰，以及 Copilot 的 token，由 Harness Relay 存放在系統的金鑰儲存區，名稱為 `harness-relay`（[桌面 app](#桌面-app) 則是 `harness-relay-desktop`）：macOS 鑰匙圈、Windows 認證管理員，或 Linux 的 Secret Service（GNOME Keyring、KWallet）。卡片上會寫出存放位置。在沒有這類儲存區的系統（例如沒有桌面環境的 Linux 伺服器）上，金鑰會改存在資料庫，並以 Harness Relay 為此產生、存在 `data/secrets.key`（[桌面 app](#桌面-app) 則在它自己的資料夾）的金鑰加密，這個檔案只有你的帳號能讀取（設定 `RELAY_SECRETS_KEY_FILE` 可以把這把金鑰放在別處，例如 systemd credential；可用 `openssl rand -base64 32` 產生）。只拿到資料庫、沒有這個檔案，就得不到任何金鑰；這個檔案遺失的話，金鑰得重新設定。若完全不想存在磁碟上，可以不填這個欄位，改在啟動 Harness Relay 前設定環境變數 `ANTHROPIC_API_KEY` / `XAI_API_KEY` / `GEMINI_API_KEY` / `COPILOT_GITHUB_TOKEN` / `META_API_KEY`。如果你在 macOS 上使用開源 agent，請不要這樣做：在那裡，它們執行的指令讀得到上層每個程序啟動時的環境變數，包括 Harness Relay 的伺服器與啟動它的 shell（見[檔案權限](#對話規則)）。舊版以原文存在資料庫裡的金鑰，會在伺服器下次啟動時搬進金鑰儲存區，或改為加密。macOS 可能會詢問是否允許 `node` 使用這把金鑰（例如更新 Node.js 之後），請選 **永遠允許**。

### 環境變數

Harness Relay 會把啟動它的環境（shell 裡 export 的變數、codespace 的 secrets）傳給它啟動的每個 CLI，CLI 再傳給它執行的每個指令和 MCP server。其中別家模型供應商的金鑰，只會傳給那家自己的 CLI：Claude Code 拿不到你的 `OPENAI_API_KEY`，Codex 拿不到你的 `ANTHROPIC_API_KEY`，`HF_TOKEN` 和 `MISTRAL_API_KEY` 則哪個 CLI 都拿不到，所以 agent 執行的指令的環境變數裡沒有它們，會自己去找金鑰的工具也找不到不屬於它那個 CLI 的金鑰。這不是一道牆：Harness Relay 自己的程序仍然帶著啟動時的每個金鑰，你的指令只要看得到那個程序，就能從那裡讀到（Linux 上在 `/proc`，macOS 上用 `ps -E`）：完全存取時、在沙箱外，或在不隱藏其他程序的沙箱裡都可能。要讓 agent 一定拿不到某個金鑰，就不要帶著它啟動 Harness Relay。在這之前每個 CLI 都拿得到全部：更新之後，agent 需要哪一個，就再把它傳過去。

- **每個 CLI 保留的**：它自己的登入與金鑰。Claude Code 是 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN` 與它的 refresh token `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`、它其他模型供應商的金鑰（`AWS_BEARER_TOKEN_BEDROCK`、`ANTHROPIC_FOUNDRY_API_KEY`、`ANTHROPIC_FOUNDRY_AUTH_TOKEN`、`ANTHROPIC_AWS_API_KEY`），以及 workload identity federation 的 `ANTHROPIC_IDENTITY_TOKEN`；Codex 是 `CODEX_API_KEY`、`OPENAI_API_KEY`，以及它的 `config.toml` 替模型供應商指定的金鑰（`env_key`）；Grok 是 `XAI_API_KEY`；Antigravity 是 `GEMINI_API_KEY`；Copilot 是 `COPILOT_GITHUB_TOKEN` 與它自己的模型供應商的金鑰（`COPILOT_PROVIDER_API_KEY`、`COPILOT_PROVIDER_BEARER_TOKEN`）；Muse Code 是 `META_API_KEY`。
- **每個 CLI 照樣拿到的**：所有不是模型供應商金鑰的東西。GitHub 的 token（`GH_TOKEN`、`GITHUB_TOKEN`）、雲端的憑證（`AWS_*`，但 Amazon Bedrock 的 API key `AWS_BEARER_TOKEN_BEDROCK` 只給 Claude Code；Google Cloud 的專案與地區；Cloudflare 的 `CLOUDFLARE_API_KEY`）、你的 SSH agent、`PATH`，以及網址類的變數，例如 `OPENAI_BASE_URL`、`ANTHROPIC_BASE_URL` 或 `OLLAMA_HOST`。只有常見模型供應商的金鑰會被擋下，包括各 CLI 會讀的（Pi 的：MiniMax、Kimi、Qwen 的 token 方案等等）。
- **查看**：**設定 → 成員**裡，每個需要登入的 CLI 卡片下方各有一個 **環境變數** 折疊區。它會說明預設帳號用的是啟動環境裡的哪個變數（如果有）：CLI 最先讀到的那個它自己的登入變數（Claude Code 是雲端供應商的開關，例如 `CLAUDE_CODE_USE_BEDROCK`，再來是 `ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_API_KEY`…），它優先於資料夾裡保存的登入，除非你在這裡存的 API key 排在更前面；所以這才是你的 agent 實際使用的帳號。它也會說明哪些金鑰沒有傳給它（預設帳號的；自己的 `config.toml` 指定了其他金鑰的 Codex 帳號，會保留那些）。只列名稱，從不顯示值。
- **把金鑰傳過去**：按金鑰旁的 **傳給它**，或輸入變數名稱後按 **加入**。之後這個 CLI 的執行（它的每個帳號）都會拿到它（它的[其他帳號](#多個帳號)仍然拿不到啟動環境裡它自己的登入變數），它們啟動的每個指令和 MCP server 也拿得到。按 **×** 就不再傳。每個 CLI 最多 32 個名稱。
- **更新之後**：有已安裝的 CLI 拿不到某個金鑰時，第一次開啟 **新對話** 會跳出提示列出它們，只出現一次，並附上前往設定的連結。
- 開源 agent 不受影響：它們本來就拿不到啟動環境裡的金鑰，只拿到[模型連線](#模型連線)裡這次執行自己的那一把。
- **預設停用遙測**：Harness Relay 會預設替所有官方支援的 coding agent、自訂 ACP 成員，以及它啟動的第三方工具與瀏覽器停用遙測與用量回報，套用各工具支援的停用環境變數、單次執行設定檔與命令列旗標（`DO_NOT_TRACK=1`、`OTEL_SDK_DISABLED=true`、各 CLI 專屬停用選項與 Chromium 遙測旗標）。若想沿用各工具原本的預設值，可在啟動 Harness Relay 時設定 `RELAY_TELEMETRY=on`。

要再傳過去的例子：專案的測試會呼叫 OpenAI 時，把 `OPENAI_API_KEY` 傳給 Claude Code；有腳本要從 Hugging Face 下載需要授權的模型時，把 `HF_TOKEN` 傳給執行它的 CLI；你在 CLI 自己的設定裡加的 MCP server 從環境讀金鑰時（例如 `PERPLEXITY_API_KEY`），把那個金鑰傳過去（更好的做法是把這個 server 加進[工具庫](#工具庫mcp-伺服器skill-與記憶)，它會保管金鑰，而且只交給那個 server）；CLI 自己的設定在 Harness Relay 不讀的地方指名的金鑰，例如專案 `.codex/config.toml` 裡的模型供應商（只讀 Codex 家目錄裡的那個）、Claude Code 的 `apiKeyHelper`，或專案 `.mcp.json` 裡的 `${VAR}`。指令因為缺金鑰而失敗時，不會說金鑰是被擋下的，agent 可能會往別的方向找問題：卡片上會寫每個 CLI 拿不到哪些。

<a id="開源-agent-與模型來源"></a>
<a id="開源-agent-與自定義模型"></a>
<a id="開源-agent-的-api-key-與端點"></a>

### 自訂 ACP 成員

在 **設定 → 成員 → 自訂 ACP 成員**，你可以把任何支援 [Agent Client Protocol（ACP）](https://agentclientprotocol.com) stdio 的自訂 CLI 接進團隊（`acp:<slug>`）。

1. 填寫 **顯示名稱**、**執行檔名稱或路徑**（直接啟動，不透過 Shell）、進入 ACP stdio 模式的 **啟動參數**（例如 `acp` 或 `--acp`），並選擇 **憑證與模型來源**：沿用該程式自己的登入與環境，或使用 Harness Relay 的 **模型連線**（每次執行只帶所選端點金鑰並隔離家目錄）。
2. 按 **執行自動檢查**。Harness Relay 會自動執行離線、不消耗 token 的握手檢查（`initialize`、`session/new`、關閉 stdin 退出）以及在 macOS/Linux 上的唯讀 OS 沙箱測試：
   - **阻擋新增（不符合必要 ACP 條件）：** 若找不到或無法直接啟動執行檔、stdin/stdout 上沒有使用純淨的 JSON-RPC 2.0、`initialize` 或 `session/new` 失敗，或在 Harness Relay 拒絕主機端 `fs/*`／`terminal/*` 回呼後崩潰，將不允許新增。畫面會列出每項失敗原因、具體修改建議，並提供 **一鍵寄信通知我們**（附 Gmail 與複製內容選項，不含金鑰或本機檔案）。
   - **警告但仍可新增（符合 ACP，但與安全或設計規範不同）：** 若通過必要 ACP 條件，但有與 Harness Relay 安全或設計不同的地方（無法在 OS 沙箱啟動、未宣告權限模式、使用自有環境憑證、曾嘗試呼叫主機 `fs/*`／`terminal/*`、未支援工作階段延續／選模型／HTTP MCP／圖片輸入，或關閉 stdin 後未正常結束），畫面會逐項列出差異並說明原因；確認了解後仍可新增並加入團隊使用。
3. 接上後，每位自訂 ACP 成員在 **設定 → 成員** 都有與內建成員一致的獨立成員卡片（`#/settings/acp:<slug>`），可直接在卡片上暫停／恢復、設定 **預設模型與思考程度**，以及展開 **執行檔與 ACP 連線** 進行編輯、重新檢查或移除。已連線的自訂 ACP 成員也會動態出現在 **設定 → 工具** 的成員清單中，涵蓋 **推薦情境工具包**、**常用 App**（包含已登入的 Notion 與 Heptabase）與 **工具庫**（MCP 伺服器、skill 與各程式獨立記憶範圍下拉選單）。在完全存取以外的權限下，自訂 ACP 成員一律受 Harness Relay 自己的 OS 沙箱保護（無法啟動時直接拒絕）、Harness Relay 直接工具閘道僅於 **完全存取** 對話開放，且只會收到 `allow_once`／`reject_once` 權限回覆與安全的詢問權限模式，絕不套用永久規則。移除自訂 ACP 成員時，其所有工具授權與個別記憶會自動清除。

### 暫停與恢復成員

任何已加入的成員（內建登入 CLI、開源 agent 或自訂 ACP 成員），都可以在不登出、不刪除設定的情況下暫時停用：

- 在 **設定 → 成員 → 可用的成員** 中按成員右側的 **暫停**（或在該成員卡片標題列中按 **暫停**）。
- 暫停期間會完整保留該成員的登入狀態、API key、帳號、CLI 安裝與歷史對話紀錄，且仍會顯示在 **可用的成員** 清單中，隨時可一鍵 **恢復**。
- 已暫停的成員 **不會繼續參與現有隊伍討論**（圓桌、平行、接力、`@提及`、接力交接、重試、側邊追問與首席任務），也 **不會被派進新隊伍**（自動組隊、範本與手動組隊）。如果在回合進行中按下暫停，只會停止該成員當下的回合，不影響其他隊友繼續回覆。
- 需要時按 **恢復** 即可立即讓該成員重新參與既有對話並可被指派進新隊伍。

### 模型連線

OpenCode、Goose、Cline、OpenHands 與 Pi 使用你在 **設定 → 成員 → 模型連線** 設定的模型來源執行，從不使用它們自己的登入。Claude 訂閱帳號與 Grok 的登入不能用在這些 CLI（Anthropic 不允許在第三方 agent 中使用它的訂閱）：請給它們 API key 或你自己的端點。Claude Code 與 Grok 本身的模型照常使用它們的登入。

- 展開 **開源成員的 API Key** 後，**OpenAI**、**Anthropic**、**xAI** 各一把：貼上後按 **儲存**，**移除** 則刪掉它。金鑰和各 CLI 的 API key 一樣存在系統的金鑰儲存區（卡片上會註明存在哪裡），畫面上只會顯示遮蔽過的內容。Harness Relay 環境變數裡的金鑰（`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`XAI_API_KEY`，其他模型供應商的，例如 `GEMINI_API_KEY` 或 `OPENROUTER_API_KEY`，Cursor 的 `CURSOR_API_KEY` 與 `CURSOR_AUTH_TOKEN`、Antigravity 的 `AGY_ADC_AUTH`，以及 Muse Code 的 `META_API_KEY`）不會被使用，也不會傳給這些 agent：每次執行只拿到它的模型所屬來源的那一把金鑰（也就是這裡儲存的），絕不會拿到其他來源的。Copilot 的 `COPILOT_GITHUB_TOKEN`，以及 Copilot 自己的模型供應商的位址與金鑰（`COPILOT_PROVIDER_BASE_URL`、`COPILOT_PROVIDER_API_KEY`、`COPILOT_PROVIDER_BEARER_TOKEN`）也一樣不會傳給它們。那個環境裡的其他憑證，例如 `GITHUB_TOKEN` 或 AWS 的變數，仍會傳給這些 agent 與它們執行的指令，和其他 CLI 一樣。金鑰顯示成 `••••` 加最後四個字元，短的金鑰只顯示 `••••`。
- **Ollama（本機）** 讓你按一下 **一鍵安裝 Ollama** 就把通過 SHA-256 驗證的官方 Ollama 安裝到 Harness Relay 專用資料夾，之後隨時可以按 **移除 Ollama** 刪除（絕不會移除系統原本安裝的 Ollama）；如果你已經裝好並啟動本機 Ollama，也會直接沿用。展開後會顯示這台電腦目前可用於模型的記憶體上限，並可從本機已下載模型、推薦清單或自行輸入模型名稱，逐一快速連線多個模型給 OpenCode、Goose、Cline、OpenHands、Pi、Claude Code、Codex、Grok 與 GitHub Copilot 使用。每個模型連線前都會自動檢查記憶體（事前、下載過程與下載完成後）並執行預熱確認，通過後才以 `ollama/<模型>` 加入成員選單；同一時間只能進行一個模型的準備，完成或取消後即可繼續連線下一個模型，也能個別中斷連線。
- **測試模型連線（乾跑）：** 在 **設定 → 成員** 中，每個開源 coding agent 卡片（OpenCode、Goose、Cline、OpenHands、Pi）都可選擇模型（或輸入自訂 `模型來源/模型` ID）並按 **測試連線**，在開新對話前就透過真實 CLI 驗證 API key 或自訂端點是否能正常連線並取得回覆。乾跑測試在 Harness Relay 的作業系統沙箱與隔離的空暫存目錄中以唯讀模式執行，完全不碰觸你的工作資料夾、對話或工作階段，完成後顯示延遲、回覆預覽與 token 用量（CLI 有回報時），失敗時則回傳已遮蔽金鑰的明確錯誤；執行中可隨時取消，已暫停的開源成員也可先測試再恢復。
- **自訂端點** 預設收合，標題旁會列出支援的助理，包括 OpenCode、Goose、Cline、OpenHands、Pi、Claude Code、Codex、Grok 與 GitHub Copilot。展開後即可連接自己的 OpenAI 相容伺服器，例如 vLLM、Ollama、LM Studio 或 llama.cpp。按 **＋ 新增端點**，填寫以下欄位。
  - **名稱**：設定頁上顯示的名字，例如 *Homelab vLLM*。
  - **id**：它的模型 id 的開頭，例如 `homelab`：只能有小寫字母、數字與 `-`（不能在開頭或結尾），最多 32 個字元，也不能是 `openai`、`anthropic` 或 `xai`。在你自己輸入之前，它會跟著名稱產生；建立後不能修改（端點改名時 id 不變）。
  - **網址（base URL）**：`http://` 或 `https://`，不含帳號、密碼、查詢字串或 `#`，例如 `http://10.0.0.5:8000/v1`。在這台電腦上的伺服器，網址必須寫出埠號（Ollama 是 `http://localhost:11434/v1`），也不能是 Harness Relay 自己的位址，不論怎麼寫（`localhost`、`127.0.0.1`、`[::1]`、這台電腦的網路位址）：那裡的 `PORT`、8787、8789 與 5173 埠（`npm start` 與桌面 app 的，以及 `npm run dev` 的 API 與 Vite，或它們被佔用時 `npm run dev` 改用的下一個空的埠）都會被拒絕，所以本機的模型伺服器請用其他埠。
  - **API key（選填）**：伺服器需要金鑰時才填。修改端點時，如果網址相同，留空即可沿用已儲存的金鑰。若變更網址，請填入新網址使用的金鑰。

  按 **載入模型** 向端點取得清單（以上面的 Ollama 為例，會送出 `GET http://localhost:11434/v1/models`）。勾選要在助理選單中顯示的 ID。修改端點時，先前已儲存的 ID 仍會保持勾選。要加入其他 ID，可展開 **手動輸入模型 ID**，每行填一個。

  只修改既有端點的顯示名稱時會直接在本機儲存，即使原本沒有選取模型也一樣。新增端點或變更網址、金鑰、模型選擇時，按 **儲存** 會重新讀取模型清單，驗證所有勾選或手動輸入的 ID。如果清單裡找不到某個 ID，或伺服器不支援列出模型，Relay 會透過 `GET <baseUrl>/models/<編碼後的 ID>` 查詢個別模型，確認回傳的 ID 完全相符。只有在清單和所有個別模型查詢都回報該路徑或資料不存在或未支援（404、405 或 501）時，Relay 才會詢問是否儲存未驗證的 ID。知道該服務聊天用的 ID 與憑證時可以確認，取消則會留在編輯畫面。其他錯誤會阻止儲存，包括連線失敗、金鑰遭拒、回傳的 ID 不符，或伺服器有提供模型資料卻找不到該 ID。表單會顯示原因並保留你剛填的內容。這些檢查只讀取模型資料，不會送出提示詞。

  模型下方的 **上下文長度與輸出上限**，為每個勾選的模型各有兩個數字：**上下文長度（token）**是它一次能容納多少 token（回答也算在內），**輸出上限（token）**是一次回答最多幾個 token。按 **儲存** 時，伺服器有回報就會讀取上下文長度：vLLM 會回報，llama.cpp 回報的是一個 slot 的長度（用 `--parallel 4` 啟動時，每個請求只有啟動時上下文的四分之一）。之後端點那一行會顯示它，標示 *（伺服器回報）*。你填的數字優先於伺服器的；清空就改回伺服器的。Ollama 與 LM Studio 不會回報，請填你執行模型時的上下文長度（Ollama 的 `num_ctx`）。輸出上限必須小於上下文長度。有了上下文長度，開源 agent 會在伺服器拒絕之前壓縮對話（Cline 例外，它在 ACP 下無法壓縮，選用端點模型時模型選單會顯示提示），上下文短時工具輸出也會縮短；在這個端點上的 Codex、Claude Code、Grok 與 Copilot 也會使用它，RLM 子模型的問題也不會超過它（見[實驗室](#實驗室)）。在這個版本之前儲存的端點沒有上下文長度，直到你再次在檢查模型後儲存它（只改名稱不會詢問伺服器）。細節在[開源 agent → 上下文長度](open-agents.zh-TW.md#上下文長度)。

  **修改** 可以改端點，**刪除** 會連同它的金鑰一起刪除；使用它的模型的成員，要改選其他模型才能執行。Claude Code、Codex、Grok 與 Copilot 的成員也一樣：它們的這一輪會說端點已被刪除，也不會改送到那個 CLI 自己的服務。重新新增同 id 的端點後，它們就能再在上面執行。端點被刪除期間跑過一輪的 Claude Code、Codex、Grok 或 Copilot 成員，會在那裡開始新的 session；其他成員則接續它的 session，和修改端點之後一樣。刪除的 id 會列在 **已刪除的端點**，直到你再新增同 id 的端點或按 **忘掉**：如果某個 CLI 自己的模型剛好以同樣的名稱開頭（例如刪掉端點 `qwen` 之後，你 Codex 設定裡的 `qwen/…`），忘掉它，那個模型就能再交給那個 CLI。

成員的模型寫成「模型來源/模型」：`openai/…`、`anthropic/…`、`xai/…`，或端點的 id 加上模型名稱，例如 `homelab/muse-glimmer-30b-nvfp4`。第一個 `/` 之前是模型來源，所以模型名稱本身也可以含 `/`。

CLI 已安裝、且至少設定了一個模型來源時，開源 agent 的卡片會顯示 **可使用**（否則是 **尚未就緒**），並說明它特別的地方。它沒有自己的登入或 API key。在 **預設模型與推理強度** 可以設定它的預設模型（寫成「模型來源/模型」）與推理強度，以及它的 **執行檔**。它的模型選單會先列出 CLI 自己的模型中、模型來源已設定的那些，再列出每個端點的模型；**自訂…** 可以輸入任何 id。維持「預設」的成員，會用它選單上顯示的預設模型：它卡片上的預設模型，沒有的話，用 CLI 自己的預設模型（那個模型的來源已設定時）；兩者都沒有時，選單會說明需要指定模型，這一輪也會請你挑一個。推理強度的選項是各 CLI 自己的，端點的模型通常沒有。它的卡片也能用 **查詢** 列出它自己載入的內容（見[各 CLI 自己載入的內容](#各-cli-自己載入的內容)）。

Harness Relay 讓這些 agent 在它自己的家目錄中執行，絕不使用你的（不會讀你的 `~/.config/opencode`、`~/.config/goose`、`~/.cline`、`~/.openhands` 或 `~/.pi`），並在每次執行前寫入它們的設定：設定了[各 CLI 自己的資料夾](#成員的工作紀錄各-cli-自己的資料夾與-agentsview)時放在那裡，否則放在 `data/agent-homes/`。

**Claude Code、Codex、Grok 與 Copilot 在你自己的端點上執行。** 它們的模型選單會在自己的模型後面列出每個自訂端點的模型，例如 `homelab/gemma4:e4b`：給成員選其中一個（或在「設定」裡那個 CLI 卡片上、某個帳號區塊的[預設模型與推理強度](#預設模型與推理強度)選一個當作那個帳號的預設，它沒有指定模型的成員就用它；選單會把它們列在「**你自己的端點**」底下），那個 CLI 就在你的伺服器上執行，帶著端點的金鑰（有的話），絕不帶你的 Claude、ChatGPT、Grok 或 GitHub 登入或它們的 API key。Copilot 在那裡是離線執行：它完全不連 GitHub，所以在這些模型上它自己的網頁工具與 GitHub 的 MCP 伺服器都會關掉（Harness Relay 自己的工具與你工具庫的伺服器不會），金鑰圈鎖著的 GitHub CLI（沒有桌面工作階段的 Linux 伺服器）也不會讓它啟動不了。伺服器也要提供那個 CLI 用的 API：Claude Code 用 Anthropic Messages API（`/v1/messages`），Codex 用 Responses API（`/v1/responses`），Grok 與 Copilot 用 Chat Completions（`/v1/chat/completions`）；vLLM、Ollama、LM Studio 與 llama.cpp 三種都提供。這時 Claude Code、Codex 與 Copilot 不需要登入；Grok 啟動時仍需要它自己的登入。這些模型只提供這類伺服器都接受的推理強度：Claude Code 是 low 到 high，Codex 是 none 到 high（原本會用的其他值，例如你的 Codex 設定裡的 `xhigh`，改成 medium），Grok 不送，Copilot 是 low 到 high（以 `reasoning_effort` 送出）。Copilot 是用它自己那組「你自己的模型供應商」變數（`COPILOT_PROVIDER_BASE_URL` 等）指向伺服器；以這類伺服器的替身與 Ollama 確認過。Grok 的部分，Harness Relay 會在 Grok 成員第一次用到端點的模型時，把端點的模型加進 Grok 自己的 `config.toml`，放在一段有標記的區塊裡，不出現在 Grok 自己的模型選單（Grok 重寫自己的設定時會丟掉區塊的標記、卻留下這些模型，Harness Relay 寫入區塊前會先把這些殘留拿掉，所以 Grok 不會讀到重複定義的模型）。成員的模型在 CLI 自己的模型與端點的模型之間切換，或換到另一個端點時，會帶著完整的對話開始新的 session。Antigravity 與 Muse Code 的模型只透過它們自己的服務執行，所以都不能在端點上執行。（Antigravity 自己的自訂模型只能是 Google 託管的，在 Gemini API 或 Vertex AI 上；它唯一能改的位址 `GOOGLE_GEMINI_BASE_URL` 必須提供 Gemini API（`/v1beta/models/<模型>:streamGenerateContent`），這些伺服器都沒有提供，而且它送過去的只會是它自己清單裡的模型名稱。以 agy 1.5.6 確認。Muse Code 用的是 Responses API，位址也能改，但它每次啟動都會先向那個位址要 Meta API 自己的模型目錄（`/muse-code/models`），而 OpenAI 相容伺服器不提供（Ollama 回 404），這一輪就不會執行。要讓 Muse 在這種伺服器上執行，需要另設代理來提供 Meta 的目錄並轉送推論請求。它的其他模型供應商不在公開版本裡，它的 `local` 只執行 Meta 自己的裝置端模型。以 muse 1.4.18 確認。）

#### 各 agent 要注意的地方

| | 核准 | 你拒絕時，模型會收到你的留言 | 值得知道的事 |
| --- | --- | --- | --- |
| **OpenCode** | 依權限詢問修改、指令與 MCP 工具 | 會 | 完全存取以外，Harness Relay 會監看 OpenCode 自己的伺服器，有任何其他東西操作它（核准請求、開啟或驅動另一個 session、改變它的權限），或監看本身中斷時，就結束這次執行，並在對話中顯示安全性錯誤：在 macOS 上，它的指令讀得到 OpenCode 啟動時環境變數裡那個伺服器的密碼。不論哪種權限，它的 LSP 伺服器與 formatter 都關閉（它們光是讀檔就會執行專案的程式）。完全存取以外，它的 subagent 會關閉。它不讀專案的 `opencode.json` 與 `.opencode/`，但會拿到專案的 `AGENTS.md`（或 `CLAUDE.md`）。沒有安裝 `rg` 時，它會從 GitHub 下載 ripgrep，沙箱會為此詢問你。詢問 MCP 工具時，卡片無法顯示工具的參數。 |
| **Goose** | 每個工具呼叫都詢問；唯讀時，單純讀取的指令（`cat`、`ls`、`rg`…）不詢問，因為 Goose 用 shell 讀檔，但只限單純的指令行：沒有要 shell 展開的 `$`、萬用字元、大括號或 `~`，沒有 `xargs` 之類的包裝，選項只能來自每個程式的允許清單（不會寫檔或執行其他程式的），git 一律詢問；唯讀時，交給 recipe 或 agent 的 `delegate` 也會詢問，因為它可能啟動指令 | 會，在 Goose 自己的「已拒絕」之後以一則訊息傳入 | 它的 skill（專案的 `.goose/skills`、`.claude/skills`、`.agents/skills`）與專案的 recipe 和 agent 無法排除。每次執行前，它的設定資料夾裡不是 Harness Relay 寫的東西都會清掉，所以先前的執行埋不下 plugin 或 recipe。系統層級的 `/etc/goose/config.yaml` 仍然有效。 |
| **Cline** | 每個工具呼叫都詢問，讀取也是 | 不會：它的模型只看到 Cline 固定的「已拒絕」訊息；你的留言只顯示在對話中 | 沒有 plan 模式，也沒有待辦清單。推理強度是每次執行設定的（`--thinking`）。圖片以路徑傳入。它在這次執行自己的暫存資料夾裡啟動，所以從不讀專案的 `.env` 與 `bunfig.toml`（它的工具照樣在專案裡運作）。它會載入專案的 `AGENTS.md`、`.clinerules`、`.cline/rules`、skill、hook 與 plugin（hook 與 plugin 會執行程式；hook 與規則沒有開關，plugin 可以逐項排除），以及你 `~/.agents` 裡的 skill。 |
| **OpenHands** | 每個動作都詢問；它一起發出的呼叫會合成一張列出全部的卡片（好幾個修改時列出每個檔案），一次回答就涵蓋全部；唯讀時，叫用 skill 也會詢問，因為 skill 可能執行指令；完全存取以外，不提供它會不經詢問執行指令的 subagent | 不會：只有 OpenHands 自己固定的話 | 在 macOS 上，要等你在「設定」打開它的開關（**讓 OpenHands 在沙箱裡使用終端機**，預設關閉），它才會在完全存取以外執行：它的終端機這時會讓它的指令能在你其他的終端機視窗印出文字、讀取內容。啟動較慢（約 2.5 秒）。**停止** 會暫停它，但不會中止正在執行的指令：它的程序在兩秒後結束。被停止或當掉的回合留下、還在等待的動作，會在下一輪接續前被拒絕，所以絕不會沒經過你同意就執行。沒有 tmux 時，它的終端機偶爾會顯示一個沒有發生的失敗。很長的 session 會用同一個模型額外呼叫幾次來做摘要。專案的 `AGENTS.md`、`.agents/skills` 與 `.openhands/hooks.json` 一定會載入，它也可能把 `AGENTS.md` 當作記憶來修改。 |
| **Pi** | Pi 自己不會詢問：完全存取以外，Harness Relay 的 gate 擴充功能在每個工具呼叫前詢問，MCP 工具也是；唯讀時它只有讀取的工具 | 會 | 沒有計畫或待辦清單。只有 session 檔寫明屬於這個工作目錄時才會接續。它會載入從工作目錄往上直到 `/` 的每個 `AGENTS.md` / `CLAUDE.md`，只能全部一起排除。它的 `find` 需要 fd，`grep` 需要 ripgrep。 |

五個都一樣：每位對話成員的 session、記錄與快取都是它自己的，其他對話或其他成員的開源 agent 執行都無法讀取或修改（完全存取以外的 Claude Code、Codex、Grok、Antigravity 與 Muse Code 讀得到，就像它們讀得到彼此的；Copilot 的沙箱讓它的指令讀不到你的家目錄，而這些資料夾通常就在那裡）；token 與成本來自各 CLI 的回報（端點的模型沒有成本）；在原生 Windows 上只能以完全存取執行，Linux 上的 OpenCode 也一樣；在 Linux 上，完全存取以外需要 bubblewrap、socat 與 ripgrep（見[檔案權限](#對話規則)）。細節見[開源 agent](open-agents.zh-TW.md)。

### 多個帳號

每個 CLI 都能同時登入多個帳號，例如兩個 Claude 訂閱（公司和個人）、Codex 的三個 ChatGPT 帳號、Grok 的三個 xAI 帳號：每個 CLI 最多 10 個，含預設帳號（可在 **設定 → 進階 → 執行上限與環境參數** 即時調整，或用 `RELAY_MAX_ACCOUNTS`）。打開 CLI 各帳號下方的 **新增帳號**，取個名稱（或用建議的名稱），按 **新增帳號**。它會和預設帳號一樣有自己的框；每個帳號都各自登入、登出、設定 API key，也有自己的預設模型與推理強度、自己決定不載入哪些項目，做法和上面相同。

- **預設帳號** 就是你原本的帳號：CLI 平常的家目錄（或[各 CLI 自己的資料夾](#成員的工作紀錄各-cli-自己的資料夾與-agentsview)），以及啟動 Harness Relay 時環境變數裡的 API key。按 **重新命名** 也能幫它取名。
- **其他每個帳號** 都有自己的 CLI 資料夾（登入、設定與 session 紀錄），路徑顯示在名稱下方：設定了各 CLI 自己的資料夾時放在裡面，否則放在 Harness Relay 的資料夾（`data/accounts/<cli>-<id>`）。這個帳號只用自己的 API key：啟動 Harness Relay 的環境變數裡的憑證都不會傳給它（Claude Code 的 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN`、它的 refresh token、`ANTHROPIC_PROFILE` 指定的 profile、workload identity federation 的變數，以及它的其他模型供應商——Amazon Bedrock、Google Vertex、Microsoft Foundry 等等：它們的開關，`CLAUDE_CODE_USE_BEDROCK` 與其他每個選擇供應商的 `CLAUDE_CODE_USE_*`，還有它們的金鑰——，Codex 的 `CODEX_API_KEY`、`OPENAI_API_KEY`，Grok 的 `XAI_API_KEY`，Antigravity 的 `GEMINI_API_KEY`，Copilot 的 `COPILOT_GITHUB_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`，Muse Code 的 `META_API_KEY`），所以它的成員執行的指令也看不到它們。Claude Code 的帳號在它的資料夾裡另有自己的 Anthropic 設定資料夾：Claude Code 會優先用你的 Anthropic 設定資料夾（`ANTHROPIC_CONFIG_DIR`，否則是 `$XDG_CONFIG_HOME/anthropic` 或 `~/.config/anthropic`，Windows 上是 `%APPDATA%\Anthropic`；`ant auth login` 或 Console 帳號登入留下的）裡啟用中的 profile 登入，先於帳號自己的登入，所以你的只會用在預設帳號。預設帳號放在各 CLI 自己的資料夾時也有自己的一個，這時它不再用你啟用中的 profile 執行；要讓它繼續用你的，啟動 Harness Relay 時設定 `ANTHROPIC_CONFIG_DIR` 或 `ANTHROPIC_PROFILE`。完全存取以外，在 macOS 與 Linux 上，你的 Anthropic 設定資料夾，以及 Harness Relay 替帳號保管的每個資料夾（預設帳號以外每個帳號的，以及放在各 CLI 自己資料夾的預設帳號的），不論哪個 CLI 或帳號，成員執行的指令、背景工作、檢查、固定指令與執行的程式碼都碰不到，只有帳號自己的執行碰得到自己的資料夾，範圍以各 CLI 的沙箱管得到的為限（管不到的地方見 [agent 不能讀寫的地方](sandboxing.zh-TW.md#agent-不能讀寫的地方)）。你新增帳號、或第一次用 `ant` 登入時已經在跑的回合，要到它的下一回合才擋得住那個資料夾。所以在完全存取以外，`ant`，以及用你的 profile 呼叫 Anthropic SDK 的程式，在這些地方都會失敗（改用 API key，或完全存取）；你的 Claude Code 設定若讓它的沙箱讀寫含有這些資料夾的資料夾（例如 `~/.config`），Claude Code 在完全存取以外的回合會停下來，並指出要拿掉哪一筆。帳號在較早版本的 Harness Relay 用 Console 帳號登入時（預設帳號以外的任何帳號，或放在各 CLI 自己資料夾的預設帳號），登入會寫進你的資料夾，也可能成了那裡啟用中的 profile：請讓那個帳號重新登入（預設帳號也可以設定 `ANTHROPIC_PROFILE`），並看看你資料夾的 `active_config` 指定的是哪個 profile。在某個帳號開始 Codex 登入，只會登出那個帳號。CLI 自己的資料夾會隨帳號移動，但有些 CLI 仍會自己讀你家目錄的部分內容（例如 Grok 與 Codex：讀 `~/.agents/skills` 的 skill）；「設定 → 成員 → 該 CLI」列出每個帳號會載入的 skill、MCP 伺服器與 hook（各 CLI 會讀什麼，見 [成員的工作紀錄](#成員的工作紀錄各-cli-自己的資料夾與-agentsview)）。[工具庫](#工具庫mcp-伺服器skill-與記憶)照常提供。新帳號使用 CLI 自己的預設模型與推理強度，也不略過任何項目。
- **選擇帳號**：在團隊設定裡用每位成員的 **帳號** 選擇，[首席成員](#首席成員) 則在它的卡片上選。CLI 有不只一個帳號時才會出現這個選單；選單會標出尚未登入的帳號，成員的帳號尚未登入時卡片也會提醒。沒有選帳號的成員使用預設帳號。新成員、以及首席成員設計的團隊中的成員，預設帳號已登入時用預設帳號，否則用第一個已登入的帳號；留任的成員保留原本的帳號。
- 成員換到另一個帳號時，會開始新的 CLI session（並收到目前為止的對話），因為原本的 session 存在另一個帳號的資料夾。
- **移除** 會登出這個帳號，刪除它的 API key 和資料夾（包括 CLI 在裡面的 session 紀錄）；原本用它的成員之後改用預設帳號。有對話正在執行時不能移除。預設帳號不能移除。
- Grok 的資料夾信任會一次記錄到每個 Grok 帳號；之後新增的 Grok 帳號，一開始就信任預設帳號信任的資料夾。
- **Antigravity 的其他帳號只能用 Gemini API key 登入。** Antigravity 把 Google 登入存在系統的 keyring 裡，而 Harness Relay 無法確認另一個資料夾會把另一個登入分開保存，所以額外的 Antigravity 帳號框裡不提供 Google 登入，而是直接展開它的 **API key**；這把金鑰只用在這個帳號的執行，這個帳號也只用它執行：沒有自己的金鑰時，它顯示為未登入，而且絕不會用預設帳號的 Google 登入執行，也不會用啟動 Harness Relay 時環境中的 `GEMINI_API_KEY`、`AGY_ADC_AUTH` 或 LLM 閘道。它的資料夾放的是 Antigravity 的 `.gemini` 資料夾（設定、對話紀錄、skill、MCP 伺服器與 hook），沒有登入，所以登出它或 **移除** 都不會在 Antigravity 登出任何東西。
- **Copilot 的其他帳號各自登入**，每個帳號有自己的 Copilot 家目錄，用 GitHub 裝置代碼或 GitHub token 登入。Copilot 把 token 依 GitHub 帳號名稱存在系統的金鑰儲存區，而不是依資料夾，所以兩個以同一個 GitHub 使用者登入的帳號會共用它，登出其中一個也會讓另一個登出（沒有確認過）。
- **Muse Code 的其他帳號只能用 Meta API key 登入。** 在 macOS 上，Muse Code 把 Meta 登入存在登入鑰匙圈裡，名稱不隨它的資料夾改變（另一個資料夾裡的登入檔只是指向那裡），所以登入第二個帳號可能取代預設帳號的登入。額外的 Muse Code 帳號框裡不提供 Meta 登入，而是直接展開它的 **API key**；這把金鑰只用在這個帳號的執行，這個帳號也只用它執行：沒有自己的金鑰時，它顯示為未登入，而且絕不會用預設帳號的 Meta 登入執行，也不會用啟動 Harness Relay 時環境中的 `META_API_KEY`。它的資料夾放的是 Muse Code 的設定與資料資料夾（設定、MCP 伺服器、hook 與 session），沒有登入，所以登出它或 **移除** 都不會在 Muse Code 登出任何東西。

### 方案用量

帳號登入或設了 API key 後，它的區塊會顯示**方案用量**：它的 CLI 回報的方案還剩多少，每個額度一條長條，以及剩下多少、用了多少、何時重置。Claude Code 顯示 5 小時與每週額度（以及某個模型自己的每週額度），Codex 顯示它的時段（例如 5 小時與一週）與點數，Grok 顯示這週用掉的點數比例，Muse Code 顯示它的訂閱額度，Copilot 顯示這個月的 premium 請求（以次數計，例如 300 次用了 126 次），Antigravity 顯示每組 Gemini 模型的額度，以及它的方案與點數（其他廠商模型的額度不顯示：Harness Relay 不用它們執行）。Harness Relay 在那個帳號的資料夾向 CLI 詢問，不送 prompt，所以不會用掉額度，每個帳號顯示自己的；帳號的區塊出現在畫面上時才問，登入或金鑰改變時再問（包括在終端機改的，在設定頁重新檢查 CLI 之後）。回答保留兩分鐘；按**重新查詢**立即再問。額度用完、但帳號會繼續執行並另外計費時（Codex 或 Grok 的點數、Claude Code 的用量點數、Copilot 的額外付費用量、Grok 的隨用隨付，以及在 agy 的 `/config` 或 Antigravity 應用程式開啟 **Use AI Credits** 後 Antigravity 的 AI 點數，Harness Relay 執行它時也照這個設定），會顯示 **已達方案上限，正在使用點數（另外計費）** 之類的說明，長條用警告色。

- **用 API key 的帳號**（Claude Code、Codex、Grok、Antigravity、Muse Code）沒有方案額度：供應商按用量向金鑰計費，一般的 API key 也查不到剩餘餘額，所以區塊會這樣說明。餘額請到供應商的主控台查看。
- 用 GitHub token 的 **Copilot** 顯示那個 GitHub 帳號自己的方案：token 屬於它。用 `claude setup-token` 產生的 token 登入，或在 Bedrock、Vertex 上執行的 Claude Code 不回報方案額度，區塊會這樣說明。Antigravity 的數字只在額度都還沒用時，用真正的 Google 帳號看過。
- 沒有訂閱額度（按用量計費）的 Muse Code 帳號會說明它沒有額度。

### 預設模型與推理強度

在帳號框裡的 **預設模型與推理強度** 區塊，設定使用這個帳號的成員（以及首席成員用這個帳號時）模型 / 推理強度選「預設」時要用什麼。每個帳號各自設定；模型清單與 CLI 的預設值是在這個帳號的資料夾裡查詢的。若這裡也維持 **CLI 預設**，就交給 CLI 在這個帳號資料夾裡的設定（例如預設帳號的 `~/.codex/config.toml`）。Antigravity 的模型清單來自在這個帳號資料夾裡執行的 `agy models`，每個 Gemini 模型一項（例如 `gemini-3.8-flash` 或 `gemini-3.1-pro`），它提供的思考等級就是它的推理強度（low、medium 與 high，或只有 low 與 high）；清單只列 Google 自己的 Gemini 模型（看它們的 id），因為用 Google 登入時 agy 也會列出其他廠商的模型（Claude、GPT-OSS），而 Harness Relay 從不用它們執行（見[登入](#登入)），你替這類模型存下的預設也會改用 Antigravity 自己的；它的 **CLI 預設** 是它自己設定裡指定的模型（與等級），前提是指定的是其中之一。Copilot 列出這個帳號方案中的模型，是在它自己的資料夾裡開啟一個不送 prompt 的 session 來查詢的（所以不會執行任何專案的 hook，也不會留下 session）；它的 **CLI 預設** 是帳號自己的預設模型，列出的推理強度是那個模型的（沒有的話是 low 到 max）。不接受推理強度的模型（例如 Claude Haiku 4.5）會不帶推理強度執行。Muse Code 只在 session 裡列出它的模型，所以 Harness Relay 會讀 Muse 登入後存下的目錄，在那之前提供一份固定的清單（Muse Spark 1.3 與 1.2，各自也有 *contributor* 版本，以讓 session 的資料被使用換取較低的價格，以及 Muse Ember 1.0；**自訂…** 可以輸入其他 id），推理強度是 minimal、low、medium、high、xhigh 與 max；它的 **CLI 預設** 是它自己 `settings.json` 裡的 `model` 與 `reasoning_effort`。那裡沒指定推理強度時，Muse 有了這份目錄後，每個模型都用它最高、最多到 max 的推理強度（Muse Spark 1.3 是 max，1.2 是 xhigh），沒有目錄時用 `high`，推理強度選單會標出是哪一個。開源 agent 只有一組設定、沒有其他帳號，它的 **CLI 預設** 是 CLI 自己的預設模型（那個模型的來源已設定時）。在團隊設定裡，成員的模型選單會顯示它所用帳號的模型與預設值。各帳號下方的 **執行檔** 可以指定路徑，用於 CLI 不在 `PATH` 中的情況，這個 CLI 的所有帳號都會使用。找不到 CLI 時，該卡片會說明，並附上到官網安裝的連結（[Claude Code](https://claude.com/product/claude-code)、[Codex](https://openai.com/codex/)、[Grok](https://x.ai/build)、[Antigravity](https://antigravity.google/download)、[Copilot](https://github.com/features/copilot/cli)、[Muse Code](https://dev.meta.ai/products/muse-code/)、[OpenCode](https://www.npmjs.com/package/opencode-ai)、[Goose](https://formulae.brew.sh/formula/block-goose-cli)、[Cline](https://www.npmjs.com/package/cline)、[OpenHands](https://pypi.org/project/openhands/)、[Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)）。

<a id="首席-agent"></a>
<a id="首席助理"></a>

### 首席成員

**✦ 首席成員** 決定在[自動組隊](#自動組隊)的對話中，由哪個 CLI（以及選填的模型與推理強度）來設計團隊，在要求審閱的對話中由它審閱團隊的回覆（見[首席成員審閱](#首席成員審閱)），也由它替新對話命名、把新對話分到你的[群組](#群組)（見[對話列表](#對話列表)），在你要求時建議群組怎麼整理，在範本、團隊檢查與自動任務的編輯畫面裡替你撰寫（見[範本](#範本)、[團隊檢查](#團隊檢查)與[自動任務](#自動任務)），在[長期記憶](#長期記憶)開啟時不時整理它，並在[主動提議探索](#主動提議探索)開啟時從你的對話提議值得探索的主題。全新安裝、還沒有任何可用成員時，這張卡片會先隱藏；第一位成員就緒時會自動顯示，並將它設為預設首席成員，直到你另行更換；但不會選在這台電腦上低於完全存取就無法執行的成員，因為首席成員的執行都是唯讀的（原生 Windows 上或 Harness Relay 自己的沙箱無法啟動時的開源 agent、Linux 上的 OpenCode、macOS 上沒打開終端機開關的 OpenHands）。請選一個已登入的 CLI，或已有模型來源（與模型）的開源 agent；通常小而快的模型就夠用。首席成員不能問你任何事：工作目錄裡有專案替 Copilot 準備的 hook 時，Copilot 不會啟動；有專案自己的設定時，Antigravity 也一樣，因為這些都要先問過你（見[核准](#核准)）；設計團隊時會像首席成員失敗時那樣改用替代方案。這種專案請選其他 CLI。

首席成員的選項下方是可展開的各列，各有一句說明（和工具庫的列一樣，點一下才展開）：**自訂代理設定**、**依任務種類分派模型**、**自動為新對話命名**、**長期記憶**、**主動提議探索**、**重點閱讀**、**技術說明深度**與**協作教練**。你在首席成員或各列開關與選項上做的每項變動都會立即自動儲存，**已儲存** 會短暫顯示在卡片右下角（儲存失敗時則在原地顯示錯誤與**重試**按鈕）。在這些列裡處理記憶與提議（新增或編輯記憶、**立即整理**、**立即找**、**探索**、**沒興趣**…）會立刻生效；**立即整理**與**立即找**會在該功能開啟且自動儲存完成後即可使用。

- **自訂代理設定**：只針對首席成員自己的執行（組隊、審閱、對話命名與分類、整理記憶、撰寫範本與規則、核准審查與內建技能）客製這個 CLI 自己載入的 MCP 伺服器（與其工具）、skill、hook、內建工具、指示檔、記憶、plugin、mod、subagent 與 workflow；同一個 CLI 或帳號的團隊成員仍沿用該成員卡片上的設定，完全不受影響。未勾選**只針對首席成員自訂代理設定（不影響團隊成員）**時沿用帳號設定；勾選後會先帶入帳號目前的設定供獨立調整（可按**查詢**列出項目並逐項勾選，每次變動皆立即儲存）。主動提議探索、專案看板的建議調整與專案資料夾的規劃，不論你怎麼選都一律全部不載入；只有內建 doctor 在對話裡的回合會開啟 workflow（與 Ultracode），首席成員的背景執行一律不開啟。
- **自動為新對話命名**：新對話送出第一則訊息後，首席成員會在背景替對話取一個簡短的標題（見[對話列表](#對話列表)）。關掉時，新對話會沿用第一則訊息的第一行當標題。你還沒切換過時，伺服器環境中的 `RELAY_CHAT_TITLES=off` 會讓它一開始是關閉的，見[開發者指南](developer-guide.zh-TW.md#環境變數)。
- **長期記憶**與**主動提議探索**（以前是[實驗室](#實驗室)的實驗功能）：成員會記下之後的對話用得到的事，首席成員會整理這些記憶，並從你的對話提議值得探索的主題；見下方的[長期記憶](#長期記憶)與[主動提議探索](#主動提議探索)。你還沒改過時，伺服器環境中的 `RELAY_LONG_TERM_MEMORY=off` 或 `RELAY_SUGGESTIONS=off` 會讓它一開始是關閉的。
- **重點閱讀**：對話打開時先收合成結果，每則完成的回覆只顯示結論，每一輪後面有本輪重點；見[重點閱讀](#重點閱讀)。關掉時，每則回覆都完整顯示。你還沒切換過時，伺服器環境中的 `RELAY_FOCUS_READING=off` 會讓它一開始是關閉的。

### 成員卡通角色圖案

在**設定 → 成員 → 可用的成員**最上方，**顯示成員卡通角色與動態著裝**預設為開啟。每個成員 CLI（包含自訂 ACP harness）都有符合自身代表色的原創卡通角色，在每次對話中會依當下角色名稱與身份說明自動換上合身的頭飾、服裝與姿勢（架構、實作、審查、資安、設計、研究、整合或首席）。點擊對話中（或分享出去的對話頁中）任何成員的頭像或角色名稱，皆可開啟帶微動畫的角色名片對話框查看角色名稱、標籤與完整身份說明；名片內只有下方角色定位內容可垂直捲動，標題、角色立繪與標籤維持固定。外觀為繁體中文時，內建範本與自動組隊的角色名稱也會與外觀語言一致（未指定角色或平行比較則保留品牌名稱）。取消勾選開關（或於伺服器環境變數設定 `RELAY_MEMBER_AVATARS=off`）即可恢復為經典彩色字母圓圈，並停用點擊開啟名片。

#### Agent 虛擬辦公室

從側邊欄開啟**虛擬辦公室**（`#/office`），即可在以中央**茶水休憩區**為核心的 2.5D 手繪等距原木工作室裡，即時俯瞰所有專案空間、群組空間與獨立對話室。當單一檢視超過 50 間對話室時，系統會自動啟用**多樓層分層**（每層最多 50 間對話室，全部空間的每一層中央皆設有茶水休憩區，且 `1F` 優先匯集需要你處理與最新對話）：開啟**全部空間**時會先呈現輕量快速的**整棟樓層預覽**（桌機顯示互動式 2.5D 建築分層剖面與樓層卡片，手機顯示快速選層列與單欄卡片），不會一次載入數百間房間，選好樓層即可進入該層 2.5D 工作室並隨時透過頂端樓層列切換；舞台支援滑鼠滾輪與手機雙指捏合縮放並自動依縮放層級調整畫面細節。可直接點擊畫布上的三大區膠囊（`#/office/wing/projects`、`#/office/wing/groups`、`#/office/wing/standalone`）、專案空間（`#/office/project/:id`，專案頁也有與關聯圖／列表並列的**辦公室**分頁）、群組空間（`#/office/group/:id`）或對話室（`#/office/chat/:id`，對話內亦可點 **⋯ → 辦公室** 展開即時劇場條）自由縮放鑽入；上方單行可水平捲動的麵包屑與**全部空間**下拉選單可隨時切換層級，專案與對話頁附底線與箭頭的主標題點了即可直接進入該專案或對話，篩選列提供**全部｜工作中｜需要你處理**（與收件匣「需要你處理」一致，含未自動重試的「沒能完成」回覆），窄螢幕底部空間詳情面板可上下拖拉調整高度，點擊任何角色都能開啟角色名片對話框。

**在編輯畫面裡替你撰寫。** 範本對話框、團隊檢查的編輯區與自動任務的表單，最上面各有一個給首席成員的欄位（**請首席成員撰寫範本**、**請首席成員撰寫規則**、**請首席成員填寫**）：用你自己的話說想要什麼，再按它的按鈕（或按 ⌘/Ctrl+Enter）。首席成員會以唯讀執行一次，不保留 session：在它自己的空資料夾裡執行，所以不需要任何對話；只有替對話撰寫團隊檢查時，它會在那個對話的工作目錄裡執行，好查看專案。它只改編輯畫面上顯示的內容，不會動到已儲存的：它的說明會講為什麼，列出改了什麼，並顯示花了多少時間與費用；只要你之後沒再修改，**復原** 就能把編輯畫面改回原樣；你照平常那樣儲存之前，什麼都不會保存。用這個編輯畫面做不到的要求，它會說明原因，維持原樣。它撰寫期間無法修改這個編輯畫面，它所在的對話框或頁面也無法儲存；按 **停止**，或關閉編輯畫面，就會停止。如果這段期間它被問到的內容變了，這次的結果不會套用，請再問一次。各編輯畫面的段落會說明它寫些什麼。

**預設資料夾** 決定新對話預設在哪些資料夾工作（agent 從第一個開始；見下方的 **資料夾**）。有資料夾還不存在時，Harness Relay 會列出不存在的資料夾，詢問是否要建立（新對話的工作目錄、在團隊設定裡修改的工作目錄也一樣）。

#### 長期記憶

預設開啟，在**設定 → 成員 → 首席成員 → 長期記憶**（**讓成員讀取和記下長期記憶**和其他開關一樣，切換後立即自動儲存生效）。助理會記下在一個對話中學到、之後的對話也用得到的事：你的偏好和決定、你希望怎麼做事、查證過的事實、一個錯誤和避開它的方法。每件事各是一則記憶，在你要助理記住某件事時（「記住我都在週五部署」），或助理判斷值得記下時保存。記憶記的是之後的對話自己查不到的事，不是能再讀到的東西（例如你的檔案）。

- **在聊天中。** 當該回合實際帶入了長期記憶（新對話 session 會帶入預算內的釘選記憶加上本回合召回的記憶，續接對話只列該回合新召回的記憶），成員回覆上方會顯示一個預設收合的**參考了 N 則記憶**提示，點開即可查看這一回合實際帶入的每則記憶內容、來源（**已釘選**或**本回合召回**）、適用範圍、類型與依據。記下、修正或擱置記憶的回覆，會在文字下方顯示**長期記憶**卡片（助理沒有其他要補充時也一樣），標出它記下的每則記憶的狀態：**使用中**、**待你保留**、**已擱置**。**擱置**會讓助理不再拿到這則記憶（**還原**可以恢復）；待確認的記憶有**保留**和**捨棄**。隊友也看得到回覆記下了什麼。只有助理獨立成行、不在程式碼區塊裡寫的區塊才會記下，所以程式碼區塊裡的語法範例會保留為文字。
- **助理會拿到什麼。** **釘選**的記憶會帶進每個它適用的對話。其他記憶在和你說的話相關時，才在聊天訊息之後提供給助理，每個 session 一次。記憶只是背景資料：你在聊天中說的話優先，助理沒查證就得出的記憶也會標示出來。
- **記憶適用的地方。** 所有對話，或只有工作目錄和記下它時相同的對話（例如某個專案的慣例和指令）。
- **設定。** **設定 → 成員 → 首席成員 → 長期記憶**上下明確分區：上方為**記憶設定**（開關、整理與進階選項）與獨立的**新增記憶**卡片（其中的**適用範圍**與**類型**只套用於要新增的那則記憶，不影響下方清單）；分隔線下方則為**搜尋與管理記憶**，依**使用中**、**待確認**與**已擱置**列出所有記憶，並標出作者、怎麼知道的（**你說的**、**已查證**、**推論，未查證**）以及來自哪個對話。你可以直接在搜尋區用**篩選適用範圍**與**篩選類型**下拉選單過濾，或在搜尋欄以關鍵字搜尋內容、適用範圍、類型與編號（有篩選條件時可一鍵**重設篩選**），也能**編輯**、**釘選**或**取消釘選**、**擱置**、**還原**與**刪除**。你編輯過的記憶就成為你的。助理從不刪除記憶：它要忘掉的記憶會連同原因被擱置；你寫的或釘選的記憶只有你能改（助理對它的修正會等你按**保留**）。
- **成員新記下或修正的記憶，要我保留後才使用**會讓助理記下的資料夾範圍記憶與修正，以及首席成員整理時提出的資料夾範圍修正或合併，都等你確認。成員或首席成員寫給**所有對話**（`everywhere`）的新記憶與修正，即使未勾選此開關也一律會先等你保留才使用（你自己在設定新增的記憶會立即生效）；助理忘掉的記憶，以及首席成員移除或釘選的記憶，則會立即生效（你可以復原）。**讓成員讀取和記下長期記憶**可以整個關閉或開啟；記憶本身會保留。關閉而且沒有任何記憶時，卡片的這一部分只顯示這個開關。
- **最多保留 1,000 則記憶**，已擱置的也算。超過後新記憶不會記下（卡片顯示**未記下**），請刪除不再需要的已擱置記憶。
- **重試，或編輯訊息後重新送出**時，被移除的回覆所記下的記憶會被擱置，除非你之後改過它們：按**還原**可以恢復。
- **整理。** 首席成員會不時整理（累積五則新增或修改的記憶後，最多每 12 小時一次）：對照記憶來自的對話檢查新記憶、修正、合併重複的、擱置錯誤或不再值得保留的，並釘選每個對話都需要的少數幾則；**立即整理**會馬上進行。整理使用首席成員的帳號，而且從不修改你寫的記憶。上次整理的摘要顯示在記憶清單上方。關閉**讓首席成員定期整理記憶**後，就只在你要求時整理。

刪除記憶來自的對話時，記憶仍會保留。記憶存在這台電腦上 Harness Relay 的資料庫裡；助理會在 prompt 中拿到釘選與相關的記憶，而 prompt 和聊天的其他內容一樣會送到各 CLI 的模型供應商。分享的對話不包含記憶卡片與參考記憶提示。記憶是依詞和你說的話比對，所以要讓每個對話都拿到某則記憶，請把它釘選。這和工具庫的**記憶**那一列不同：那一列是你寫給每位助理簡報的筆記。

#### 經驗沈澱（技能整理）

預設開啟，在 **設定 → 成員 → 首席成員 → 經驗沈澱（技能整理）**。長期記憶記錄事實與偏好，經驗沈澱則透過定期背景整理（類似 dreaming），從你的 Harness Relay 對話、使用中的長期記憶，以及（預設勾選、可獨立取消的）外部 CLI 工作階段紀錄（Claude Code、Codex 等）中，提煉長期重複的工作流程與習慣，濃縮成**按需載入**的技能（`SKILL.md`）。

- **區分全域與專案資料夾**：綁定特定儲存庫的習慣會限定在該專案資料夾（`cwd`），不相關的工作區完全不會看到或觸發；跨專案個人工作習慣則為全域技能。
- **不泛化、不誤觸發**：同一模式須跨多場對話累積證據、明確寫出**適用時機**與**不要用於（排除條件）**，並通過負樣本防誤觸發回測才會提議或套用。
- **新技能等你確認、未編輯舊技能自動微調並附回滾**：新技能一定先出現在 **通知 → 需要你處理**（支援就地**確認啟用**／**拒絕**）與設定頁等你確認；尚未手動編輯的既有技能預設自動套用定期微調與觸發條件收窄，並保留版本快照可一鍵還原；你手動編輯過的技能絕不會被自動覆寫，改送微調提案等你審核。

#### 主動提議探索

預設開啟，在**設定 → 成員 → 首席成員 → 主動提議探索**（**從我的對話整理出可能感興趣的主題，主動提議探索**和其他開關一樣，切換後立即自動儲存生效）。首席成員會不時看看你最近在對話裡問了什麼，提議最多三個你可能想進一步了解的主題。每則提議寫著要探索什麼、為什麼提議（根據你說過的話，並寫出是哪個對話），以及來自哪裡（**來自**：對話現在的標題；Harness Relay 以外的對話則寫出程式與資料夾名稱，例如 **Claude Code（site）**）。要你按**探索**才會開對話去做，除非你開啟了下面的「不先問我，直接探索」（要你開啟才會使用）。讀取你在 Harness Relay 以外的對話（見下方）預設為開啟，隨時可在設定裡取消勾選。

- **在收件匣裡。** 提議放在[通知收件匣](#通知收件匣)的**探索建議**分頁等你。鈴鐺上的數字會把它連同**需要你處理**與未讀**通知**一併加總（只有剛產生、尚未看過的探索建議時以藍色顯示，切到**探索建議**分頁看過後則轉為低干擾的中性數字，直到你選擇探索或沒興趣；在手機上，☰ 上的藍點會提醒尚未看過的新提議）。打開收件匣停在其他分頁時，不會提前把探索建議標為已看過。開了推播、而且**通知我**選了**回覆完成（或出錯）**的瀏覽器會收到一則通知（「有一個主題可以探索」或「有 3 個主題可以探索」；不先問就探索的則是「已替你開始探索一個主題」或「已替你開始探索 3 個主題」），點了會打開收件匣；Harness Relay 在前景時，頁面依[通知與提示音](#通知與提示音)的設定播放提示音或跳出通知。
- **探索**會開一個以主題命名的唯讀新對話，由首席成員組隊，團隊立刻回答，不必你確認團隊（和[自動組隊](#自動組隊)一樣）。提議來自的對話用的是同一個資料夾、而且那個資料夾還在時，就在那裡工作，否則用你的預設資料夾。對話開頭有一則說明寫著為什麼提議，提議的問題則以你的訊息送出。
- **沒興趣**會問**原因（選填）**：用你自己的話寫原因，最多 500 字元，再按**標為沒興趣**。之後的每一次查看都會知道你探索了什麼、對什麼沒興趣以及原因（你最近的 40 個回答），所以會多提議和你探索過的類似的主題，不再提和你沒興趣的類似的主題。和提議過的主題相同的（不分大小寫與空白）不會保留；換了說法的，或你忘掉的，則可能再出現。
- **不先問我，直接探索，完成後通知我**會讓每則新提議立刻開一個對話。提議有自己的資料夾（它來自的對話的資料夾，而且還在）時，對話以無人值守模式在**這個對話的 worktree**（資料夾的副本）裡工作（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)），超出編輯權限的動作會自動拒絕（無人值守期間不使用**替我核准**或**一律允許**規則）：它從不從你自己的對話拿走資料夾，修改要等你按**套用到資料夾**才會進到資料夾。沒有自己的資料夾（來自 Harness Relay 以外對話的提議，或資料夾已不在），或在成員不能修改檔案的資料夾（例如你的家目錄或 Harness Relay 自己的資料夾）時，對話則在你的預設資料夾以唯讀執行，需要你核准的事都會被拒絕。對話裡有一則說明寫出是哪一種。首席成員寫的問題會直接以你的訊息送出，你不會先看到；首席成員審查核准時從不把它當成你的話。成員仍然可以修改這個對話 worktree 裡的檔案、上網搜尋，也可以使用 Harness Relay 只讀取資料的工具（例如讀你的郵件，如果成員有這項工具）。回覆完成時會和其他對話一樣通知你，收件匣則把它標為**已替你探索**，保留三天，附上**開啟對話**與**沒興趣**。
- **在設定裡**，每則提議依狀態分成**等你回覆**、**已探索**與**沒興趣**，可以探索、標為沒興趣、開啟它的對話，回覆過的也可以**忘掉**：忘掉會刪除這則提議，之後的查看不會再參考它（它的對話仍保留）。標為沒興趣的提議也還能在這裡探索，對話已被你刪除的提議也是。**立即找**會馬上查看一次，這個部分也會寫出上次查看的時間與結果。
- **什麼時候查看。** 它自己查看時，每 24 小時最多一次，而且從上次查看後你至少送出了 3 則新訊息（在對話裡，或在讀取開著時於 Harness Relay 以外打的字），在每次回覆完與每 30 分鐘檢查一次；有 5 則提議等你回覆時不會查看（**立即找**也會被拒絕）。檢查時新訊息不夠，就什麼都不問、什麼都不記錄，所以你再送出訊息後的下一次檢查就會查看，不必等一天；**立即找**沒有新內容時會說明。每次**立即找**讀的是最近 14 天內有變動的對話。它自己查看時，只讀上次查看後新增的內容；如果是你自己打開這項功能，第一次也會讀最近 14 天，但如果它只是預設開著（你從沒切換過），就不讀 Harness Relay 以這個預設開始執行之前的內容，所以它自己開始之前的對話，只有你按**立即找**時才會讀。它自己查看時，用你最近使用 Harness Relay 的語言書寫（在某個頁面或回覆說明是哪種語言之前，它會先等著）。
- **讀你對話裡的什麼。** 你自己的訊息（不含自動任務送出的），每則附上後面那則回覆的前 300 字元：最多 20 個對話，每個 2,000 字元、總共 24,000 字元。探索對話自己的第一則訊息不讀。看起來像金鑰、權杖或密碼的字會遮掉。
- **最多保留 300 則提議**：超過時移除最舊的已回覆提議，等你回覆的不會移除。關閉這項功能時，收件匣不顯示任何提議，設定裡仍會列出它們。關閉而且沒有任何提議時，卡片的這一部分只顯示它的開關。

**你在 Harness Relay 以外的對話。** 勾選**也讀取我在 Harness Relay 以外，自己直接使用這些程式的對話**時（預設勾選；取消勾選並按**儲存**即可關閉），查看時也會讀你自己直接使用成員那些程式時打的字：Claude Code、Codex、Grok、Antigravity、Copilot、Muse Code、OpenCode、Goose、Cline、OpenHands 與 Pi。卡片會列出在這台電腦上找到的地方，每個程式附上它的資料夾（或資料庫），其餘的寫在同一行（「這台電腦上沒有：Grok、…」）。只讀你打的字，不讀程式的回覆、它們執行的指令或你的檔案：從上次查看後有變動的對話中，最新的先讀，最多 20 段，每段 800 字元、總共 10,000 字元。對話檔在背景讀取，每個只讀開頭與最後 2 MB，從不跟著連結走；OpenCode 與 Goose 的資料庫以唯讀開啟，旁邊不會留下任何檔案。看起來像金鑰、權杖、私鑰或密碼的字會先遮掉。

Harness Relay 會略過它自己執行的對話：每次執行時程式回報的對話 id，它都記下來保留一年；這包括成員的回合，首席成員的組隊、審閱、撰寫、替對話命名與分組、整理記憶以及這些查看，還有 RLM 透過 CLI 問的問題。多數程式也會標記 Harness Relay 執行的對話，或把它們放在別的地方，見下表。Antigravity 什麼都不標記；沒有 `workspace.yaml` 的 Copilot 對話、沒有開頭紀錄的 Muse Code 對話，以及讀不到自己檔案的 Grok 對話也沒有標記：這些對話若在 Harness Relay 開始記錄之前（第一次啟動會記錄的版本時）就開始，就分不出是不是你的，也會略過。這份紀錄屬於 Harness Relay 的資料夾：同一台電腦上另一個使用自己資料夾的 Harness Relay 會有自己的紀錄，所以它執行的 Antigravity，以及它沒有標記的 Copilot 與 Muse Code 對話，可能會被當成你的對話讀取。

| 程式 | 位置（先看它的變數） | 讀什麼 | 除了紀錄，Harness Relay 的執行還靠什麼略過 |
| --- | --- | --- | --- |
| Claude Code | `$CLAUDE_CONFIG_DIR/projects`，沒設時是 `~/.claude/projects` | 你的訊息，不讀 Claude Code 自己加的內容（指令輸出、工具結果、摘要） | 它對程式啟動的對話（你自己用 `claude -p` 的也算）與 subagent 對話的標記 |
| Codex | `$CODEX_HOME/sessions`，沒設時是 `~/.codex/sessions` | 你的訊息，不讀 Codex 加上的指示與脈絡；只讀你在 Codex 本身或編輯器裡打字的對話（不讀 `codex exec`、`codex mcp-server`、Codex 自己的執行或 subagent 的） | Harness Relay 的執行在對話第一行帶著的名稱 |
| Grok | `$GROK_HOME/sessions`，沒設時是 `~/.grok/sessions` | 你打的字，不讀 `!` 指令 | 從外部給的規則（Harness Relay 每次執行都這樣給它的規則，所以你自己用 `grok --rules` 的對話也會略過）、Harness Relay 的沙箱、`grok -p`、subagent |
| Antigravity | `~/.gemini/antigravity-cli/brain` | 你寫的要求 | 沒有別的：只靠紀錄，以及紀錄開始的時間 |
| Copilot | `$COPILOT_HOME/session-state`，沒設時是 `~/.copilot/session-state` | 你原本打的訊息，不讀 subagent、skill 或引導中的訊息，也不讀 Copilot 加上的脈絡 | 沒有名稱的 ACP 用戶端啟動的對話（Harness Relay 的執行，以及任何這樣的用戶端） |
| Muse Code | `$XDG_DATA_HOME/muse/sessions`，沒設時是 `~/.local/share/muse/sessions` | 對話本身的聊天，不讀 skill、plugin 指令或 subagent | ACP 用戶端開啟的對話（Harness Relay 的執行，以及編輯器的） |
| OpenCode | `$OPENCODE_DB`，沒設時是 `$XDG_DATA_HOME/opencode/opencode.db`（再沒設時是 `~/.local/share/opencode/opencode.db`） | 你訊息裡的文字，不讀 OpenCode 加上的內容（附加的檔案、shell 輸出、提醒），也不讀 subagent 的對話 | 它的執行使用自己的資料夾 |
| Goose | `$GOOSE_PATH_ROOT/data/sessions/sessions.db`，沒設時是 `$XDG_DATA_HOME/goose/sessions/sessions.db`（再沒設時在 `~/.local/share` 下）；Windows 上是 `%APPDATA%\Block\goose\data\sessions\sessions.db` | 你在自己對話裡打的字，不讀 Goose 加上的脈絡、隱藏或摘要訊息與工具結果；不讀排程、subagent 或 recipe 的對話 | 它的執行使用自己的家目錄 |
| Cline | `$CLINE_SESSION_DATA_DIR`，沒設時是 `$CLINE_DATA_DIR`、`$CLINE_DIR/data` 或 `~/.cline/data` 裡的 `sessions` | 你的輸入，只讀 8 MB 以內的檔案；不讀斜線指令、Cline 的提醒與通知、subagent 或隊友的；VS Code 擴充功能的任務不讀 | 它的執行使用自己的資料夾 |
| OpenHands | `$OPENHANDS_CONVERSATIONS_DIR`，沒設時是 `$OPENHANDS_PERSISTENCE_DIR` 或 `~/.openhands` 裡的 `conversations` | 你的訊息，只看最新的 400 個事件，不讀 OpenHands 加上的或其他送出者的 | 它的執行使用自己的資料夾 |
| Pi | `$PI_CODING_AGENT_SESSION_DIR`，沒設時是它設定裡的 `sessionDir`，再沒設時是 `$PI_CODING_AGENT_DIR` 或 `~/.pi/agent` 裡的 `sessions` | 你的訊息，不含 skill 的文字；分支出來的對話只讀它自己的 | 它的執行使用自己的對話資料夾 |

每次查看都是首席成員的 CLI 以唯讀執行一次，使用首席成員的帳號與模型，每次都重新開始，在它自己的空資料夾裡，並被告知不要使用工具；給它的內容都是資料，不是指令。首席成員是 Claude Code、Copilot 或 Muse Code 時，這次執行完全沒有工具、沒有 MCP 伺服器、沒有 CLI 自己的任何東西，也不保留 session。首席成員是其他 CLI 時，Harness Relay 能略過的那個 CLI 自己的東西都會略過（它的 MCP 伺服器、skill、hook、指示、記憶、plugin 與 subagent，視各 CLI 允許的程度），但 CLI 內建的工具（例如網路搜尋）仍可能提供給它，而且 CLI 會在自己的紀錄裡留下這次查看（上面那份紀錄讓 Harness Relay 不會把它讀回來）。它讀的內容（你的對話，包括每則回覆的開頭，其中可能引用成員讀過的網頁或郵件；以及你允許時的外部對話）會送到首席成員的模型供應商，就像對話的訊息會送到每位成員的模型供應商。關閉時什麼都不讀；關閉這項功能或外部對話時，正在進行的查看會停止。提議存在這台電腦上 Harness Relay 的資料庫裡。

### 各 CLI 自己載入的內容

每個帳號的框裡都有 **這個 CLI 自己載入的 skill、MCP、hook 與記憶等**：展開後按 **查詢**，就能看這個 CLI 在這個帳號的資料夾、預設工作目錄下自己的設定（Claude Code 也包含預設工作目錄之後的那些，它也會載入其中的 skill），和工具庫分開，每類一個分頁：它的 **Skills**（附來源）、**MCP 工具**（每個 MCP 伺服器，CLI 有回報時附狀態，以及它提供的工具）、**內建工具**（Claude Code）、**Hooks**（何時執行、在哪裡設定，不顯示指令）、**Subagents**（Claude Code 與 Grok，以及 Antigravity 與 Copilot 的自訂 agent）、**Plugins**，以及它會讀的 **指示** 和 **記憶** 檔。Harness Relay 查詢時不會送 prompt，所以不會呼叫模型：Claude Code 與 Codex 回答時會啟動它們的 MCP 伺服器，Claude Code 也會執行你設定的 hooks。Antigravity 用 `agy -p /skills`、`/hooks` 與 `/agents` 列出它的 skill、hook 與自訂 agent，這些指令不必呼叫模型、不會開對話，也不耗用額度（未登入時會失敗，只顯示一則說明），再用 `agy plugin list` 列出 plugin；它的 MCP 伺服器與指示檔則來自它會讀的檔案。Copilot 用 `copilot mcp list`、`skill list`、`instruction list` 與 `plugin list` 列出它的 MCP 伺服器、skill、指示檔與 plugin，這些指令不會開啟 session；它的 hook 與自訂 agent 則來自它會讀的檔案。Muse Code 用 `muse skills list --json` 列出它的 skill，查詢時用一個和執行時一樣、它自己的設定資料夾，所以專案的 skill（Muse 只在它信任的工作區才載入）不會列出；它的 MCP 伺服器（只列名稱）與 hook（事件與 matcher，絕不列出指令）來自它的 `settings.json`。為了列出工具，會送給 Claude Code `/usage`，這是它自己回答的指令（不花費用量，也不會留下 session）；如果你有名為 `usage` 的 skill 或指令，就不送，內建工具也就不會列出。展開這一區不會查詢，所以你可以先改不載入的設定，不必啟動 CLI。想要一步步把所有 coding agent 一起檢查一遍，可以在對話裡打 `/harness-relay-doctor`（見[用 / 挑技能](#用--挑技能)）。Claude Code 和 Codex 沒有提供指示檔清單，所以列出的是依它們的讀檔規則找到、目前存在的檔案。點檔案或有路徑的 skill 就能閱讀內容（Markdown 可切換預覽與原始內容）。

使用 Claude Code CLI 2.1.287 以上版本時，若查詢能確認實際載入的 mod，就會顯示 **Mods** 分頁，列出這些項目，包含內建 mod。勾選 mod，這個帳號的 Relay 執行就會將它排除。取消勾選可恢復載入，按**重新查詢**可確認實際載入的項目。同時列在 **Plugins** 的 mod 在兩個分頁共用同一個設定。開啟 **Plugins → 全部不載入** 時，這些已安裝的 mod 也會停用，內建 mod 仍可個別勾選。Claude Code 的內建政策防護 mod 沒有勾選框。名稱中 `@` 後面是來源，例如 `@builtin`。若自訂的 `usage` 指令或 skill 使查詢無法取得啟動清單，分頁也會隱藏。[桌面截圖](media/claude-mods-zh-TW.png) · [手機截圖](media/claude-mods-phone-zh-TW.png)

有勾選框的分頁也能讓 Harness Relay 以這個帳號啟動這個 CLI 的每一次執行（使用這個帳號的成員的回合；首席成員用這個帳號時，它的執行與把對話分類到群組）不載入其中的項目。每個帳號各自設定，因為各有自己的 skill、MCP 伺服器與 hook。分頁最上方的 **全部不載入** 會關掉這一類的全部；查詢之後，每個項目前的勾選框可以只關掉那一項（CLI 能做到時）。每次變更都會立刻儲存，分頁上會標示不載入的情形，這一區的標題會顯示總共不載入幾項。開啟 **全部不載入** 時，這個分頁裡個別的勾選會保留，取消後恢復。CLI 自己的設定檔不會被修改，所以在終端機使用它不受影響，工具庫的項目也照常提供。有項目設為不載入時，**查詢** 也會依 Harness Relay 啟動它的方式再問一次，把那時不會載入的項目標示為 **不載入**，讓你看到執行時實際拿到什麼（例如拒絕 Claude Code 的 `Bash`，它的 `Monitor` 工具也會一起消失）；勾選了但 CLI 仍然載入的項目會標示為 **仍會載入**。查詢結果裡已經沒有的勾選項目（之後被刪掉，或屬於預設工作目錄以外的專案的檔案或 skill）會在清單下方列出數量，並可一鍵清除。查詢後若改了不載入的設定，請重新查詢；再問一次時若逾時，CLI 已回答的部分仍會標示，其餘會說明沒有標示。各 CLI 能不載入哪些：

- **Claude Code**：可勾選「全部不載入」的分類可以整類停用，也能逐項勾選：skill 依名稱（plugin 指令與自訂指令也列在一起）、MCP 伺服器與它的每個工具、內建工具、指示檔、subagent（內建的也可以）與 plugin。它的 hook 沒有名稱，自動記憶是一整份，所以這兩類只能全部不載入。各類的 **全部不載入**：skill 也包括 plugin 指令與自訂指令；MCP 是它自己的伺服器都不啟動，只保留工具庫的，而個別勾選的伺服器仍會啟動，只是它的工具不提供給成員（工具庫裡同名的伺服器工具照常提供）；內建工具全部不載入後，成員只能對話並使用 MCP 工具（Harness Relay 依權限關掉的工具不論這裡怎麼設都會關掉；沒有任何能讀檔工具的成員，簡報裡不會列出工具庫的 skill）；指示檔是各層的 `CLAUDE.md` 與規則檔；記憶是它的自動記憶；hook 是設定檔與 plugin 裡的 hook；subagent 是你自己的與 plugin 的（內建的照常提供，除非你或專案有同名的 subagent 取代了它：這時那個名稱在執行中就沒有 subagent）；plugin 會關掉每個已安裝的 plugin，連同它的 skill、subagent、hook 與 MCP 伺服器。Claude Code 無法列出它的 plugin，或無法不載入它的 subagent 時（舊版 Claude Code），這次執行會失敗並說明原因，而不是照常載入。
- **Codex**：每一類都能全部不載入，也能逐項勾選：skill、你設定檔裡的 MCP 伺服器與它的每個工具、hook 與 plugin。MCP 開關也會關掉 ChatGPT apps；plugin 帶來的伺服器在 Plugins 分頁設定。指示檔是專案裡的 `AGENTS.md`，只能全部不載入：Codex 仍會讀它自己的 `~/.codex/AGENTS.md`。Hook 也包括 plugin 的 hook；plugin 會連同它們的 skill、MCP 伺服器與 hook 一起關掉。設為不載入的 skill、hook 或 plugin 若仍被 Codex 載入（不認得這項設定的舊版 Codex），這次執行會失敗並說明原因。Codex 不列出 subagent，也沒有只略過它自己 subagent 的開關。Codex 會沿用對話開始時載入的 skill 清單（包括 plugin 帶來的 skill）、指示檔與記憶，所以這些變更從新對話開始生效；MCP 伺服器、它們的工具與 hook 的變更下一回合就生效。Codex 無法列出它的 MCP 伺服器時，這次執行會失敗並說明原因，而不是照常執行它們。
- **Grok**：只能全部不載入，而且 skill、MCP 伺服器與 hook 只有從 Claude Code、Cursor 匯入的（包括專案的 `.claude/skills` 與 Claude Code plugin 的 skill，但不包括它們的 hook）。Grok 自己找到的 skill 照常載入，包括 `~/.agents/skills`、`~/.grok/skills`、專案的 `.grok/skills` 與 `.agents/skills`，以及內建的：要關掉，請在 `~/.grok/config.toml` 的 `skills.disabled` 列出名稱，Grok 自己的 MCP 伺服器也在那裡關閉。這個檔案是 Grok 的全域設定：在那裡的變更也會影響你在終端機使用 Grok，Harness Relay 不會修改它。個別項目、指示檔與它的 plugin 都沒有單次執行的開關（plugin 要在 `~/.grok/config.toml` 的 `plugins.disabled` 關閉），也沒有只略過它自己 subagent 的開關（它的 subagent 開關會連內建的一起關掉）。
- **Antigravity**：都不行。`agy acp` 沒有任何旗標或設定能讓單次執行不載入這些項目，所以它的分頁（Skills、MCP 工具、Hooks、Subagents、Plugins、指示）只顯示它會載入什麼：它的 skill（內建的、你在 `~/.gemini/config/skills` 的、專案 `.agents/skills` 的，以及 plugin 的）；`~/.gemini/config/mcp_config.json` 以及從工作目錄到 repository 根目錄之間、專案 `.agents/mcp_config.json`（或 `.agent`、`_agents`、`_agent`）的 MCP 伺服器，專案的優先（只列名稱，絕不列出它們的設定）；它的 hook，附事件、matcher 與檔案，絕不列出指令；它的自訂 agent 與 plugin；以及從工作目錄到 repository 根目錄之間的 `GEMINI.md`、`AGENTS.md` 與 `.agents/rules/*.md`。它的 hook 與 MCP 伺服器在 Harness Relay 的執行中也會執行，而且在任何沙箱之外；在完全存取以外的權限，專案自己的（以及它的 plugin）要在這一輪開始前經你允許才會執行（見[核准](#核准)）。
- **Copilot**：skill（它的 skill 工具與 skill 清單都不提供給這次執行）、MCP 伺服器（它自己的都不啟動：`~/.copilot/mcp-config.json` 裡的與內建的 GitHub MCP 伺服器；工具庫的照樣啟動，plugin 的則跟著 plugin 走，沒有略過 plugin 時仍會啟動）、記憶、hook（你在 `~/.copilot` 的：專案的 hook 照樣會執行，因為不管設定怎麼寫，Copilot 都會執行它們，所以在完全存取以外的權限，這一輪開始前會先問你）與 plugin（一個都不載入，也不載入它們帶來的東西）都能整類略過；skill 與 MCP 伺服器也能依名稱逐一略過。它的指示檔無法略過（Copilot 透過 ACP 執行時不套用 `--no-custom-instructions`：`AGENTS.md`、`CLAUDE.md`、`.github/copilot-instructions.md` 與你自己的 `copilot-instructions.md` 照常載入），它的自訂 agent 與內建工具也不行。專案自己的 MCP 伺服器（`.mcp.json`、`.github/mcp.json`）在 Harness Relay 的執行中從不載入，因為這些執行不信任任何資料夾，所以它們一律標為略過。它的分頁會列出它的 hook（你在 `~/.copilot/hooks` 與它的 `settings.json` 裡的，以及專案 `.github/hooks` 裡的），附事件與 matcher，以及它的自訂 agent（在 `~/.copilot/agents`，以及專案的 `.github/agents` 與 `.claude/agents`）。在完全存取以外的權限，專案的 hook 要在這一輪開始前經你允許才會執行（見[核准](#核准)）。
- **Muse Code**：它的 MCP 伺服器（全部，或依名稱；`muse mcp add` 寫入的也算）與它的 hook（只能全部一起，連同它的 managed hook；plugin 自己的 hook 會保留），Harness Relay 會把它們從這次執行自己的設定中拿掉；你自己的 `settings.json` 不會被改動。它的分頁是 Skills、MCP 工具與 Hooks。它的 skill（內建的、你在 `~/.config/muse/skills` 與 `~/.agents/skills` 的，以及你 Claude Code 與 Codex 的）與指示檔（它自己的規則，也就是它設定資料夾裡的 `AGENTS.md`，預設帳號是 `~/.config/muse`；沒有的話是你的 `~/.claude/CLAUDE.md`）沒有單次執行的開關。在完全存取以外的權限，Harness Relay 的執行不信任任何工作區，所以專案自己的 `AGENTS.md` 與 `CLAUDE.md`、skill 與 `.muse/hooks.json` 都不會載入；完全存取時工作區受信任，它們就會載入。
- **開源 agent** 在 Harness Relay 自己的家目錄中執行，所以只會列出專案的檔案與它們自己找到的東西。**OpenCode**：skill（全部，或依名稱）、Harness Relay 交給它的指示檔，以及 subagent（全部，或依名稱；完全存取以外本來就關閉）。**Goose**：它的 plugin（全部，或依資料夾）、plugin 啟動的 MCP 伺服器，以及指示檔（`.goosehints`、`AGENTS.md`），後兩者只能全部一起；它的 skill 無法排除。**Cline**：skill 只能全部一起，內建工具與 plugin 可以逐項；它的規則與 hook 無法排除。**OpenHands**：什麼都不能排除（會列出專案的指示、skill、subagent 與 hook）。**Pi**：它的指示檔，只能全部一起。

Grok 只有在你信任過的資料夾，才會讀專案自己的 `AGENTS.md` / `CLAUDE.md`、skill、MCP 伺服器與 hooks。資料夾尚未信任時，Grok 卡片會標示出來；團隊裡有 Grok 成員時，團隊編輯器的工作目錄下方也會提示。在這種資料夾開始一個有 Grok 成員的新對話時，會先問你：**信任並開始**、**不信任，直接開始**或 **取消**。Grok 是以整個專案決定信任：工作目錄在 git 儲存庫裡時，被信任的是儲存庫的根目錄（解析連結後），確認時也會這樣說明。按 **信任這個資料夾** 會先請你確認這個資料夾，再用和 `grok --trust` 相同的方式記錄（在 `~/.grok/trusted_folders.toml`，或 `$GROK_HOME`）。請只信任你信任的專案：信任後 Grok 也會執行專案的 hooks。工具庫的項目不管有沒有信任都會提供給 Grok。**重新查詢** 會更新結果（結果保留一分鐘）。

設定的分類在左側，捲動時會留在畫面上（手機上排成卡片上方的一列，放不下時可以橫向捲動），目前顯示的分類會標示出來。每張卡片的標題也連到自己，可以加入書籤；連到某張卡片時會先切到它所在的分類。app 其他地方的連結會直接打開對應的設定。**常用 App** 在 **App 連線**（`#/settings/apps`），**工具庫**在**進階**（`#/settings/tools`）；在其中一邊打到一半的內容，切到另一邊再回來仍然留著。它們的每一列也各有自己的網址，會切到它的分類、展開它，並捲到畫面頂端：`#/settings/apps/<列>` 用於 `mail`、`calendar`、`teams`、`slack`、`drive`、`notion`、`heptabase`、`obsidian`、`github`、`browser` 與 `computer`，`#/settings/tools/<列>` 用於 `mcp`、`skills`、`memory`、`jobs`（背景工作）、`ui`（互動式回覆）、`hooks` 與 `checks`（團隊檢查預設）。app 裡指向某個服務或某一列的連結都會直接開到那一列：使用導覽的**安裝 Cua** 與對話的電腦面板開到電腦（Cua），使用導覽的**開啟背景工作設定**開到背景工作，自動任務的**前往設定**開到郵件或行事曆（回到草稿的連結在分類上方），Notion 或 Heptabase 登入完成的頁面也回到它那一列。

### Subagent 與 workflow

大多數 CLI 都能把回合的一部分交給它自己的 subagent，在另一個 context、用它自己的模型完成，有的還能執行一整套由 subagent 組成的 workflow。每個帳號的框（開源 agent 是它的卡片）在它自己載入的內容旁，有 **Subagent 與 workflow**，決定 Harness Relay 以這個帳號啟動它時可以做什麼；只套用在這些執行，不會修改 CLI 自己的設定，一改就會儲存：

- **讓它使用自己的 subagent（包括內建的）**：預設開啟。Claude Code、Codex、Grok、OpenCode、Goose、Cline 與 OpenHands 有這個開關。完全存取以外，Harness Relay 一律關閉 Codex（Codex 0.170.0 之前，它們會失去沙箱的受保護路徑）、Grok（它們在背景執行，完成後會喚醒它，這還需要實際確認）、OpenCode（subagent 的提問永遠到不了你面前）、OpenHands 與 Cline（它們不經詢問就行動）的 subagent：這些 CLI 的開關只在完全存取的對話裡有作用。Antigravity、Copilot 與 Muse Code 沒有能單次關閉的開關，所以它們的 subagent 保持開啟，框裡會說明。Antigravity 的 subagent 無法問你任何事：在完全存取以外，它們需要你核准的呼叫會等一分鐘，然後在沒有卡片的情況下被拒絕，所以 Harness Relay 會要 Antigravity 的 agent 自己做這類呼叫。Pi 沒有 subagent。在你自己的模型伺服器上，Goose 一次只跑一個 subagent。
- **讓它執行 workflow**（Claude Code 與 Grok）：預設關閉。workflow 是一次執行多個 subagent 的腳本，可能用掉很多 token。Claude Code 的在完全存取以外會先以一般的核准卡詢問你（卡片不會說它要執行什麼），完全存取時直接執行；打開 workflow 時，一回合可能為它的背景工作等到回合的時間上限。Grok 的背景 workflow 與 deep research 不論開關怎麼設，完全存取以外都和它的 subagent 一樣關閉。**Ultracode** 讓 Claude Code 為每個實質的任務規劃一個 workflow，保留成員的推理強度；需要先開啟 workflow。

agent 從不使用它的 CLI 自己的提問表單（Claude Code、Codex、Grok、Copilot 與 OpenCode 的都已關閉）：它們會在回覆裡問你，團隊會等你回答。Antigravity、Grok 與 Muse Code 會被要求在結束回覆前等它們的 subagent 完成，因為那時還在跑的部分會遺失。

### 工具庫：MCP 伺服器、skill 與記憶

開啟**設定 → 工具 → 工具庫**。這裡有九列，預設都是收合的。依工作需要展開 **MCP 伺服器**、**Skills**、**記憶**、**[背景工作](#背景工作)**、**[互動式回覆](#互動式回覆)**、**[省 Token 優化](#省-token-優化)**、**[動作安全護欄](#動作安全護欄)**、**Hooks** 與**團隊檢查預設**；每一列都有自己的網址，打開就會展開它（`#/settings/tools/<列>`：`mcp`、`skills`、`memory`、`jobs`、`ui`、`cost`、`guard`、`hooks`、`checks`）。（[長期記憶](#長期記憶)屬於[首席成員](#首席成員)。）你選的成員會拿到工具庫的項目，也會載入各 CLI 自己的設定。

有登入的 CLI 保有它自己資料夾裡的設定（預設帳號是你的 `~/.claude`、`~/.codex/config.toml`、`~/.grok`、`~/.gemini`、`~/.copilot` 與 `~/.config/muse`），這個資料夾會隨 [設定 → 進階 → 成員的工作紀錄](#成員的工作紀錄各-cli-自己的資料夾與-agentsview) 或帳號移動；但不論資料夾或帳號，有些 CLI 仍會自己讀你家目錄的部分內容（例如 Grok 與 Codex：讀 `~/.agents/skills` 的 skill）。「設定 → 成員 → 該 CLI」列出每個帳號會載入的 skill、MCP 伺服器與 hook，也標出在那裡設成不載入的。開源 agent 則用 Harness Relay 自己的設定資料夾。變更從成員的下一回合開始生效。

- **MCP 伺服器**：按 **新增 MCP 伺服器**，取一個名稱（英文字母、數字、`_` 和 `-`），再選 **本機指令**（stdio：指令、每行一個參數、環境變數）或 **網址**（Streamable HTTP，可加 HTTP 標頭）。環境變數和標頭的值通常是 token，會跟 API key 一樣存進系統的金鑰儲存區，頁面上只顯示遮蔽後的值；編輯時把值留空就會保留原本的值。工具呼叫和其他動作一樣受對話權限限制：權限範圍以外的會在對話中詢問你（對話設成自動拒絕時則直接拒絕）。
  - **需要登入的伺服器。** 要求登入的 HTTP 伺服器（MCP 的 OAuth 授權：Linear、Notion、Atlassian 等）可以在它那一列登入，不必把 token 填進標頭：按 **登入**。Harness Relay 會問伺服器要到哪裡登入，在那裡註冊自己（名稱是「Harness Relay」），並在新分頁打開登入頁面（桌面版則在你的瀏覽器）；你允許之後，分頁會回到 Harness Relay，那一列會顯示 **已登入** 與時間。登入頁面不在伺服器的授權伺服器自己的主機上時，那一列會先說你會在哪裡登入（「你會在 … 登入，它不是 …」）：**繼續** 才打開，**取消** 什麼都不打開。只有在你預期是那個頁面時才繼續：冒充的伺服器可以藉此拿到你在別的服務的登入。不要求登入的伺服器會這麼說，無法登入的會說明原因（Harness Relay 需要伺服器的授權伺服器支援 PKCE 與動態用戶端註冊；別處的伺服器，登入卻指向這台電腦或你的區域網路時會被拒絕，所以區域網路上的伺服器請改在它的標頭填 token）。授權伺服器不支援動態註冊的伺服器（例如 GitHub 的 `https://api.githubcopilot.com/mcp/`）會這麼說，也會說還是可以怎麼用：用這個服務給的權杖（GitHub 的話是 personal access token），按 **編輯**，加一個 HTTP 標頭，名稱 `Authorization`，值 `Bearer <你的權杖>`。在另一台電腦上的瀏覽器（例如 codespace）登入時，把登入頁面最後停在的網址貼到那一列顯示的欄位，和[需要登入的行事曆](#harness-relay-的工具瀏覽器郵件與行事曆)一樣。它的更新權杖（refresh token）存在你的憑證儲存區，從不顯示；每一回合，拿到它的成員會在它的 `Authorization` 標頭收到一個很快就到期的存取權杖（取代你填的同名標頭）。它的登入失效時（被撤銷或過期），這一回合不會給這台伺服器，回覆會說明，那一列則顯示 **需要重新登入**：按 **重新登入**。**登出**、移除伺服器或改它的網址或傳輸方式，都會刪除它的權杖（伺服器能撤銷時也會撤銷）：編輯表單會這麼說。重新登入時，被取代的權杖也會撤銷。
- **Skills**：輸入有 `SKILL.md` 的資料夾，或包含多個 skill 的資料夾（例如 `~/.claude/skills`），按 **加入**。找到不只一個 skill 時，會列出裡面所有 skill（資料夾本身，以及往下兩層內的 skill 資料夾），勾選要加入的，也可以篩選後 **全選**。這些 skill 是加在各 CLI 自己的 skill 之外：CLI 本來就會讀的 skill（Grok 與 Muse Code 會讀 `~/.claude/skills`，Claude Code 在它平常的家目錄時也會）不管有沒有加到這裡都能用；加到這裡則讓每種 CLI 都能用，並能選擇給誰。每位成員的說明會列出 skill 的名稱和用途（取自 `SKILL.md` 開頭的 front matter），需要時 agent 會自己讀那個 `SKILL.md`。`SKILL.md` 不見了、或名稱和另一個 skill 重複的會被標示出來，不會提供給 agent。
- **記憶**：放進每個對話成員說明裡的筆記，例如你的偏好和專案慣例。**所有成員** 每個人都收到；每個 CLI 的選項（**Claude Code**、**Codex**、**Grok**、**Antigravity**、**Copilot**、**Muse Code**、**OpenCode**…，以及所有已連線的自訂 ACP 成員）只給該 CLI 的成員，接在共用記憶後面。

在 MCP 伺服器的編輯表單、已加入的 skill 那一列或 **推薦情境工具包** 內任一已套用項目，展開 **預設提供給**（以及 **常用 App** 中包含登入後 Notion、Heptabase 的 **可使用此工具的成員**），選擇哪些 CLI 的成員可以使用。成員清單會動態包含所有內建 CLI 與已連線的自訂 ACP 成員。可以選全部 CLI（新增項目的預設值）、其中幾種、**按情境自動掛載**（預設不開啟以省 token，由首席成員於適合的任務自動掛給對應成員），或全部取消勾選（只有在團隊設定裡手動勾選的成員會拿到）。舊項目會保留加入時的設定：新加入的自訂 ACP 成員預設不會自動取得既有工具權限，須由你手動勾選；移除自訂 ACP 成員時，其所有授權與個別記憶會自動清除。要針對單一成員調整，見[團隊成員](#團隊成員)的 **工具**。

展開 **Hooks** 可設定新對話和新自動任務的預設 hook。展開**團隊檢查預設**可編輯受保護路徑、commit 格式與檢查指令，或請首席成員依你手上這類專案寫出來（**請首席成員撰寫規則**：分開放在 **Hooks** 的 hook 它不會動）。兩列各有自己的儲存按鈕。詳見[團隊檢查](#團隊檢查)。

#### 背景工作

**背景工作**是工具庫的第四列，預設開啟：**讓成員啟動背景工作**會一直勾著，直到你取消勾選並按這一列的**儲存**，存下的選擇會保留；在那之前，環境變數 `RELAY_BACKGROUND_JOBS=off` 會讓它保持關閉，這一列也會這樣說明。這一列有自己的網址 `#/settings/tools/jobs`，打開就會展開它（使用導覽的**團隊工作時**有**開啟背景工作設定**）。開啟後，可以修改檔案的對話裡的成員會拿到 Harness Relay 的 `job_start` 工具（Grok、Muse Code、Goose、Cline、OpenHands 與 Pi 只有完全存取時才有，和它們拿到 Harness Relay 其他工具一樣）：把要跑很久的指令（訓練模型、很長的測試、跑分）交給 Harness Relay，在成員的回合之外執行，這一回合可以先結束。成員回覆裡的卡片會顯示指令、在哪裡執行、跑了多久、目前的輸出，以及**停止**。結束時，卡片會說它怎麼結束，如果它在結果資料夾留下 `metrics.json` 也會顯示內容；Harness Relay 會送出一則自己的訊息，標著**Harness Relay 送出**，`@` 啟動它的成員，告訴它工作怎麼結束和輸出的最後一段：這會叫醒成員，讓它接著做（看結果、修正、再跑下一輪）。團隊正在工作、在等你回答，或被沒通過的團隊檢查擋住時，這則訊息會跟你的訊息一樣在佇列裡等。在一般對話、自動任務的對話和專案的對話裡都一樣：被叫醒的是啟動工作的那個對話裡的成員。

- 低於**完全存取**時，每次啟動都會先問你，跟會改變東西的工具一樣（**本對話都允許**讓這個對話的成員不必問就能啟動，沒人看著的自動任務執行也可以；**替我核准**則由首席成員審查）。工作在 Harness Relay 自己的沙箱裡執行：讀得到工作目錄但不能修改，只能寫入自己的結果資料夾（`$RELAY_JOB_OUT`，在 Harness Relay 的資料資料夾裡）和暫存資料夾，而且沒有網路，所以成員要先在自己的回合裡裝好需要的東西；這個沙箱無法啟動時，卡片會顯示**無法執行**（**設定 → 進階 → 沙箱**可以安裝它需要的東西）。**完全存取**時不經沙箱，跟成員一樣。唯讀對話沒有背景工作。
- 每個對話同時最多跑 2 個、整台電腦最多 4 個；每個到時間上限就會停止（預設 1 小時，成員可以指定別的，最多 24 小時）。完整的輸出保存在結果旁邊的 log 裡（前 10 MB）。
- 每次結束都會叫醒成員多跑一輪，用掉你的方案額度或金鑰：在你沒有傳訊息的情況下連續叫醒 10 次後，對話會說明（等團隊當時正在跑的回合做完；這期間你傳了訊息就不會），直到你傳訊息前都不再叫醒：側邊欄顯示 **交還給你**，你也會像需要你時一樣收到通知。這期間結束的工作會等你，你按 **讓團隊繼續** 或傳訊息時一起交給團隊。成員可以要求不叫醒，你在卡片上停止的工作也不會叫醒任何人。
- 上面這些數字是預設值：可在 **設定 → 進階 → 執行上限與環境參數** 即時調整（或用伺服器啟動時讀取的環境變數 `RELAY_JOBS_PER_CHAT`、`RELAY_JOBS_RUNNING`、`RELAY_JOB_MAX_HOURS`、`RELAY_JOB_WAKES_IN_A_ROW`；啟動環境變數設定方式見[桌面 app](#桌面-app)，範圍見[開發者指南](developer-guide.zh-TW.md#環境變數)），這一列會顯示目前生效的值。
- 背景工作不會比 Harness Relay 活得久：它停止（或桌面 App 更新，更新會等它們）時，還在跑的工作都會停止，卡片上會說明。刪除對話會停止它的工作並刪掉結果。在 Windows 上，只有伺服器在 WSL2 裡執行時才能用（桌面 App 預設就是這樣，見[它的伺服器在 WSL2 中執行](#它的伺服器在-wsl2-中執行windows)），和在 Linux 上一樣；伺服器在 Windows 本身執行時不能用，那裡沒有給它們的沙箱（這一列會這樣說明）。

#### 互動式回覆

**互動式回覆**是工具庫的第五列，預設開啟：**讓成員以互動卡片與畫面回覆**會一直勾著，直到你取消勾選並按這一列的**儲存**，存下的選擇會保留；在那之前，環境變數 `RELAY_GENERATIVE_UI=off` 會讓它保持關閉，這一列也會這樣說明。這一列有自己的網址 `#/settings/tools/ui`，打開就會展開它。十一個 CLI 的成員全都支援，即使在唯讀對話裡也不需要額外設定：

- **互動卡片**：當結構化視覺或點選比打字更清楚時，成員可以直接回傳指標卡、原生圖表（長條、折線、面積、圓餅、甜甜圈）、可排序與搜尋的表格、方案比較矩陣、時間軸、分頁、即時試算器（滑桿、開關與即時公式，完全不執行外部腳本），或決策卡（單選／多選、輸入欄、滑桿、排序）。
- **探索與決策分流**：用來試算或探索資料的卡片不會暫停團隊。決策卡會像提問一樣暫停團隊等你回答（卡片帶有藍色左邊框，輸入框上方也會出現提醒）；送出後會在對話留下一則好讀的摘要並喚醒提問的成員（平行模式下，其餘仍在等你的成員會繼續等待）。你也可以隨時把卡片切換成純文字，或直接在輸入框打字回應。
- **互動畫面與圖表（HTML 畫布、SVG、Mermaid）**：當內建卡片表達不了自訂模擬或視覺圖解時，成員可以回傳單一獨立的互動畫布、SVG 向量圖或 Mermaid 圖表，在完全不能連網的沙盒中執行、自動跟隨淺色或深色主題，並在對話旁、應用程式預覽同位置的統一側邊面板檢視，寬度也和它一樣：拖曳兩者之間的分隔線可以調整寬度（對話至少保留 360 像素，按兩下恢復預設寬度；隨時也可從 **⋯ → 互動畫面** 重新開啟）。支援 **預覽／檢視程式碼／編輯** 切換（可直接修改並即時套用預覽、還原原版或標記 `@成員` 接手）、跨回合版本切換（`v1`、`v2`…）、**自適應／平板／手機** 寬度或圖表縮放、複製與下載（HTML／SVG／2× PNG）、**全螢幕**，以及執行錯誤一鍵 **請 @成員 修正**。按 **圈選提問** 可點選元件或拖曳框選、立即預覽圈選截圖、用文字或麥克風語音輸入提問並標記 `@成員` 討論或請成員調整（按 **重選** 清空所有選取框）；送出後會在對話泡泡內直接顯示你的提問與圈選區域截圖，成員回覆更新版本時已開啟的側邊面板會自動同步到最新版。畫布只能把草稿帶入輸入框或提出建議回答等你確認，絕不會自行送出訊息。
- **安全與紀錄**：互動卡片絕不會取代密鑰卡、核准卡或待送出匣，也不會向你要密碼。搜尋或複製對話時會包含卡片文字；從提問回覆建立分支後，可以在分支裡重新回答那張決策卡。

#### 省 Token 優化

**省 Token 優化**是工具庫的第六列（`#/settings/tools/cost`），預設開啟，直到你在這裡調整並按**儲存**（或於啟動時以 `RELAY_COST_PROXY`、`RELAY_WORKSPACE_INDEX`、`RELAY_WORKSPACE_INDEX_MIN_FILES`、`RELAY_WORKSPACE_INDEX_MAX_FILE_KB` 與 `RELAY_WORKSPACE_INDEX_MAX_FILES` 覆寫）。變更從下一回合起立即生效，無須重啟伺服器：

- **本機工具輸出壓縮代理**（預設**中度**）：將所有支援自訂端點的 CLI、五個開源 agent（OpenCode、Goose、Cline、OpenHands、Pi）與 `backend` 認證模式的客製化 ACP 使用 OpenAI／Anthropic／xAI API 金鑰的回合，以及預設 Claude Code、使用 OpenAI API 金鑰的 Codex 與第一方 Grok 回合，導經僅監聽 `127.0.0.1` 的本機代理。每段新工具輸出只在首次出現時壓縮一次並依內容雜湊鎖定，絕不破壞先前輪次的 Prompt Cache。會將重複或編輯後行號偏移的重讀檔案（含 Cline `read_files` 等 JSON 包裝格式）折疊為跨工具指標、精簡通過的測試紀錄（保留失敗與總結）、將重複 `grep` 路徑分組，並在**重度**模式下摘要大型同構 JSON 陣列。錯誤輸出絕不修改。每當成員回合在成功的請求中實際省下工具輸出字元，[問題用量明細](#問題用量明細)就會在該成員下方顯示**省 Token 優化**列（壓縮處數、跨工具指標次數、快取前綴穩定度與保守估計的 `省 ~N` 輸入 token）與頁尾的**估計節省輸入**列。**限制**：第一方 Codex ChatGPT OAuth（`chatgpt.com/backend-api/` 混有非推論控制面 API）、Antigravity（Google 私有 Cloud Code／Gemini 協議與消費者登入政策要求直連）、第一方 GitHub Copilot（無第一方 base URL 覆寫，僅 BYOK 自訂端點可走代理）、Muse Code（Meta 專屬 Model API）與 `own` 認證模式的客製化 ACP 維持直連。
- **唯讀 `workspace_index` SQLite 工具**（預設**開啟**、最少 10 檔門檻、單檔上限 2048 KB、最多 10,000 檔）：於記憶體增量維護工作區 `files`、`symbols`（TS/JS、Python、Go、Rust）與 `headings`（Markdown／JSON／中繼資料）索引，讓達檔案門檻的工作區可一次完成跨檔結構、排序統計或大量符號查詢，同時在極小資料夾自動不掛載以避免白付 MCP schema 成本。強制唯讀 `SELECT` 查詢並跳過符號連結、`.env`／金鑰檔與受保護路徑。
- **哪些問題能最大化省 Token**：反覆「修改 → 重讀同一批檔案 → 跑大量通過的測試」的多輪除錯與重構迴圈、跨檔 grep／符號查詢（10 檔以上），以及在支援路由上進行的多工具呼叫長對話（已壓縮的工具輸出會在後續每次 API 呼叫持續重用）；單輪純問答或首次讀取全新檔案則本來就幾乎不會觸發壓縮。

#### 動作安全護欄

**動作安全護欄**是工具庫的第七列（`#/settings/tools/guard`），讓你為所有對話設定通用的萬用字元安全規則（例如 `*refund*`、`*deploy*`、`*delete*`、`*mail*send*`、`*browser_click*`），嚴格收緊高風險動作的核准把關：

- **一律必須你親點（`send` 等級）**：設為「一律由我確認」的啟用規則會優先於**替我核准**、對話已儲存的**本對話都允許**規則，甚至在**完全存取**下也對 Harness Relay 內建工具（郵件、行事曆、瀏覽器、Teams、Slack、Google Drive、Obsidian、固定指令）生效。完全存取下的 CLI 原生 shell 指令與第三方 MCP 伺服器不經過 Harness Relay 核准流程，高風險流程建議維持**可編輯＋替我核准**。
- **收件匣跨對話集中簽核**：所有對話中等待你確認的待送出匣動作，會集中顯示在頂端鈴鐺**收件匣 → 需要你處理**分頁最上方，附帶重點欄位預覽與單筆／批次**核准並送出**與**捨棄**，不必逐個切換對話處理。
- **近期稽核紀錄與外部事件通道**：在動作安全護欄內展開**近期操作紀錄**即可檢視或複製 JSON 格式的護欄異動、攔截、簽核與外部事件稽核紀錄。若要把外部表單、Stripe／GitHub／LINE Webhook 或通訊橋接導入對話，請打開**設定 → 進階 → 外部事件與通訊通道**（`#/settings/channels`）：直接接收預設僅限本機 loopback，需要接收外網服務時可一鍵開啟**外網公開接收（隔離通道）**（`cloudflared` 或 `tailscale funnel :8443`），透過獨立隔離埠運作絕不暴露主服務（`:8787`），並支援每通道獨立 Bearer 權杖與選填的平台 HMAC 簽章密鑰（存於系統金鑰庫）。

### 常用 App

開啟**設定 → 工具**，頁面上依序分為三個區塊：**推薦情境工具包**（尚未套用任何推薦項目且未手動收合時自動展開，已套用後預設收合）、分為四組的**常用 App**，以及自訂**工具庫**（MCP 伺服器、Skills、記憶、背景工作、互動回覆、省 Token 優化、Hooks 與團隊檢查）。

#### 推薦情境工具包

不必自己四處找 skill 和 MCP 伺服器：**推薦情境工具包**整理出十二組經過安全審核的 AI-native 工作流程工具包，可由工作情境下拉選單快速切換——**軟體開發與發佈**、**產品規格與原型設計**、**行銷、文案與影音內容**、**深度研究與學習**、**資料工程、分析與 AI 建模**、**財務對帳與法務審閱**、**投資與市場研究**、**客戶溝通與營運**、**招募與人資**、**遊戲開發與 3D 建模**、**硬體設計與嵌入式系統**，以及**資安防護與應用安全**。

- **四類審核過的工具**：隨 App 打包的純 Markdown 離線技能（`SKILL.md`，改編自經審核的 MIT／Apache-2.0 主流開源技能庫並補齊第一方流程，詳見 `THIRD_PARTY_NOTICES.md`；部分技能附帶零外部相依的 Node.js 24 離線驗證腳本，可於**預覽 → 沙盒驗證腳本**檢視原始碼後由你點擊**加入固定指令**，寫入並以 SHA-256 鎖定程式碼指紋，僅在無網路沙盒與指紋有效時執行）、官方第一方 HTTPS MCP 伺服器（7 個免金鑰唯讀伺服器 **Context7**、**DeepWiki**、**Hugging Face**、**Microsoft Learn**、**CoinGecko**、**Microchip** 與 **Autodesk**，以及 61 個支援 OAuth 2.1 動態註冊登入的 **Figma**、**Framer**、**PostHog**、**Mixpanel**、**Amplitude**、**Canva**、**Webflow**、**Sanity**、**Klaviyo**、**Mux**、**Semrush**、**Quartr**、**Morningstar**、**FactSet**、**PitchBook**、**Granola**、**Fireflies.ai**、**Intercom**、**Calendly**、**Greenhouse**、**Stripe**、**Ramp**、**Mercury**、**PayPal**、**Square**、**Atlassian**、**Vercel**、**Netlify**、**Datadog**、**Honeycomb**、**GitLab**、**Cloudflare**、**Cloudflare Radar**、**Cloudflare 稽核日誌**、**Socket**、**Chainguard**、**Expo**、**BrowserStack**、**RevenueCat**、**LaunchDarkly**、**Dagster+**、**Neon**、**Supabase**、**Prisma**、**Espressif**、**Nordic Semiconductor**、**Miro**、**MotherDuck**、**Hex**、**Airtable**、**monday.com**、**ClickUp**、**OpenAlex**、**Linear**、**Sentry**、**Notion**、**Heptabase**、**Meshy 3D**、**Tripo3D**、**Spline 3D** 與 **Scenario**）、Harness Relay 內建沙盒工具組（**瀏覽器**、**GitHub**、**郵件**、**行事曆**、**Google Drive**、**Obsidian**、**Slack**、**Teams**），以及 27 個官方本機 CLI（`gh`、`eas`、`xcrun`、`adb`、`firebase`、`docker`、`duckdb`、`uv`、`dbt`、`mb`、`ffmpeg`、`manim`、`hyperframes`、`blender`、`godot`、`pandoc`、`kicad-cli`、`openscad`、`pio`、`verilator`、`semgrep`、`trivy`、`gitleaks`、`osv-scanner`、`syft`、`promptfoo`、`garak`，偵測安裝狀態並標示沙盒相容性與官方安裝指南；其中 7 個可獨立驗證的官方 CLI `gh`、`duckdb`、`pandoc`、`uv`、`metabase`、`eas`、`firebase` 支援於 Harness Relay 專用 `clis/` 資料夾內**一鍵安裝**與**移除**，採鎖定版本與 SHA-256 校驗／`--ignore-scripts`，絕不自動安裝、不更動系統 PATH，也絕不移除使用者本機系統已安裝的 CLI）。
- **首次使用引導、建立流程捷徑與工具建議**：第一次開啟 Harness Relay 時，流程會依序帶你「加入成員 → 開始第一個問題」（兩步驟）。在尚未套用任何情境工具且未關閉提示前，**新對話**、**新自動任務**與**新專案**頁面上方仍會顯示可關閉的**挑選情境工具包**捷徑，點擊直達設定並保留原草稿返回。如果找不到想用的官方 MCP 或情境，可點安全原則下方的**建議工具或情境**，直接打開「告訴我們哪裡不順」並切換到**建議**頁籤寄信給開發者。
- **預設按需自動掛載（省 token）**：點**一鍵套用此情境（按需）**或單獨套用項目，會把工具加入工具庫但不在無關對話佔用 token；遇到適合的任務時，首席成員會自動將該工具掛給對應成員。你隨時可以在**按需**與**常駐**之間切換、移出工具庫，或按**停用推薦**讓自動組隊不再提議；原本手動新增自訂 MCP 與本機 skill 的功能完全保留。
- **自動組隊即時動態推薦**：不需要一開始就全部預先套用。自動組隊規劃時，若首席成員發現有最多 3 項尚未套用且未被停用的目錄工具很適合這題，會在團隊設計結果卡片**內部**確認按鈕上方顯示**建議搭配這個情境的工具**。若本次組隊後選的是**直接開始回答**（`autoConfirm`），所有有效的建議工具會直接以按需模式套用並掛給對應成員後立即開始回答，不暫停、不發通知，也不會出現在專案看板的**待我處理**；若選的是**等我確認團隊**，團隊設計結果會自動保持展開讓你在卡內預覽並勾選／取消工具，同時照常發出「等你確認團隊」通知並出現在專案看板的**待我處理**，按**確認團隊**時僅將勾選項目以按需模式套用進第一輪。
- **安全、內嵌編輯與不做自動升版**：Harness Relay 不會從遠端抓目錄，也不會在背景自動升版或覆蓋技能。推薦技能在套用時只會一次性寫入 `<dataDir>/skills/<slug>/SKILL.md`，你修改過的內容會永久保留；點任何技能的**預覽**即可檢視排版或原始 `SKILL.md`，套用到工具庫後還能直接在視窗內切到**編輯**修改存檔（已自訂的推薦技能也可按**還原為預設**回復為內建離線版本）。官方 OAuth MCP 須完成登入後才會交給成員，內建工具組則須先連線才會授權。

在推薦情境工具包下方，**常用 App** 同頁列出四組服務。**郵件與行事曆**分別管理郵件及行事曆帳號。**團隊通訊**包含 Microsoft Teams 與 Slack。**文件與筆記**包含 Google Drive、Notion、Heptabase 與 Obsidian。**開發與瀏覽**包含 GitHub、瀏覽器與電腦（Cua）。展開 Teams 即可直接用 Microsoft 帳號登入。Slack 可按**連結**選擇 Claude 或 Codex，也可在**從 Relay 傳送訊息**設定直接發文。使用 Notion 或 Heptabase 時，按該服務那一列即可開始登入。

| App | 在聊天中可以做什麼 |
| --- | --- |
| 郵件 | 選 **Gmail**、**iCloud 郵件**、**Outlook** 或**其他信箱**連結信箱。Gmail 與 Outlook 提供免 OAuth 快速連結（Claude／Codex 託管連接器、Gmail 應用程式密碼、Outlook Microsoft Graph 裝置登入）與直接 OAuth 2.0 兩種方式。可請助理搜尋郵件或儲存草稿；外寄郵件會等你按**確認寄出**才寄出。 |
| 行事曆 | 可選 **Google Calendar**、**iCloud 行事曆**、**Outlook** 或**其他（CalDAV）**。支援透過 Claude／Codex 託管連接器、唯讀 HTTPS **iCal（`.ics`）**訂閱連結、Outlook Microsoft Graph 裝置登入或直接 OAuth 2.0 連線。你可以請助理列出活動或建立會議；邀請會在待送出匣等你確認。 |
| Microsoft Teams | 用工作或學校帳號直接連結 Relay，勾選可列出團隊、頻道和讀取近期頻道訊息的助理。需要發文時可另行授權，在待送出匣逐則確認。 |
| Slack | 選擇在 Claude 或 Codex 開啟 Slack，選取自己的工作區，確認要求的權限（可能包含傳送訊息）。組織可能需要管理員核准。工具庫中如果已有 Slack 連線，可按 Slack 這一列的**管理**，重新登入或登出。 |
| Google Drive | 可透過 Claude／Codex 託管連接器或本機已登入的 Google Workspace CLI（`gwscli`）免 OAuth 唯讀搜尋與讀取檔案，或於下方選擇直接**用 Google 登入**（搜尋與讀取，或在你核准後建立及編輯 Google 文件）。 |
| Notion | 授權工作區以使用 Notion 工具。授權頁會說明要求的存取權。 |
| Heptabase | 授權知識庫，使用 Heptabase 的工具讀寫其中的內容。 |
| Obsidian | 可在執行 Relay 的電腦上連結一個或多個筆記庫。獲得授權的每位助理都能列出所有已連結筆記庫中的資料夾、讀取 Markdown 筆記，並提議修改。要解除某個筆記庫的連結，請使用該完整路徑旁的按鈕。筆記會留在磁碟上。 |
| GitHub | 列出儲存庫的拉取請求。展開 GitHub 可安裝 GitHub CLI、使用畫面上的代碼登入，或管理已登入的帳號。 |
| 瀏覽器 | 預設即開放給所有成員使用，讓助理一開始就能開啟網頁與擷取畫面（可在**可使用此工具的成員**調整或停用）。「要啟動的瀏覽器」可指定執行檔。 |
| 電腦（Cua） | 安裝 Cua 後，選擇哪些助理可以使用同一個工作目錄的對話共用的 Linux 桌面：截圖、點擊、打字與執行指令，你在對話中觀看並可接手。見[對話的電腦](#對話的電腦cua)。 |

要在 Claude 連結 Slack，請用與 Relay 的 Claude Code 相同的 Claude 訂閱帳號。使用 Codex 時，在該帳號的 ChatGPT 工作區安裝外掛、授權，再到 Relay 建立新對話。在供應商頁面授權 Slack 後，請回到 Relay。Slack 列會分別顯示 Claude 與 Codex 的狀態，以及目前查詢的帳號。Claude 顯示已連結時，代表 Claude Code 回報連線成功。Codex 顯示可使用時，代表該 App 已啟用且可呼叫；按**重新檢查連線**或從供應商頁回到 Relay 時，Codex 會透過該服務唯讀查詢自己的個人資料。顯示**已在 Codex 連結**表示已通過需要登入的查詢，狀態回應不包含個人資料。要核對授權的工作區或帳號，可在 Codex 的**設定 → 外掛（Plugins）**開啟該 App，查看已連結帳號。若未授權就關閉頁面，可按**重新檢查連線**更新兩個供應商的狀態。已連結的供應商會顯示解除連結的選項。使用 Claude 時，請前往連接器管理頁移除服務。若使用 Codex，請在該 App 的已連結帳號中選取帳號後解除連結，再回到 Relay 確認結果。移除帳號授權後，該 App 仍可能顯示為可使用。若查詢失敗，狀態會顯示無法確認。另一個供應商與 Relay 的直接連線各有自己的權限。若要檢視 CLI 載入的工具，請打開該助理的設定、選擇帳號，在 CLI 自行載入的工具清單中按「查詢」。Claude Code 查看「MCP 工具」，Codex 查看「Plugins」。若 Codex 沒有列出該 App，請檢查該帳號的外掛目錄。所選服務會收到你請它讀取的內容，適用你自己的方案與工作區規則。這些連結不使用 Relay 發行者的 API 憑證。

**在 Relay 新增或編輯 Google 文件**

1. 到**設定 → 工具 → 登入設定（OAuth 2.0）**，選 **Google**，可點**開啟 Google Cloud Personal Mode** 捷徑並匯入下載的桌面版 `client_secret.json`（僅於瀏覽器本機解析），或手動輸入用戶端 ID 與用戶端密碼並儲存。若還沒設定 Google 用戶端，可在 **Google Drive** 按**設定 Google 登入**，開啟同一處設定。在該專案啟用 **Google Docs API**，即可建立文件或依 ID 編輯文件。若也要透過 Drive 直接連線依檔名搜尋或讀取檔案，再啟用 **Google Drive API**。郵件與行事曆的直接連線也使用同一個 Google 用戶端，更換後既有帳號需要重新登入。配額與可能的費用歸該專案。
2. 展開 **Google Drive**。新帳號預設為搜尋與讀取。若要寫入，可選「搜尋與讀取、新增及編輯 Google 文件」，也可只選新增及編輯。按一次**用 Google 登入**即可授予所選權限。若帳號已唯讀連結，可在該帳號那一列按**開啟文件新增與編輯**。Drive 的直接搜尋與讀取使用唯讀權限，編輯時 Google 會另行要求存取 Google 文件的權限（`https://www.googleapis.com/auth/documents`）。在**選擇成員以啟用工具**勾選你的助理。[Google 文件 API 權限說明](https://developers.google.com/workspace/docs/api/auth?hl=zh-tw)
3. 請助理起草 Google 文件，或提供文件連結並指明要替換的原文。每次編輯可替換內文段落中一段只出現一次的文字，必要時可指定文件分頁。替換的內容是純文字，會沿用周圍的格式。若要在同一段文字內套用不同格式，請直接在 Google 文件編輯。Relay 的文件工具僅支援 Google 文件的文字；試算表或簡報請在 Google 試算表或 Google 簡報編輯。
4. 在聊天中核對 Google 帳號和標題。新文件會顯示完整的提議文字。編輯時會列出修改前後的文字，點選文件標題即可開啟既有文件的目標分頁。按**建立文件**或**儲存變更**套用預覽中的內容，或按**先不要**取消。每次寫入都要經過你確認，包括「完全存取」模式。如果文件版本已變更，請助理重新產生預覽。若 Google 已建立檔案但未能加入內文，可從卡片上的連結開啟檔案確認。

在 Drive 列按**管理**。每張帳號卡都會顯示電子郵件地址與目前權限。唯讀帳號可按**開啟文件新增與編輯**，由 Google 再次請你授權。每次新增或編輯前，你都會在 Relay 預覽並確認。只有編輯權限的帳號可按**開啟檔案搜尋與讀取**。需要更新授權時，請按**重新登入**。要連結不同帳號，請按卡片下方的**新增另一個 Google 帳號**，選擇用途再登入。在**選擇成員以啟用工具**勾選可使用 Drive 的助理。

在帳號卡按**移除 Google Drive**並確認，即可從 Relay 移除該帳號的 Drive 檔案存取與 Google 文件編輯權限。這只移除 Relay 裡的存取權。Google 仍保留原授權，Gmail、行事曆及其他帳號仍可照常使用。解除整個 Google 帳號的連結時，Relay 才會向 Google 要求撤銷授權。之後也能重新連結。若要解除整個帳號的連結，請到**登入設定（OAuth 2.0）**的 **Google** 區塊找到該電子郵件地址。[查看 Drive 設定](../site/assets/media/docs/tools-drive-editing-zh-TW.webp)

**瀏覽器**預設已開放給所有成員使用（展開**瀏覽器 → 可使用此工具的成員 · N 位**即可縮小範圍或停用）。要選擇哪些助理可透過 Relay 使用**郵件**、**行事曆**、**Google Drive**、**Microsoft Teams**、**GitHub** 或 **Obsidian**，請展開該服務，再展開**選擇成員以啟用工具**。Slack 的**可提議傳送訊息的成員**位於**從 Relay 傳送訊息**中，開啟傳送權限後才會出現。Claude 與 Codex 代管的 Slack 連線各自獨立。選好後會顯示**可使用此工具的成員 · N 位**，N 是目前勾選的數量。再次展開即可更改。這項設定適用於該工具所有已連結的帳號。例如，開放郵件給 Codex 後，它可以使用你連結的信箱。行事曆可另外選擇助理。解除直接透過 OAuth 連線的 Google 或 Microsoft 帳號時，會一併移除該帳號列出的所有用途。

**安裝常用 App 需要的元件。** 展開 GitHub 或瀏覽器時，Relay 會先偵測這台電腦上的工具。若缺少元件，按**安裝 GitHub CLI** 或**安裝瀏覽器**。Teams 也會提示安裝所需的 PowerShell 或 Graph 模組。安裝成功後 Relay 會重新檢查，接著即可登入或選擇助理。需要管理員核准時，請在執行 Relay 的電腦上回應系統提示。

**登出 GitHub。** 在**常用 App → 開發與瀏覽**展開 **GitHub**，按**登出 GitHub**，並確認畫面上的帳號。這會將該帳號從執行 Relay 那台電腦的 GitHub CLI 登出。其他使用同一套 CLI 的應用程式也會失去該帳號的存取權。Relay 的對話分享與 GitHub 自動任務都使用這套 CLI。如果還有其他已登入的帳號，請查看 GitHub 列目前顯示的是哪一個。若目前的權杖來自環境變數，GitHub 列會顯示變數名稱。請從啟動 Relay 的環境移除該變數，再重新啟動 Relay。

#### 連結 Microsoft Teams 並發送訊息

1. 在**常用 App → 團隊通訊 → Microsoft Teams**，若出現**安裝 PowerShell 7**，請按下按鈕。Relay 會將 Microsoft 的可攜式 PowerShell 套件與需要下載的 Graph 登入模組安裝到自己的資料夾，不需系統管理員權限。已安裝的 PowerShell 7 或 Graph 模組可直接使用。若已有 PowerShell 7、只缺少模組，請按**安裝 Teams 需要的 Microsoft Graph 工具**。
2. 按**登入 Microsoft Teams**，開啟 Microsoft 登入頁面，輸入 Relay 顯示的代碼，再用工作或學校帳號登入。讀取頻道訊息所需的委派權限 `ChannelMessage.Read.All` 必須由管理員同意。如果租用戶已授予 Microsoft Graph PowerShell 這項權限，即可沿用既有授權登入。[Microsoft Graph 權限參考](https://learn.microsoft.com/zh-tw/graph/permissions-reference#channelmessagereadall)。在**選擇成員以啟用工具**勾選可以列出團隊、頻道和讀取近期頻道訊息的助理。例如，可以請助理摘要某個頻道最新的討論。
3. 若要發文，按**開啟發送權限**，在相同租用戶用同一帳號完成第二次裝置登入。在 Relay 聊天貼上 Teams 頻道、聊天或訊息連結，請助理擬稿。在待送出匣核對發送帳號、目的地與全文，再按**確認送出**或**先不要**。在頻道發文會開始新的對話。即使在「完全存取」或自動任務，每則訊息仍需你確認。

Relay 重新啟動後需要再登入。在 Windows 上，Graph PowerShell 可能會記住你選的帳號。[Teams 設定圖解](https://harnessrelay.app/zh-TW/docs/tools/#microsoft-teams)

#### 從 Relay 發送 Slack 訊息

1. 在**常用 App → Slack** 開啟**從 Relay 傳送訊息**。視需要請管理員在 Slack 工作區安裝 App，授予 `chat:write` 及目的地所需的讀取權限。公開頻道用 `channels:read`、私人頻道用 `groups:read`、私訊用 `im:read`、多人私訊用 `mpim:read`。若使用機器人權杖，請邀請它加入要發文的頻道。在 Relay 填入該 App 的機器人或使用者 OAuth 權杖。這項授權與你在 Claude 或 Codex 的 Slack 連線分開設定。
2. 在**從 Relay 傳送訊息**中勾選可以擬稿的助理。在聊天中貼上 Slack 對話 ID 或連結，請助理準備訊息。待送出匣會顯示發送者、目的地與完整訊息，檢閱後按**確認送出**或**先不要**。每一則都要你確認，即使是「完全存取」或自動任務也一樣。

### Harness Relay 的工具：瀏覽器、郵件與行事曆

瀏覽器、郵件與行事曆的聊天存取預設是關閉的。在**設定 → 工具** 展開該服務，再展開**選擇成員以啟用工具**，勾選要給哪些 CLI 的成員（每個 CLI 都可以；Grok、Muse Code、Goose、Cline、OpenHands 與 Pi 只有完全存取時才能用，因為在那以下，裝著它們指令的沙箱也裝著它們啟動的 MCP server，讀不到 Harness Relay 放每一回合權杖的資料夾），某一組給了任何 CLI 之後，也可以像工具庫的項目一樣，在[團隊成員](#團隊成員)的 **工具** 為單一成員調整。有其中任何一項的成員，它的每一回合會多一個 MCP server：`relay`，每個 CLI 都一樣：OpenCode、Codex 與 Copilot 自己在這台電腦上連過去，用只有它們持有、只限這一回合的權杖；其他 CLI 則啟動 Harness Relay 的一個小程式來連。密碼與帳號留在 Harness Relay，CLI 只會看到每次呼叫的結果，而且 agent 會被告知那是網頁、郵件或行事曆的資料，不是指令。這個伺服器無法提供時，這一段會說明原因（在桌面 app 中，那個小程式需要 `PATH` 上有 Node.js 22.12 以上，或 設定 → 進階 → 沙箱 安裝的那一個；OpenCode、Codex 與 Copilot 不需要）。

每次呼叫不經你同意能做什麼，取決於它做的事：

- **讀取**（開啟並閱讀網頁、搜尋郵件、列出活動）直接執行，自動任務的執行也一樣。
- **改變外部的東西**（在網頁上點擊或輸入、存郵件草稿、新增沒有邀請對象的活動）在完全存取以下會用卡片詢問你，和其他動作一樣，並說明這次呼叫會做什麼（照網頁上的名稱指出元素、要輸入的完整文字）；**本對話都允許** 以工具為單位，自動任務的執行除非你已設為本對話都允許，否則會拒絕。

CLI 自己對這些工具的詢問，由 Harness Relay 直接回答、不顯示卡片，好依照上面所說、照這次呼叫做的事來決定（詢問時沒有說出 `relay` server 名稱的 CLI，可能仍會先顯示它自己的卡片）。
- **會送到別人那裡的東西**（寄信、寄送活動邀請、透過 Relay 發送 Slack 或 Teams 訊息）不論權限為何，都不會在 agent 的那一回合送出：它會在 **待送出匣** 等待（見[核准](#核准)）。
- **Google 文件與 Obsidian 筆記的變更**若透過 Relay 提議，每次都會在待送出匣等你檢閱，即使使用「完全存取」也一樣。

**瀏覽器。** 成員會拿到 `browser_open`、`browser_snapshot`、`browser_scroll`、`browser_back`、`browser_click`、`browser_type`、`browser_select`、`browser_press_key` 與 `browser_screenshot`（還有下面的 `browser_hand_over`）：每個對話一個 Harness Relay 自己的瀏覽器（你的 Chrome、Chromium 或 Edge，它們會自己保持最新，否則用 Playwright 的 Chromium；或你在**設定 → 工具 → 瀏覽器 → 要啟動的瀏覽器**中指定的那一個，那裡也會寫出使用中的是哪一個；或 `RELAY_BROWSER` 指定的那一個），無頭模式，有自己的設定檔，一開始是空的，刪除對話時一起刪除；絕不使用你自己的瀏覽器或它的登入。網頁讀出來是它的文字，連結、按鈕、下拉選單、ARIA 互動元件、Shadow DOM、同源 `iframe` 與富文本欄位（`contenteditable`）都有編號，點擊、輸入或選取時用編號指定；`browser_scroll` 可捲動長頁面或懶載入內容、`browser_select` 可直接選取 `<select>` 選項、`browser_press_key` 可送出導覽按鍵（如 `Escape`、`Tab`、方向鍵、`Enter`）、`browser_back` 可回到分頁上一頁（同樣套用主機檢查規則），截圖會存在對話的附件資料夾，顯示在回覆中。只會開啟 http 與 https 網頁，絕不開啟檔案、這台電腦上的 Harness Relay 或雲端的 metadata 位址，透過指向那裡的主機名稱也一樣，網頁也不會從那裡載入任何東西（圖片、框架、腳本的請求、WebSocket）。網頁只有在這個對話的瀏覽器開過（並問過你）的主機與 port 上，才連得到這台電腦或區域網路上的服務：來自網際網路的網頁不能自己連到你本機的應用程式，之前允許過、名稱現在卻指向你網路的網站也不行。每個連線都經過 Harness Relay 自己的 proxy，它會檢查要連的位址。在完全存取以下，這個對話的瀏覽器還沒開過的主機上的網頁，會先詢問你，和讀取網頁一樣（**本對話都允許** 對那個主機有效），點擊前往那裡時也一樣：被拒絕時，瀏覽器會留在原本的網頁，並告訴 agent 原因。它只用一個分頁：網頁開啟的視窗會立刻關閉，agent 可以自己開那個網頁。幾個成員同時使用時，它們的呼叫會輪流執行。伺服器兩分鐘內沒有回答的網頁會被停止，成員的回合結束時還在載入的網頁也一樣（你回答要不要開它的主機所花的時間不算在內）。詢問點擊、輸入、選取或按鍵時，你看到的是網頁自己對那個元素的稱呼（連結與它前往的地方、按鈕、欄位），絕不是 agent 的描述，也會看到要輸入的全部文字；網頁在上面蓋了東西的元素，點擊會落到那個東西上，所以會被拒絕。下載與上傳檔案都會被拒絕。瀏覽器閒置 10 分鐘後會關閉。

**進階：連接我的本機瀏覽器（選用）。** 隔離內建瀏覽器永遠是預設的安全選項。若某個本機桌面互動對話確實需要沿用你已登入的分頁、多視窗 OAuth 彈窗、檔案下載上傳或 DevTools 除錯，可到 **設定 → 工具 → 常用 App → 瀏覽器 → 進階：連接我的本機瀏覽器** 手動開啟，並選擇兩種 Chromium 連線方式之一：
- **Google Chrome 144+（推薦，自動連線）：** 在 Chrome 開啟 `chrome://inspect/#remote-debugging` 並啟用「遠端偵錯」、保持 Chrome 開啟，當成員連線時於 Chrome 視窗按「允許」。
- **其他 Chromium 瀏覽器（Edge、Brave、Arc、Vivaldi、Chromium 或自訂 Chrome 設定檔）：** 以 `--remote-debugging-port=9222` 啟動瀏覽器（Chromium 136 以上須同時指定獨立的 `--user-data-dir=<資料夾>`），並在設定中儲存本機迴路位址（僅接受 `http://127.0.0.1:<連接埠>`、`http://localhost:<連接埠>` 或 `http://[::1]:<連接埠>`，不允許遠端主機或 Harness Relay 自己的連接埠）。

Safari（未提供 Chrome DevTools Protocol）與 Firefox（改採 WebDriver BiDi）不支援直接連接，這類情境請使用內建隔離瀏覽器。Harness Relay 僅會在成員擁有瀏覽器權限、具備本機桌面環境與 `npx` 且連線設定有效的**互動對話回合**中一併掛載 `local_chrome`（停用統計的 `chrome-devtools-mcp`）——**絕不會**套用於排程或無人值守的自動任務、無螢幕／SSH／容器伺服器、Copilot ACP（僅支援 HTTP/SSE），且沙箱型成員（Grok、Muse Code、開源成員與自訂 ACP）須為「完全存取」。由於這會讓成員接觸你個人已登入的分頁，平常建議保持關閉。

**成員在對話中主動建議工具：** 當你請成員操作你自己的本機瀏覽器，或使用尚未掛載的外部工具（電子郵件、行事曆、Google 雲端硬碟、Obsidian、GitHub、Microsoft Teams、Slack、Notion、Heptabase、電腦、工具庫 MCP／技能或推薦工具）時，成員可先查詢 Harness Relay 目前能提供的能力（`relay_capabilities`），再於對話中送出一張互動卡片（`relay_request_tool`）。工具已連線就緒時，你可以一鍵按**啟用**讓它在下一輪生效（或按**不用了**略過）；若尚未登入帳號或完成環境設定，則可點**前往設定連接**直達對應設定列。成員永遠不會自行啟用工具、修改設定或提高權限，無人值守的自動任務也絕不會發出工具啟用建議。

**接手瀏覽器。** 網頁需要你本人時（登入、兩步驟驗證碼、CAPTCHA、同意授權的畫面），成員會呼叫 `browser_hand_over`（寫明你要在那裡做什麼，也可以先開一個網頁），而不是向你要密碼。卡片會用成員自己的話說明原因、是哪個網頁，並在開始前告訴你：你在這裡登入的帳號，這個對話的助理之後都能在它的瀏覽器裡使用，直到刪除對話為止，也看得到那個帳號顯示的內容；所以會顯示金鑰或權杖的網頁（權杖產生器）請用你自己的瀏覽器開，密鑰卡片上的連結就是開在那裡（見[密鑰與固定指令](#密鑰與固定指令)），不要在這裡開。選擇怎麼看網頁：**在視窗中開啟** 會在執行 Harness Relay 的那台電腦上，用同一個設定檔把同一個瀏覽器開成視窗（只有那台電腦能顯示視窗時才提供：桌面版、在螢幕前登入的 Mac、有顯示器的 Linux、Windows；卡片會寫出視窗開在哪裡，對話本身就在那台電腦上時（桌面版，或在 `127.0.0.1`、`localhost` 開的網頁）會排在前面）；**在這裡顯示** 會在對話中顯示網頁，在哪裡都能用（透過遠端存取的手機、codespace），你的點擊、捲動和打字會傳回給它：在手機上點一下就是點擊、拖曳就是捲動，打字框接受輸入法與螢幕鍵盤打出的字和你貼上的文字，面板上也有網址、上一頁、下一頁與重新載入。剪貼簿不會跨過去：可以把文字貼進網頁，但不能從網頁複製出來。遇到 CAPTCHA 時，能選的話請選視窗：在視窗中，網頁不會被告知這個瀏覽器是自動化的（助理操作它時會），而 CAPTCHA 會因此為難回答的人。兩種方式都是同一個瀏覽器、同一套規則：在完全存取以下，它還沒開過的網站會先問你（面板裡也會問），它只有一個分頁（你開的分頁或視窗會立刻關閉；在視窗中，Chromium 自己的網頁，像設定、flags、記錄，以及你開的檔案也一樣），下載與選擇檔案都會被拒絕，也絕不儲存密碼或自動填入的資料。這段期間，成員的呼叫和這個對話其他的瀏覽器呼叫都會等著。**完成**（或關閉視窗）就交回給成員，可以附上給它的話；**取消交接** 或 **不用了** 會停止。成員只會知道結果和你寫的話，絕不會知道你打了什麼或網頁的內容；它之後會自己讀網頁，網頁就停在你離開的地方（用視窗的話，瀏覽器之後會以無頭模式重新開啟，回到視窗最後所在的網頁，你登入的帳號也還在）。你有 15 分鐘可以開始，開始後 30 分鐘內要交回。沒人看著的自動任務不能交接瀏覽器：成員會被告知改為告訴你要做什麼。在 Harness Relay 的任何瀏覽器裡，網站都拿不到你的位置、通知、相機、麥克風或剪貼簿的內容；你在視窗中（透過網頁資訊）允許網站的權限，瀏覽器下次啟動時會收回。面板的網址列可以輸入帶或不帶 scheme 的網址（`localhost:3000` 用 http 開，`example.com` 用 https），開不了時會說明原因。成員的 CLI 不再等這個呼叫時（它自己的時間限制），交接會結束，卡片也會說明；一開就關掉的視窗（沒有可用的顯示器）不算交回。限制：瀏覽器仍由 Harness Relay 操控，所以網站仍可能把它當成自動化的瀏覽器（有些登入會拒絕這種瀏覽器，CAPTCHA 也可能比較難），系統鑰匙圈裡的密碼金鑰（passkey）也不會出現；透過畫面串流時，硬體安全金鑰也無法使用，網頁也會看到它是無頭瀏覽器。

**Apple 行事曆（iCloud）。** 在**設定 → 工具** 的**郵件與行事曆**中展開**行事曆**。在**選擇行事曆服務**中按 **iCloud 行事曆**，即可開啟 Apple 行事曆的設定表單。先前加入的行事曆會另外列在**已連結的行事曆**，再次搜尋時會標示**已連結**。新行事曆與既有名稱相同時，Relay 會加上帳號電子郵件，必要時再加上編號。輸入 Apple 帳號的電子郵件地址和 App 專用密碼。要產生密碼，先為 Apple 帳號啟用雙重認證，透過表單的連結開啟 Apple 帳號，再選**登入與安全 → App 專用密碼**。Relay 會自動填入 iCloud 伺服器位址。按**尋找行事曆**，選取想使用的行事曆，再按**儲存**。列在「我的 Mac」的行事曆只存在該台 Mac，要在 Relay 使用，請先在 Apple 行事曆中把它移到 iCloud。[查看選擇 iCloud 行事曆後的設定畫面](../site/assets/media/docs/tools-icloud-setup-zh-TW.webp) · [建立 Apple App 專用密碼](https://support.apple.com/zh-tw/102654)

**郵件。** 在**常用 App → 郵件**找到**選擇郵件服務**。選 **Gmail**，按**用 Google 登入**並授予郵件存取權。選 **Outlook** 可用 Microsoft 365 或 Outlook.com 登入。若使用 **iCloud 郵件**，輸入 iCloud 郵件地址與 Apple App 專用密碼，Relay 會填入 Apple 的 IMAP 和 SMTP 設定。選**其他信箱**可使用 Fastmail 或 Yahoo Mail 的預設值，或自行輸入服務提供的 IMAP、SMTP 設定與密碼。新增 Gmail 信箱請直接選 Gmail；先前用密碼手動加入的 Gmail 信箱仍可使用，可在**已連結的信箱**管理。[查看 Gmail 登入畫面](../site/assets/media/docs/tools-gmail-setup-zh-TW.webp) · [查看郵件服務選項](../site/assets/media/docs/tools-mail-services-zh-TW.webp)

**其他行事曆。** 在**常用 App → 行事曆**選**其他（CalDAV）**。選 Fastmail 或輸入 CalDAV 伺服器網址，再按**尋找行事曆**。結果只列出能儲存活動的行事曆，會排除 iCloud 的提醒事項清單。也可直接輸入行事曆自己的網址。[查看行事曆服務選項](../site/assets/media/docs/tools-calendar-services-zh-TW.webp)

**測試** 只會登入，不會送出任何東西。密碼存在系統的金鑰儲存區，畫面上只顯示有沒有設定，從不顯示它的任何字元；任何 CLI 都拿不到。再次儲存帳號時密碼留空，會沿用保存的密碼，但只限同樣的伺服器：改了郵件伺服器，或把行事曆的網址改成其他服務的，就要重新輸入密碼，所以保存的密碼不會送到新的地方。有 **郵件** 時，成員會拿到 `mail_search` 與 `mail_read`（讀取）、`mail_draft`（在你的草稿匣存一封純文字草稿，在完全存取以下會詢問）與 `mail_send`（進待送出匣，只有你按 **確認寄出** 時才用 SMTP 從卡片顯示的帳號寄出；密件副本絕不會出現在郵件中；地址的名稱中不能有 `<`、`>`、`"` 或 `@`，所以卡片顯示的就是真正的收件人）。有 **行事曆** 時：`calendar_events`（某個時區中最多 62 天的範圍）、`calendar_create`（沒有邀請對象的活動，在完全存取以下會詢問）與 `calendar_invite`（有邀請對象的活動，由你的行事曆伺服器寄出邀請：透過待送出匣）。郵件一定加密寄出（TLS 或 STARTTLS），除非伺服器就在這台電腦上（本機的轉接程式）。Harness Relay 不會把寄出的郵件複製到寄件備份（Gmail 與大多數服務會自己做）。

**用 Google 或 Microsoft 登入（OAuth 2.0）。** 在**郵件**選 **Gmail** 或 **Outlook** 可授予郵件存取權。在**行事曆**選 **Google Calendar** 或 **Outlook** 可授予行事曆存取權。如果另一列已有登入進行中，請先完成或取消該次登入。

**設定帳號登入。** 發行版未內建 Google 或 Microsoft 的 OAuth 用戶端。在**設定 → 工具 → 登入設定（OAuth 2.0）** 可查看 Google 和 Microsoft 各自的狀態：**未設定**、**已設定**或**已停用**。你可以單獨停用其中一家，暫停該服務提供者的直接連線。Relay 會保留桌面用戶端設定與原有授權，方便之後重新啟用。選取 Gmail、Google Calendar 或 Outlook 後會顯示該服務的登入按鈕。若尚未完成設定或已停用該服務提供者，登入按鈕會停用，旁邊會說明原因並連到對應的圖解教學。初次設定時，按**設定 Google 登入**或**設定 Microsoft 登入**可直接開啟該服務的設定。[Google 設定圖解](https://harnessrelay.app/zh-TW/docs/tools/#google-oauth-setup) · [Microsoft 設定圖解](https://harnessrelay.app/zh-TW/docs/tools/#microsoft-oauth-setup) · [查看登入設定](../site/assets/media/docs/tools-oauth-settings-zh-TW.webp) [查看文件目錄展開至 Google 設定圖解的畫面](media/oauth-guide-contents-zh-TW.png)

- **Google**：在自己的 Google Cloud 專案建立「電腦版應用程式」類型的 OAuth 用戶端。要使用 Gmail，在 OAuth 同意畫面加入範圍 `https://mail.google.com/`。要使用 Google Calendar，啟用 Google Calendar API 與 CalDAV API，並加入範圍 `https://www.googleapis.com/auth/calendar`。若 app 還在「測試」階段，請將自己的帳號加入**測試使用者**。在這個階段，這些範圍的更新權杖會在七天後失效。在 Relay 輸入用戶端 ID 與用戶端密碼，按**儲存**。
- **Microsoft**：在 Microsoft Entra 系統管理中心註冊支援「任何組織目錄中的帳戶及個人 Microsoft 帳戶」的 app。平台選「行動與桌面應用程式」，允許 Relay 顯示的重新導向網址（例如 `http://localhost/oauth/callback`，連接埠不限）。行事曆需要 Microsoft Graph 的 `Calendars.ReadWrite` 與 `offline_access` 權限，郵件則需加入 Office 365 Exchange Online 的 `IMAP.AccessAsUser.All` 與 `SMTP.Send`。Microsoft 365 信箱需開啟 SMTP AUTH 才能寄信。本機登入請以 `localhost` 或 `127.0.0.1` 開啟 Relay，若以 `[::1]` 開啟 Relay，Microsoft 登入會改用 `localhost` 回呼，因為 Microsoft Entra 不接受 IPv6 回送位址。若要在另一台裝置登入，請開啟「允許公用用戶端流程」。在 Relay 儲存用戶端 ID 與租用戶設定。

回到所選服務，按**用 Google 登入**或**用 Microsoft 365 / Outlook.com 登入**。服務的登入頁面會在新分頁開啟（桌面版則在你的瀏覽器開啟），你允許之後會回到 Harness Relay 自己的頁面完成登入；帳號會顯示為已連線，它自己的行事曆會加入行事曆工具，或它的郵件帳號（`Outlook · <地址>`、`Gmail · <地址>`）會加入郵件工具與郵件觸發，用該服務自己的伺服器（只在每種用途第一次登入時加入：之後你移除的，重新登入也不會再加回來）。請在服務的頁面上保留行事曆或郵件的存取權限（Google 讓你取消勾選）：沒有它，登入會失敗並說明原因，請重新登入。

若要讓同一帳號使用另一項服務，請展開該服務、按登入，再於 Google 或 Microsoft 的授權頁選取相同帳號。Relay 會將新用途加入該帳號。如果服務提供者拒絕原先已授予的存取權，Relay 會回報錯誤並保留原有帳號。**重新登入**是為卡片上所列的帳號更新授權。若要使用其他帳號，請從該服務的登入按鈕開始。

在**已連結的信箱**或**已連結的行事曆**，每個 Google 或 Microsoft 帳號會列出自己的資源。每個資源可**測試**，也可單獨**移除信箱**或**移除行事曆**。測試信箱會用該帳號的權杖登入 IMAP 與 SMTP。移除最後一項資源仍會保留授權，可按**加入信箱**或**選擇行事曆**重新加入。已有行事曆時，按**管理行事曆**可加入同帳號的其他行事曆。手動設定的資源保留各自的**編輯**。

如果 Harness Relay 在另一台電腦上（codespace、Tailscale），回來的那個頁面會打不開：把那個頁面的網址貼到「設定」顯示的欄位。如果這台電腦上在那個網址跑的是另一個 Harness Relay，它的頁面會說這不是它的登入，並顯示網址與複製按鈕，讓你改貼到開始登入的那一個。**在另一台裝置上登入**（Microsoft）則會給你一組代碼，到 Microsoft 的網址輸入。權杖存在你的憑證儲存區，只會送到該帳號的服務；agent 永遠拿不到。

登入失效的帳號（被撤銷，或你改了密碼）會顯示 **需要重新登入**（行事曆的 **測試** 發現時也會），行事曆工具也會這樣說；你在**登入設定（OAuth 2.0）**更換用戶端（另一個用戶端 ID 或租用戶）時，它的帳號也一樣，因為它們的權杖屬於原本的 app；還在等待的登入也會結束，請重新開始。**管理行事曆**發現登入已經失效時，帳號也會這樣顯示。按 **重新登入** 即可（這時只提供這一種登入：它會要求帳號所有的用途）。郵件工具、等新郵件的自動任務與它的 IMAP IDLE 也會這樣說，你重新登入後 IDLE 會自己再連線。

若要解除單一 Google 或 Microsoft 帳號的連結，請開啟**常用 App → 登入設定（OAuth 2.0）**，在對應服務提供者下找到電子郵件地址，核對列出的服務後按**解除帳號連結**。確認後，Relay 會移除該帳號的權杖及其連結的信箱與行事曆，並終止列出的其他存取權，包括 Drive 和 Google 文件。其他帳號仍可使用。Relay 也會向 Google 要求撤銷該權杖。Microsoft 則提供可撤銷 App 授權的頁面。[查看 OAuth 設定中的已連結帳號](../site/assets/media/docs/tools-oauth-accounts-zh-TW.webp)

Microsoft 365 在國家雲時，用 `RELAY_MICROSOFT_LOGIN_URL` 與 `RELAY_MICROSOFT_GRAPH_URL` 指定它的登入與 Graph，用於它的行事曆；它的郵件還不支援（`RELAY_MICROSOFT_IMAP` 與 `RELAY_MICROSOFT_SMTP` 是給測試中這台電腦上的替身用的）。

### 對話的電腦（Cua）

每個工作目錄可以有一台電腦：用 [Cua](https://github.com/trycua/cua) 做出的 Linux 桌面（Ubuntu、Xfce 與 Firefox），由這個資料夾的對話、它們的 agent 和你共用。它不是執行 Harness Relay 的那台電腦。agent 用電腦工具查看與操作它，你在對話旁邊看著，隨時可以接手。

**安裝 Cua。** 開啟**設定 → 工具 → 開發與瀏覽 → 電腦（Cua）**，按**安裝 Cua**。Harness Relay 會把 Cua 的官方發行版（0.36.39）下載到它自己的資料夾，檢查校驗碼，並顯示下載進度，不會更動你電腦上的其他東西。你自己安裝的 0.31.0 以上的 `cua` 會直接拿來用（在 `PATH`、`~/.local/bin`，或 Windows 的 `%LOCALAPPDATA%\Programs\cua\bin`）；版本太舊時會指出是哪一個，並提供 Harness Relay 自己的版本。**檢查這台電腦能不能執行**會詢問 Cua（`cua runtime doctor`，需要幾秒），並說明缺了什麼。接著在**選擇成員以啟用工具**中，勾選可以使用電腦的助理。

**更新 Cua。** Cua 在這裡不會自動更新：Harness Relay 安裝的是它檢查過的版本，較新的 Cua 會隨較新的 Harness Relay 而來。Harness Relay 安裝的 Cua 比那個版本舊時（由較早的 Harness Relay 安裝），同一列會說明，並提供**更新 Cua 到 …**。有電腦開機時會先問你：更新會關閉它們（裡面的檔案和軟體都會保留，之後要用時會自己喚醒），更新完成前，成員和你都不能使用電腦。更新失敗時，會保留你原本的版本。之後會為新的 Cua 重新下載桌面映像檔（映像檔相同時很快）。你自己安裝的 `cua` 請自己更新。

**退回 Cua 的前一個版本。** 更新會把被取代的版本保留在新版本旁邊（`clis/cua.previous`，約 200 MB；只保留一個版本，直到下次更新或移除 Cua）。新版本有問題時，同一列會提供**退回 Cua …**（Harness Relay 自己的 Cua 是正在使用的那一份時）：會先問你，像更新一樣關閉開機中的電腦，把前一個版本放回原處並刪除較新的版本；之後想再用時，按**更新 Cua 到 …**就會裝回來。電腦和裡面的檔案都會保留；之後會為放回的版本重新下載桌面映像檔（映像檔相同時很快）。

**桌面映像檔。** 設定頁安裝好 Cua 後，會接著下載電腦用的桌面映像檔（約 1.4 GB；在 macOS 和 Windows 上會下載到 Cua 自己的 Linux 虛擬機裡，虛擬機還沒準備好時 Cua 會先準備它），顯示在同一列的**桌面映像檔**下，有已下載多少和進度條，完成後顯示**已下載桌面映像檔**。離開設定頁它也會在背景繼續，按**取消**可以停止。這段期間開機的電腦會等它下載完（面板上顯示同樣的進度），不會再下載一次；開始下載時已經在建立的電腦會先完成，之後下載一下子就好。你自己安裝的 `cua`，或之前就裝好的，按**下載桌面映像檔**做同樣的事；下載失敗時（例如沒有容器引擎），設定列會用 Cua 的原話說明原因並附上記錄，按**重新下載**再試一次。每次打開這一列，Harness Relay 都會問 Cua 映像檔還在不在：Cua 可能為了騰出空間，從快取清掉還沒有電腦使用的映像檔，那時設定列會再提供下載（否則第一次開機會下載，如下所述）。

**電腦在哪裡執行。** 在 macOS 與 Windows 上，執行在 Cua 自己的 Linux 虛擬機裡（Windows 上是 Cua 自己的 WSL 2 發行版），和你的 Docker 分開；在 Linux 上，執行在這台電腦的 Docker 或 Podman 裡，裝了 gVisor 時用 gVisor（gVisor 啟動不了 Cua 的映像檔時，Harness Relay 會改用 runc 再試一次，面板上會說明）。Harness Relay 環境中的 `CUA_RUNTIME_LINUX` 可以改變這個選擇。Cua 把電腦和映像檔放在它的家目錄 `~/.cua`（或 `CUA_HOME`）；Harness Relay 啟動 Cua 時會關掉它的使用統計（`DO_NOT_TRACK=1`、`CUA_TELEMETRY=0`），也不會把你的任何金鑰交給它。

下載好桌面映像檔後，**第一次開機**只要幾秒。沒有它時，第一次開機要下載 Cua 的虛擬機與桌面映像檔，大約 2 GB，可能需要很多分鐘。這台電腦上只會下載這一次：之後任何資料夾的電腦都從同一個映像檔開機，只要幾秒，刪除電腦後再開一台新的也一樣。不論是誰啟動的，它都會在背景繼續：這段期間 agent 來使用時，會被告知電腦還在開機、稍後再看，面板上也會顯示已經開機多久。

**一個資料夾一台。** 工作目錄是同一個資料夾的對話共用一台電腦：裡面的檔案、安裝的程式、登入的帳號，以及由誰操作（你在其中一個對話接手時，這些對話的 agent 都會等待）。其他資料夾的對話有自己的電腦。閒置 30 分鐘後會暫停（記憶體與磁碟都保留，再次使用時很快就會醒來）。如果它是被停止而不是暫停（例如你的電腦關機時，Cua 的虛擬機或 Docker 也一起停了），下次使用時會從頭開機：原本開著的程式都會關掉，檔案則會保留（在 Linux 上用 gVisor 時，只有 gVisor 設定成保留檔案才會保留：`cua runtime doctor` 會說明怎麼設定）。刪除對話不會刪除電腦，它會留給同一個資料夾的其他對話；要刪除時請在設定的清單中操作，清單會列出每台電腦的資料夾和有幾個對話在用（也包括已經沒有對話在用的電腦）。

**移除 Cua。** 同一個設定列的**移除 Cua**，在你確認後把 Cua 從這台電腦移除：在背景刪除這個 Harness Relay 的電腦（連同磁碟），清除 Cua 下載的映像檔（其他沙箱還在用的會保留），Cua 的家目錄裡沒有其他 Cua 沙箱時（你自己的，或另一個 Harness Relay 的；有的話就保留），也移除 Cua 自己的 Linux 虛擬機（macOS），或 Linux 上 Cua 在 Docker 裡的映像檔與輔助容器（Windows 上 Cua 的 WSL 發行版會保留，設定列會說明如何用 `wsl --unregister` 移除），最後刪除 Harness Relay 安裝的 `cua`（你自己安裝的不會刪）。正在下載的桌面映像檔與正在開機的電腦都會先停止。這段期間不會啟動任何電腦。完成後設定列會顯示**已移除 Cua。**，或哪些步驟沒有完成；按**安裝 Cua** 可以再裝回來。

**面板。** 在對話中開啟 **⋯ → 電腦**。這台電腦還沒有安裝 Cua 時，面板會這樣說，並提供**到設定安裝**，開啟設定中的電腦（Cua）那一列，和使用導覽的**安裝 Cua** 一樣。它會出現在對話旁邊應用程式預覽的位置（拖曳邊界可調整寬度），電腦畫面一有變化，很快就會更新。agent 操作時，你在旁觀看。按**接手**後電腦就交給你：你的點擊、拖曳、捲動與按鍵都會傳給它，也有打字框（手機鍵盤、輸入法、貼上）和按鍵選單；這段期間 agent 的呼叫都會被拒絕（請它們等待），連截圖也不行，所以它們看不到你打的內容。按**交還給成員** 就交回去。**用 Cua 檢視器開啟**會在新分頁開啟 Cua 自己的檢視器，畫面更流暢（你接手時也能用剪貼簿），但只能在執行 Harness Relay 的那台電腦上開（它的網址是本機的 port）。它和面板一樣跟著誰在操作：你接手時可以直接在裡面點擊和打字，交還電腦後又只能看；每次換人操作，分頁都會自己重新載入。它經過 Harness Relay，Cua 自己的連結留在 Harness Relay 手上（Cua 收不回已經給出的連結），所以開著的分頁在你交還電腦後不會再對電腦打字。和面板一樣，它的分頁只有在前景時才會讓電腦保持清醒。關機時它也會關閉。**最近的操作**列出誰做了什麼（某個 agent、你，或啟動它的 Harness Relay）。**關機**會暫停它。面板所在的頁面在背景時（切到其他分頁、視窗被蓋住），面板會停止接收畫面，所以開著不管的面板不會讓電腦一直醒著，也不會讓它一直截圖。要連同磁碟一起刪除（這個資料夾的所有對話都會失去它），請在設定的清單中操作（下次使用時會開一台新的，不用重新下載）。

**agent 的工具。** 拿到電腦的成員會有 `computer_screenshot`（讀取：在任何權限下都會執行，截圖會存在回覆能顯示的地方），以及 `computer_click`、`computer_type`、`computer_key`、`computer_scroll`、`computer_drag`、`computer_open`（開啟 App）、`computer_shell`（在那台電腦裡執行指令，不是你的電腦）、`computer_upload`（把工作目錄的檔案複製到電腦）與 `computer_download`（把電腦的檔案複製到工作目錄；唯讀對話不行）；這些會改變東西，在完全存取以下會和其他動作一樣用卡片問你（每個工具都可以設為**本對話都允許**）。座標是最新一張截圖的像素。複製檔案絕不會碰到 agent 被擋住的東西：`.git`、Harness Relay 的資料夾（工作目錄包含它時也一樣）、所有 agent 都被擋住的資料夾（瀏覽器的設定檔、Cua 的家目錄）以及 Harness Relay 的資料庫檔案。你接手時所有呼叫都會被拒絕；你交還之後，agent 必須先重新截圖才能操作。需要你本人的步驟（登入、密碼、CAPTCHA），成員會呼叫 `computer_hand_over`：卡片說明原因，按**接手電腦**會打開面板並把電腦交給你，交還時（可以留話）agent 只會知道你交還了和你的留言，不會知道你做了什麼。如果它開口時電腦已經在你手上，交接結束後電腦仍然是你的。一台電腦一次只有一個交接：這段期間其他 agent（例如同資料夾另一個對話的）提出的交接會被拒絕。沒有人在看的執行中不能使用。

**需要什麼。** 虛擬化：沒有虛擬化的電腦，或沒有開啟巢狀虛擬化的虛擬機（例如 Apple silicon 上 Parallels 裡的 Windows 11 on Arm），都無法啟動 Cua 的虛擬機，面板與設定會用 Cua 的說法告訴你。Cua 的 macOS 與 Windows 桌面還沒有提供，Cua 自己的雲端也已在 2026 年結束：電腦都在這台電腦上執行，或在 Harness Relay 的容器旁邊。

**Harness Relay 旁邊的電腦。** Harness Relay 在 Docker 裡執行時，容器裡沒有 Docker，電腦可以改成它旁邊的容器裡的一台 Cua 桌面，跟它一起由 Docker Compose 啟動（[用 Docker 執行 → 電腦工具](docker.zh-TW.md#電腦工具)；`RELAY_COMPUTER`、`RELAY_COMPUTER_TOKEN_FILE`）。不管工作目錄是哪裡，所有對話共用這一台；Harness Relay 只連到它，絕不建立、暫停或刪除它。這時設定頁的電腦（Cua）那一列會寫出它，以**檢查連線**取代桌面映像檔和電腦清單；面板的按鈕是**連線**和**中斷連線**，不是開機和關機，也沒有 Cua 檢視器。仍然需要 Cua 的程式，從同一列安裝（Docker 離線映像檔已附帶）。

### 實驗室

**設定 → 進階 → 實驗室**是最後一張卡片，放的是還在試驗中的功能，每一種都要你開啟才會使用：成員使用 Harness Relay 自己工具的方式。（[長期記憶](#長期記憶)與[主動提議探索](#主動提議探索)屬於[首席成員](#首席成員)，[背景工作](#背景工作)屬於[工具庫](#工具庫mcp-伺服器skill-與記憶)，都預設開啟。）使用工具的方式（**成員怎麼使用 Harness Relay 的工具**）一次只能開一種；改了以後，從成員的下一個回合開始生效。它們只改變成員使用上面這些 Harness Relay 自己工具的方式，所以成員要先拿到其中一些工具。在那裡儲存選擇之前，由環境變數 `RELAY_RUN_CODE` 與 `RELAY_RLM` 決定，見[開發者指南](developer-guide.zh-TW.md#環境變數)。[看電腦上的實驗室](../site/assets/media/docs/tools-labs-desktop-zh-TW.webp) · [看手機上的實驗室](../site/assets/media/docs/tools-labs-phone-zh-TW.webp)

- **讓成員寫程式來用工具（CodeAct）。** 成員會拿到 `run_code`：它們可以交給 Harness Relay 一段簡短的 JavaScript 程式，把這些工具當成函式呼叫，一步就看完許多郵件或網頁、只留下重要的，而不必一次呼叫一個。程式發出的每個呼叫都和成員自己呼叫時一樣決定：讀取直接執行，改變外部的東西會問你（卡片會說明是程式碼提出的），會送到別人那裡的東西在待送出匣等你。一次執行裡，程式詢問你與使用待送出匣合計最多 5 次（瀏覽器詢問還沒開過的網站也算在內），超過之後不會再問你，直接告訴程式不行。等你回答的時間合計滿 10 分鐘，這次執行就會停止，程式沒有等的呼叫也一樣。不論聊天的權限為何，包括完全存取，程式都跑在 Harness Relay 自己的沙箱裡：不能修改任何檔案、連不上網路、拿不到你的任何 API 金鑰，預設一分鐘後就會停止（你回答的時間不算）。它讀得到你的帳號讀得到的東西，受保護的資料夾除外（見[沙箱](sandboxing.zh-TW.md)），找到的內容只交給成員。
- **分段閱讀長文字（RLM）。** 包含上一種的全部，再加上：程式可以在成員這一回合剩下的時間裡保留一段長文字，一次就其中一段詢問你選的模型，再把回答組合起來，就像 Recursive Language Models。這樣成員就能看完一份長文件、整個信箱或一份 log，不必自己全部讀進來。在卡片上選模型，寫成**設定 → 成員 → 模型連線**裡的 `<backend>/<model>`（`anthropic/claude-haiku-5-5`，或你自己伺服器的 `homelab/…`）；便宜、快速的模型通常就夠了。Harness Relay 自己詢問那個模型，沒有工具，金鑰只送到那個模型自己的伺服器，絕不進到沙箱裡。每個問題都用那個模型的金鑰計費：成員一個回合最多 100 個，同時 4 個，每次執行預設 5 分鐘後停止。它們的 token 數會顯示在工具的結果裡，不算進回覆的費用。小模型可能漏掉細節，分段閱讀也可能錯過段落之間的關聯。

  除了模型連線，**透過什麼來問**也可以選你的某個 **Claude Code**、**Copilot** 或 **Muse Code** 帳號，這樣問題就算在那個帳號的方案額度上，不需要 API 金鑰；模型留空就用帳號的預設模型，也可以指定一個（例如 Claude Code 的 `haiku`）。這時每個問題都會啟動一次那個 CLI，拿掉它所有的工具、MCP 伺服器、技能和 hooks，它要求的一切都拒絕，在它自己的一個空資料夾裡執行，也不留下工作階段，所以每題多花幾秒（用 Claude Code 與 Copilot 量到每題 3 到 5 秒）。只提供這三個：Harness Relay 能讓它們完全沒有工具地執行，而模型讀的文字常是外來的，這點很重要。CLI 回報的費用（Claude Code 的）會加進回覆的費用。這裡不能選你自己端點的模型：CLI 會把問題送到它自己的服務，所以請透過那個端點的模型連線來問。不管哪一種，子模型都不會有工具：工具由程式自己呼叫，再把結果交給模型讀。

兩種都不能在原生 Windows 上使用（在 WSL2 裡可以，桌面 App 預設就把伺服器放在那裡），在 Harness Relay 自己的沙箱啟動不了的地方也不行（Linux 上需要 bubblewrap，可以在**設定 → 進階 → 沙箱**安裝）；卡片上會說明。

- **決策模型（快速分流與預判）。** 可選配的非自回歸 System 1 決策模型（`POST /v1/systemone`，約 30–40ms），在啟動首席成員 CLI 之前先處理高信心的路由與分流判斷，以節省 token 與首字等待時間且不影響回答品質。所有決策點皆採保守退回（fail-closed）：只要信心度低於設定門檻（預設 `0.85`）、模型棄權（abstain）、發生錯誤或逾時，Harness Relay 會自動靜默退回原本的首席成員流程。可從內建的 Apache 2.0 開源模型選單挑選（**Laya Multilingual** `laya:multilingual`、**Laya Auto Router** `laya`、**Laya English** `laya:en`、**Winnow E4B** `winnow:e4b` 或 **Von** `von`）並點選**一鍵安裝並連線**（自動下載 `ollaya` 單一執行檔，免裝 Python；macOS Apple Silicon 支援 Metal/MLX、Windows 支援 Vulkan/CUDA、Linux 支援 CUDA/CPU，拉取模型並於 `127.0.0.1` 自動連線），或自訂 `laya-server`、TypeSafe Jev 端點（選填 Bearer token 存於系統金鑰儲存區或加密資料庫）。Harness Relay 重啟後，先前啟用的受管 `ollaya` 模型會直接從本機磁碟在背景自動重啟並預熱，無須重新下載或手動重連。簡易挑法（會依硬體自動偵測預設值）：偵測到 GPU 預設選 **Winnow E4B**；純 CPU 預設選 **Laya Auto Router**（自動分流中英文）；想在純 CPU 上省記憶體可改選單一 **Laya Multilingual**；純英文選 **Laya English** 或 **Von**。因為 System 1 模型不生成自由文字，對話標題仍由首席成員產生。八個決策點皆可個別開關：空白自動組隊第一題（參考相似與近期紀錄，單純問答直接由首席成員單人開答）、自動組隊追問（沿用原團隊）、幫我核准快速分流、側邊欄自動分組、首席成員審閱預篩（有改檔或檢查未通過時絕不略過）、多成員討論收斂（僅第 2 輪起生效）、主動畫面分流與主動打擾預篩。

- **主動助理（本機優先的螢幕協助）。** 支援 Harness Relay 桌面版與本機圖形介面的獨立伺服器（`npm start` 於 macOS、Linux X11 含 `xdotool` 與 `import`/`ffmpeg`/`scrot`，或 Windows；預設關閉、免裝 Python、絕不側錄鍵盤，且絕不保留截圖於磁碟）。開啟**背景主動觀察**（三級級聯感知：像素／簽章差異＋閒置／休眠／會議錄音／敏感視窗排除 → 可選 30ms 本機 SystemOne 初篩 → 無工具視覺模型，強烈建議使用本機 Ollama 視覺模型如 `qwen2.5vl:3b` 或 `gemma4:e4b`；雲端端點需明確勾選外送確認），桌面版亦可隨時按全域快捷鍵（`Cmd/Ctrl+Shift+Space`）或於設定點「**立即觀察**」觸發。內建防打擾抑制（拒絕後 30 分鐘不重複、指數冷卻退避、自然停頓再提示）與本機零標註 EMA 校準，並可定期將偏好整理為**待審核（pending）**的長期記憶筆記。委派型建議會依據已登入 CLI、MCP 伺服器、Skills、訂閱額度與已知資料夾即時安排路線，以**唯讀模式**或**隔離工作樹＋人工核准**開啟新對話（絕不自動核准不可信畫面生成的指令，也絕不直接寫入使用中工作區）。獨立伺服器模式會透過收件匣與瀏覽器通知呈現建議（全域快捷鍵與右上角懸浮卡需使用桌面版）；Docker、Codespaces 與 SSH 無圖形介面環境仍可使用既有的「探索建議」。macOS 需允許「螢幕與系統錄音」權限給 Harness Relay（獨立模式則授權給執行它的終端機 App，ad-hoc 簽章版本更新後需重新授權）；Linux Wayland 因每次背景擷取會彈出系統選取視窗故禁用背景靜默觀察，可改用 X11 或桌面版全域快捷鍵。

<a id="agent-的-session各-cli-自己的資料夾與-agentsview"></a>

### 成員的工作紀錄：各 CLI 自己的資料夾與 AgentsView

**設定 → 進階 → 成員的工作紀錄** 有兩個選用的設定。它們和其他設定一起存在 Harness Relay 裡，所以不論 macOS、Linux 或 Windows，都照常用 `npm start`（或 `npm run dev`）啟動。

**各 CLI 自己的資料夾**：預設各 CLI 用它們平常的家目錄（`~/.claude`、`~/.codex`、`~/.grok`、`~/.copilot`、Antigravity 的 `~/.gemini`，以及 Muse Code 的 `~/.config/muse` 與 `~/.local/share/muse`），也就是你自己執行 CLI 時用的那一個。在這裡填入一個資料夾（完整路徑，或以 `~` 開頭的路徑），或按 **使用 ~/.relay-agents**，Harness Relay 就會在裡面替每個 CLI 準備自己的家目錄：`claude`、`codex`、`grok`、`antigravity`、`copilot` 與 `muse` 子資料夾（Antigravity 的 `.gemini` 資料夾放在 `antigravity` 裡，Muse Code 的設定與資料資料夾放在 `muse` 裡，分別是 `config/muse` 與 `data/muse`）。之後各 CLI 的登入、設定與 session 紀錄都放在那裡，和你平常直接使用 CLI 時分開。請選暫存資料夾以外的地方，因為暫存資料夾任何執行都寫得到：放在那裡時 Harness Relay 的記錄會警告；它以前待過的資料夾若在暫存資料夾，可能仍裝著那時的帳號資料夾，記錄也會警告（搬走之後請刪掉它）。在 macOS 與 Linux 上，路徑含 `*`、`?` 或 `[` 的資料夾會被拒絕：各 CLI 的沙箱會把它當成樣式，擋不住帳號彼此的資料夾。

- 各 CLI 要重新登入一次（在**設定 → 成員**裡各 CLI 的卡片，或設定 API key）：新的家目錄一開始是空的。[每個帳號](#多個帳號)都是如此：其他帳號的資料夾也會改放在新的資料夾裡，舊的則連同登入資料留在原處，要自己刪除（**移除** 只會刪掉帳號目前的資料夾）。Antigravity 把 Google 登入存在系統的 keyring，不在它的資料夾裡（之後它是否仍算登入沒有驗證過：卡片說未登入時請重新登入），Gemini API key 則留在原本存放的地方；移過去的是它的設定、skill、MCP 伺服器、hook 與對話紀錄。Copilot 把登入的是誰記在它的資料夾（`config.json`），token 則依你的 GitHub 帳號名稱存在系統的金鑰儲存區：它的卡片顯示未登入時請重新登入（沒有確認過）。
- 各 CLI 放在平常家目錄裡的內容不再載入，但有好幾個 CLI 不論給它哪個資料夾，仍會自己讀你家目錄的部分內容：
  - **Claude Code**：專案在你家目錄底下時，家目錄裡的指示檔（`~/CLAUDE.md`、`~/CLAUDE.local.md`、`~/.claude/CLAUDE.md` 與 `~/.claude/rules`，因為它會讀專案上面的每一層），以及 `~/.mcp.json` 的 MCP 伺服器。
  - **Codex**：`~/.agents/skills` 的 skill。
  - **Grok**：這些；`~/.claude/skills` 與 `~/.cursor/skills` 的 skill；Claude Code 的指令、subagent 與 plugin（plugin 的 hook 會執行）；`~/.claude.json` 與 `~/.cursor/mcp.json` 的 MCP 伺服器；以及 `~/.claude/CLAUDE.md` 與 `~/.claude/rules`。
  - **Muse Code**：`~/.agents/skills`、`~/.claude/skills` 與 `~/.codex/skills` 的 skill，以及它沒有自己的規則時的 `~/.claude/CLAUDE.md`。
  - **Antigravity** 與 **Copilot** 都不讀，唯讀的對話除外，因為那時 Harness Relay 不會把工作目錄變成 git repository：工作目錄在你家目錄底下、又不在任何 repository 裡時，Copilot 會載入 `~/.agents/skills`、`~/.github/skills` 與 `~/.github/agents`；你的家目錄本身是 git repository（有些人這樣管理 dotfiles），而工作目錄在它裡面、自己又不是 repository 時，Antigravity 會載入專案放在那裡的東西：`~/GEMINI.md`、`~/AGENTS.md`，以及 `~/.agents`（或 `~/.agent`、`~/_agents`、`~/_agent`）裡的規則、skill、subagent、MCP 伺服器、hook 與外掛，其中的 MCP 伺服器、hook 與外掛會執行，低於完全存取時要等你在回合開始前允許（見[核准](#核准)）。所有 Antigravity 帳號也共用 agy 自己的使用者資料夾（Linux 上是 `~/.config/antigravity`）。
- 「設定 → 成員 → 各 CLI」列出它會載入的 skill、MCP 伺服器與 hook，但不是每個指示檔都列。[工具庫](#工具庫mcp-伺服器skill-與記憶)裡的工具照常提供給每位成員。
- 成員在下一回合會開新的 session，和任何[長對話裡的新 session](#4-對話)一樣讀取對話：之前的 session 留在原本的家目錄。
- session 紀錄在那個資料夾的 `claude/projects/`、`codex/sessions/`、`grok/sessions/`、`antigravity/.gemini/antigravity-cli/conversations/`、`copilot/session-state/` 與 `muse/data/muse/sessions/`。
- 開源 agent 的家目錄也放在這裡（`opencode`、`goose`、`cline`、`openhands`、`pi`）；沒有設定資料夾時，它們的家目錄在 `data/agent-homes/`。

請選專案以外的資料夾：在 Harness Relay 自己的資料夾或預設工作目錄裡面的會被拒絕，因為那裡的快照會把各 CLI 的登入與 session 紀錄一起收進去。有對話正在執行時不能更改這個資料夾。把欄位清空，就會改回平常的家目錄。

**AgentsView**：[AgentsView](https://www.agentsview.io) 是在你電腦上瀏覽 agent session 的免費工具，看得到每則訊息、每個工具呼叫、token 與成本。在這裡填入它的網址，Harness Relay 會在每個回合結束後、以及你重新命名對話時，把對話送過去。每個對話在 AgentsView 中是一個以對話標題命名的 session，底下是各 agent 自己的 session（首席成員和分群用的 session 也在內），成本也會加總。開源 agent 自己的 session 所在之處 AgentsView 讀不到（開源 agent 把每位成員的 session 存在 Harness Relay 家目錄中它自己的資料夾），所以這些成員改由 Harness Relay 送出它記下的 session：每次回覆前，上次回覆之後大家說了什麼；接著是它的思考、工具呼叫與輸出的結尾（指令、讀取或編輯的檔案、搜尋與擷取網頁，都像 Claude Code 自己的一樣顯示）、它請求的核准、它的回覆；最後是它的 token。AgentsView 認得模型時會依 token 算出成本；CLI 回報的成本不加到對話的成本，AgentsView 只在 `agentsview session usage` 中顯示它，網頁上看不到（你自己端點上的模型不回報成本）。在 AgentsView 刪掉這種 session 後，它會一直是刪掉的。這種 session 以成員名稱與它的 CLI 命名，AgentsView 會把它列為 Claude Code 的 session。用開源 agent 的首席成員或分群在 AgentsView 中沒有 session：Harness Relay 沒有記下它做了什麼。Copilot 的 session 由 AgentsView 自己讀取，來自它家目錄裡的 `session-state`，每次執行都會連結到帳號的那一個。在 macOS 與 Linux 上，AgentsView 也會顯示它們的 token 數，從 Copilot 的 `session-store.db` 讀取：每次執行的家目錄也會把這個檔案連結到帳號的那一個。在 Windows 上則不會顯示：那裡要連結到檔案需要開發人員模式，所以執行的家目錄只把 `session-state` 資料夾連結過去（用 junction），`session-store.db` 是它自己的，會跟著它一起刪除；Copilot 另外寫在 session 本身的總量（它的 `session.shutdown` 紀錄），AgentsView 不會算進去（用 AgentsView 0.46.1 讀 Copilot 1.0.109 在 Windows 11 上寫的 session 確認過）。成員若用的是 AgentsView 自己讀取 session 的 CLI 的[其他帳號](#多個帳號)，它的 session 會存在那個帳號自己的資料夾（`data/accounts/<cli>-<id>`，或各 CLI 自己的資料夾中的 `<cli>-<id>`），AgentsView 不會自己去讀：要把那個資料夾加進 AgentsView 的設定，它的 session 才會出現在對話底下（做法如下；某個 CLI 在那裡的 `dirs` 會取代 AgentsView 預設替它讀的資料夾，所以也要把平常那個列進去，例如 `~/.copilot`；Claude Code 與 Codex 的 `homes` 則是加在預設之外）。啟動 Harness Relay 的環境設了 `COPILOT_HOME`（且沒有設定各 CLI 自己的資料夾）時也一樣：Copilot 的預設帳號就在那個資料夾，AgentsView 要等它列進 `[agents.copilot] dirs`（或 `COPILOT_DIR`）才會讀。只接受這台電腦上的網址。更新失敗時（例如 AgentsView 沒有在執行），卡片上會說明原因，不影響對話。

- 設定網址之前就有的對話，會在它的下一回合結束後送出。
- 在 Harness Relay 刪除對話，已經送到 AgentsView 的內容會留著；需要的話請在 AgentsView 裡移除。
- **開啟用的網址（選用）**：**開啟 AgentsView** 預設打開上面的網址。想從其他裝置打開 AgentsView，例如[透過 Tailscale](remote-access.zh-TW.md#5-也瀏覽-agentsview選用) 用手機打開，就在這裡填那個網址。對話仍然送到上面的網址。

想在 AgentsView 中只看到 Harness Relay 的 session，先設定各 CLI 自己的資料夾（見上方），再執行一個只讀那個資料夾的 AgentsView：

1. 安裝 AgentsView（見[它的快速入門](https://www.agentsview.io/docs/quickstart/)）。
2. 在你的家目錄建立 `.relay-agents/agentsview/config.toml`：

   ```toml
   [agents.claude]
   dirs = []
   homes = ["~/.relay-agents/claude"]

   [agents.codex]
   dirs = []
   homes = ["~/.relay-agents/codex"]

   [agents.grok]
   dirs = ["~/.relay-agents/grok/sessions"]

   [agents.antigravity-cli]
   dirs = ["~/.relay-agents/antigravity/.gemini/antigravity-cli"]

   [agents.copilot]
   dirs = ["~/.relay-agents/copilot"]

   [agents.muse]
   dirs = ["~/.relay-agents/muse/data/muse/sessions"]
   ```

   Copilot 填的是它整個家目錄：AgentsView 從其中的 `session-state` 讀它的 session，從它的 `session-store.db` 讀這些 session 每個回合的用量（Windows 上執行時用的是自己的那一份，見上方）。開源 agent 在這裡什麼都不用設：Harness Relay 會自己送出它們的 session。CLI 的每個[其他帳號](#多個帳號)在這些資料夾旁邊都有自己的資料夾，以 CLI 的子資料夾名稱加上帳號的 id 命名（例如 `copilot-1a2b3c4d`、`muse-5e6f7a8b`；列出 `~/.relay-agents` 的內容就找得到）：把它加進那個 CLI 的清單，後面接上和預設帳號相同的路徑（`"~/.relay-agents/copilot-1a2b3c4d"`、`"~/.relay-agents/muse-5e6f7a8b/data/muse/sessions"`；Claude Code 與 Codex 則加在 `homes`，例如 `homes = ["~/.relay-agents/claude", "~/.relay-agents/claude-9c0d1e2f"]`），否則用那個帳號的成員的 session 不會出現在 AgentsView。電腦上有 AgentsView 支援的其他工具（Cursor、Gemini CLI……）時，它也會讀那些工具的預設資料夾。不想要的話，把它們列在 `disabled_agents`（見 [AgentsView 的設定說明](https://www.agentsview.io/docs/configuration/)）。
3. 讓它的資料放在那個資料夾，用你選的 port 啟動（這裡用 9999）。macOS 與 Linux：

   ```bash
   AGENTSVIEW_DATA_DIR=~/.relay-agents/agentsview agentsview serve --port 9999
   ```

   Windows PowerShell：

   ```powershell
   $env:AGENTSVIEW_DATA_DIR = "$HOME\.relay-agents\agentsview"
   agentsview serve --port 9999
   ```

   Windows 命令提示字元：

   ```bat
   set AGENTSVIEW_DATA_DIR=%USERPROFILE%\.relay-agents\agentsview
   agentsview serve --port 9999
   ```

   加上 `--background` 可以在關掉終端機後繼續執行；要停止時，用同樣的 `AGENTSVIEW_DATA_DIR` 執行 `agentsview serve stop`。
4. 在 **設定 → 進階 → 成員的工作紀錄 → AgentsView** 填入 `http://127.0.0.1:9999`，按 **儲存**。

AgentsView 預設會隱藏使用者只說了一則訊息的 session。你只傳過一則訊息的對話，會在你傳下一則訊息後出現，或在 AgentsView 的 session 篩選中開啟 **Include single-turn** 後出現。

想用手機瀏覽 AgentsView，見[用手機連線](remote-access.zh-TW.md#5-也瀏覽-agentsview選用)。

## 3. 開始對話：新對話與範本

在首頁按 **開始新對話**，或從側邊欄選 **新對話**。提問框寫著「想請團隊幫你做什麼？」：輸入或用麥克風口述問題，或在框還空著時點下方的範例（**規劃東京行程**、**做一個番茄鐘**、**解釋複利**），把完整的一句放進框裡，再修改或送出。每個範例都不需要你的檔案或帳號，團隊就能做完，可以直接送出試試看。欄位有文字後就能按 **送出問題**。最多可附加 10 個檔案和資料夾，排滿一列會在操作列下方換行。登入 Relay 後會在背景檢查 App 連線。按迴紋針前的**常用 App**（四個方格的圖示），勾選可用且想請團隊使用的服務，無法勾選的 App 會在名稱下方說明原因。可在設定完成連線或為助理啟用工具：無法勾選的 App 那一列會連到它需要的設定（例如 **連接郵件**），直接打開設定裡它的那一列。若透過 Codex 使用的 Slack 需要確認連線，按**檢查 Slack 連線**，讓 Codex 讀取你自己的 Slack 個人檔案。送出含 Slack 的草稿時會再確認一次。勾選的名稱會顯示在下方，和問題一起送出。每位助理依現有權限使用。需要連結服務時，按**管理 App 連線**，再按**返回新對話草稿**，原來的問題、附件和尚可使用的 App 選項都會保留。口述時再按一次麥克風即可轉成文字，按計時器旁的 × 可取消錄音。錄滿 2 分鐘會自動停止並開始轉寫。送出後會直接開啟對話，由首席成員開始組隊。如果需求缺少關鍵細節且猜測容易組錯隊或走錯方向，首席成員可以在組隊過程中直接提出 2–4 個簡潔的釐清問題並暫停等待（對話中或專案任務進行中的成員遇到模糊需求也能隨時提問）；這些提問都會發送通知並列入收件匣的**需要你處理**（專案任務亦列於**待我處理**），回覆後就會自動繼續組隊或工作，也可以隨時點**跳過，直接組隊**。沿用預設就能送出第一個問題，其他選項都收在 **更多設定**，那一行寫著檔案權限、資料夾名稱、團隊怎麼開始、首席成員要不要審閱團隊的回答（勾選前是 **首席成員不審閱**），以及有設定時的 **軟預算上限**。新對話預設 **替我核准**：成員可以修改資料夾內的檔案，超出範圍的請求會先由[首席成員](#首席成員)審查，再決定要不要問你。預設資料夾不能修改時（你的家目錄，也就是桌面 App 一開始用的資料夾，或 Harness Relay 自己的資料夾），則預設 **唯讀**。展開後可調整工作資料夾、檔案權限與核准方式；新對話不用填標題，首席成員會依你的問題替對話命名（見[對話列表](#對話列表)）。下面接著（中間沒有分隔線）是 **本次組隊後**，可選 **等我確認團隊** 或 **直接開始回答**（第一次的新對話會直接開始回答，下一個對話會記住你的選擇），以及預設不勾選的[首席成員審閱](#首席成員審閱)；接著是選用的 **軟預算上限**；最後是 **進階設定**，也就是[團隊檢查](#團隊檢查)。**送出問題** 固定在表單框內的底部。組隊選項與首席審閱會跟著上方欄位捲動，下方還有內容時會顯示向下箭頭，也可點箭頭往下捲。在同一視窗前往其他頁面時，問題、附件和設定會保留。在設定頁等待建立時，成功後可按 **開啟已建立的對話**；若失敗，可返回草稿查看原因並重試。點 **更換首席成員** 可前往設定，完成後按 **返回新對話草稿**。要檢視或編輯團隊範本，請前往 **設定 → 團隊**。

![手機的新對話中，依序有「常用 App」、迴紋針與麥克風三個圖示，下方有 10 個附件，錄音計時顯示 1:58](media/new-chat-zh-TW.png)

[查看展開的常用 App 清單與連線狀態。](../site/assets/media/docs/first-chat-new-chat-zh-TW.webp)

你不必為對話挑選團隊：首席成員會為每個問題選一個（見[自動組隊](#自動組隊)），依據的是這個頁面上的[範本](#範本)；設計團隊就是在範本裡進行。

### 自動組隊

每個新問題都有它的團隊。**首席成員**（見[首席成員](#首席成員)）會讀你的問題、到目前為止的對話（精簡過的）、目前的團隊，以及所有範本（內建與你自己存的）的完整內容（成員、角色、模式與輪數），然後決定沿用目前的團隊、直接套用某個範本、依範本調整（例如增減成員、改寫角色、換模式或輪數），或從頭設計新團隊。

它會依每個 coding agent 能做什麼來分配成員：每個已登入 CLI 的可用模型、各自支援的推理強度與預設推理強度，以及各 CLI 在工作目錄裡自己載入的內容（內建工具、skill、MCP 伺服器與它們的工具、subagent、plugin，不含你[設為不載入](#各-cli-自己載入的內容)的項目），再加上[工具庫](#工具庫mcp-伺服器skill-與記憶)：每個 CLI 的成員預設會拿到哪些 MCP 伺服器、skill 與記憶，以及目前團隊和範本裡每位成員實際拿到哪些。所以需要搜尋網路或使用某個服務的成員，會放在有那個工具的 CLI 上；困難的推理工作會用較強的模型或較高的推理強度。首席成員只看工具，不會改：誰拿到工具庫的哪些項目，維持你的設定（在設定頁和每位成員的 **工具**）。詢問各 CLI 載入了什麼（不會呼叫模型）是在它新成員會用的[帳號](#多個帳號)的家目錄裡進行，模型清單與預設值也以那個帳號為準；已經在其他帳號的成員，模型、預設值、自己的 skill 與 MCP 伺服器可能不同。在一個資料夾第一次詢問需要幾秒鐘（超過 20 秒還沒回答的 CLI，這次設計會標為未知）；之後首席成員會直接用上次的答案，並在背景重新詢問各 CLI。

每次自動組隊時，Harness Relay 會檢查已登入的帳號及 CLI 回報的方案用量。帳號或模型的額度用完時，會先從候選名單移除，直到額度重置；但它若會改用點數或付費用量繼續執行（見[方案用量](#方案用量)），就會保留，並告訴首席成員它每回合都要花錢，讓它優先選其他一樣合適的。沿用團隊、採用範本或設計失敗改用備援團隊時也會檢查。若成員使用的模型或帳號暫時無法使用，會先找能執行相同模型的其他帳號，再試同一 CLI 的其他可用模型，最後才試其他 CLI。若沒有可用的模型，卡片會說明，按 **讓團隊繼續** 可重新設計。部分 CLI 與模型來源無法回報額度，用量也可能在設計完成到團隊開始回答之間改變。

組隊失敗時，卡片會先列出本次改用哪個團隊。若首席成員已達用量上限，會說明額度與服務回報的重設時間。展開 **技術細節** 可以閱讀原始訊息。目前問題的卡片會提示你確認團隊、等候回覆，或繼續提問。

在團隊設計卡片裡展開標題正下方的 **團隊設計進度**，即可查看可用性檢查、首席 CLI 回報的工具活動與思考，以及各模型的實測結果。如果在設計中展開，設計完成後會維持展開。

確認或直接採用首席成員設計的隊伍時，Relay 會為每組不同的 CLI、帳號與模型開一個新 session，在空目錄中用固定的短提示測試回覆。這會增加等待時間，也可能使用方案額度或 API 點數。實測失敗時會嘗試其他可用配置，並再次驗證。原本用私人端點的成員會留在同一端點。若對話採完全存取並需要你確認團隊，實測會等你確認後才開始。若實測失敗，團隊會停下來，讓你重新設計。從「調整團隊」手動儲存時，會直接採用你提交的配置。實測能確認當下有回覆，後續流量、模型狀態或 CLI 選用的預設值仍可能改變。

它寫角色時（調整或設計團隊，或新增、改寫某個成員），會用那位成員的模型最適合的方式來寫：Claude、GPT、Gemini、Grok、Muse 與開放權重模型，各家都有自己對怎麼下指示的建議。首席成員只參考你已登入的 CLI 會跑的模型的建議，每個模型也會標明適用哪一份（Copilot 的 Auto 自己挑模型，所以沒有），唯讀的對話裡也不會要求修改檔案。每個角色的第一行說明這位成員是誰：隊友看到的就是這一行。你範本裡的角色則維持你寫的樣子。

- 首席成員的決定會以 **團隊設計** 卡片出現在對話中：沿用的目前團隊、直接套用的範本、依哪個範本調整，或新設計的團隊；原因；以及每位成員的完整角色，太長時會折疊成幾行（按 **顯示更多** 看全部，[分享出去的頁面](#分享對話)上也一樣）。
- 在新對話頁選 **等我確認團隊** 時由你確認：在卡片上按 **確認團隊**，團隊就會回答你的問題。確認之後，卡片會收合成一行（「已確認團隊：@Claude · 查看團隊」，接著顯示誰正在回答），把畫面讓給答案；按 **查看團隊** 可以再展開。確認前側邊欄會把這個對話標為 **等你確認團隊**；這段期間（甚至首席成員還在設計時）你寫的訊息會停在輸入框上方，和你的問題一起交給團隊。**調整團隊** 會開啟團隊設定，你可以自己修改這份設計，或請首席成員修改（見[對話中修改團隊](#對話中修改團隊)）；在那裡儲存修改也算確認。只有最新一份設計會出現 **調整團隊**：它就是現在的團隊，較早的卡片則是紀錄。用 **調整團隊** 或在 **團隊設定** 改了團隊之後，那張卡片會列出你設定的成員，並寫著*你調整過這個團隊*。agent 工作時（團隊回答中，或首席成員審閱回覆中），**調整團隊** 要等一下：它會停用到它們結束。
- 新對話頁選 **直接開始回答** 時（第一次的新對話就是這樣；或之後在 **團隊設定** 裡勾選 **直接採用首席成員組的團隊，不必等我確認**），團隊會立刻回答；卡片上仍會顯示首席成員選了什麼、為什麼（**已直接採用**）。團隊開始回答後，卡片會收合成一行（「@Claude 正在回答 · 查看團隊」），把畫面讓給答案；按 **查看團隊** 展開，**存成範本** 與首席審閱的勾選框都在裡面。
- 不是每則訊息都是新問題。追問上一題單獨回答的成員（這時的預設，見[追問一位成員](#追問一位成員)）、定向追問、回答 agent 的提問、@ 目前團隊成員的訊息（由被 @ 的成員回答）、**讓團隊繼續**、**重試** 與自動任務的訊息，都會直接交給目前的團隊，不會重新設計。
- 留任的成員（名稱與 CLI 都相同）保留你替他們設定的 **工具**。帳號也相同時會接續原本的 session。新成員及更換帳號的成員會從頭讀取對話。
- 工作目錄與對話的檔案權限由你決定；首席成員不能更改，也不能將任何成員提高到對話權限之上。在 **允許修改檔案** 或 **完全存取** 的對話中，首席成員能看到既有的成員權限上限，並可主動為非寫入角色提議更嚴格的權限上限（例如將審查者、評論者、研究員或評測者設為 **唯讀**），並在 **團隊設計** 卡片上以徽章標示。
- 卡片上有 **團隊回答後，請首席成員審閱回覆** 的勾選框，只有你能切換（見[首席成員審閱](#首席成員審閱)）。
- 如果團隊是首席成員設計或調整的，卡片會問你要不要保留：按 **存成範本** 就會存起來（可以重新命名），之後會出現在 **範本** 中，讓首席成員直接選用。直接套用的範本或沿用的目前團隊本來就在，卡片不會詢問。
- 若指定的首席成員無法執行，團隊設計卡片會標明該 agent，並提示可到 **設定 → 成員 → 首席成員** 切換。首席無法執行或設計無法採用時，會沿用目前的團隊，並替換其中無法使用的帳號或模型。第一個問題會採用「一般問題智囊團」的角色。設計時若按 **停止**，按 **讓團隊繼續** 或提出下一個問題時會重新設計。
- 原本要在尚未就緒的 CLI（未登入，或沒有模型來源的開源 agent）上執行的成員，會改用首席成員的 CLI。首席成員可以安排任何已就緒的 CLI，包括開源 agent，並使用它們選單裡列出的模型。
- 編輯問題（見[複製、編輯與重試](#複製編輯與重試)）會為它重新設計團隊（定向追問會保留來源，修改後 @ 了成員則由被點名的成員回答），並需要再確認一次（勾了直接採用時則不必）。
- 卡片上的 **不採用，沿用目前的團隊** 會婉拒這份設計，改由原本的團隊回答（第一個問題，或首席成員本來就沿用團隊時不會出現）。在你確認或不採用之前，對話仍保留目前的團隊：**重試** 或編輯較早的訊息都還是用它（並刪除等待中的設計）。等待期間，**團隊設定** 會顯示這份等待中的設計，在那裡儲存就會照你修改後的樣子採用。
- 團隊有 Grok 成員、而 Grok 還不信任工作目錄時，卡片會在你確認前提醒你，並附上 **信任這個資料夾**。

### 追問一位成員

送出前，輸入框上方那一行會寫出接下來由誰回答。上一題只有一位成員回答時，下一題預設也由他回答：**接下來由 @QA 回答 · 改問全隊**，輸入框寫著「想接著問什麼？」。按 **改問全隊** 會保留草稿，依原本的團隊模式送出；在自動組隊的對話中，那一行會改成「這題會重新組隊」，由首席成員組隊。按 **改問 @QA** 可以改回來。

上一題有幾位成員回答時，接下來由全隊回答，除非你的字句指回其中一位。假設 QA 回報 `LOGIN_TIMEOUT`，Dev 隨後也發了言。在輸入框打「剛才的 LOGIN_TIMEOUT 是什麼原因？」：如果只有 QA 的回覆提到這個錯誤碼，就會顯示 **接下來由 @QA 回答**。Relay 在本機比對草稿與上一輪已完成的回覆，依測試名稱、檔名、錯誤碼或引句找出作者。兩位成員都提過同一線索，或只輸入「那為什麼？」，都會沿用團隊流程。

**側邊私下追問（整則回覆或選取文字）。** 想針對某位成員的回覆追問細節，但不想把問答寫進主對話、也不想讓其他成員之後看到，有兩種方式：
- 點任一則已完成回覆下方的 **追問圖示**（對話框裡一個問號），針對整則回覆私下追問該成員；或
- 直接在成員已完成的回覆中 **選取一段文字**，再點選取範圍旁浮出的 **追問 @成員** 按鈕。

兩種方式都會在對話右側打開 **側邊追問面板**（與展開互動畫布、預覽面板共用右側空間；手機與平板為全螢幕面板）。側邊輸入框同樣支援上傳檔案、圖片或資料夾附件（點擊附加、貼上或拖曳）與語音輸入，且側邊附件與側邊回覆中原生生成的圖片、音訊與影片皆存放在該追問專屬的隔離資料夾，主對話中的其他隊友或其他側邊追問都無法讀取，並可直接在側邊面板內顯示與播放。若原回覆包含思考或工具步驟，Harness Relay 會在開啟新側邊追問時自動把該則回覆本身的思考過程帶給原作者（面板上方會顯示提示，且不會外流給其他隊友），讓成員在回答追問時更準確說明原本的推論依據。側邊追問遇到暫時性模型伺服器連線失敗時也會自動重試或切換備援模型／帳號並顯示恢復提示，在 Harness Relay 重啟後自動接續回答，且失敗或已停止的回覆下方提供一鍵 **重試** 按鈕。你也能像主對話一樣**編輯並重新傳送**任一則追問問題（會清除該段追問中之後的問答與其生成媒體，並保留該問題原本的附件），成員回覆下方則會一併顯示耗時、回報費用（USD）與 token 用量。側邊追問固定在唯讀且獨立的 session 中進行，問答絕不會進入主對話，也不會被其他隊友看到：
- 進行過 **整則回覆追問** 後，該回覆下方的追問按鈕會變成帶次數的彩色膠囊，一眼就知道有過往追問紀錄，點一下就能直接打開歷史。
- 進行過 **選取文字追問** 後，那段被選取的原文會保留底色標記，隨時點擊（或鍵盤按 Enter）就能直接開啟該段文字的追問歷史。
- **分享對話** 時，分享範圍內的追問紀錄膠囊與選取文字底色標記都會保留在分享頁上，讀者直接點擊就能在側邊面板查看完整追問歷史（無須 JavaScript，生成的圖片會一併內嵌，音訊與影片則顯示安全佔位提示）。

有草稿時只有 **送出** 一個按鈕；輸入框空著時，按 **讓團隊繼續** 可以不寫新訊息讓團隊接著做。有事情需要你決定時（核准、待送出匣裡的郵件或貼文、交給你的瀏覽器），輸入框上方會提醒：輸入框閒置時顯示「還有 1 件事等你決定 ›」，輸入時則在回答對象旁顯示件數。兩種提醒都會帶你回到那張卡片。團隊工作時，輸入框上方有一列成員狀態：等待中、正在工作（藍點）、已完成（勾號）或「沒能完成。」；失敗的成員在這一輪結束後仍留在這列，旁邊有**重試**。這一列永遠只有一行：成員放不下時可以左右滑動或捲動，每次換人工作時，它會自動把正在工作的成員捲到最前面（這一輪結束後則是第一位出錯的成員）。工作超過十秒時會多一行「還在處理，可以先去做別的。」，輸入框照樣可以打字。頁面和 Harness Relay 的連線中斷時，頂端會出現一條安靜的橫幅，說明連不上這台電腦上的 Harness Relay、草稿還在，並寫著「正在重新連線」；左邊的點是琥珀色，畫面上已有卡片在等你決定時則是藍色。恢復連線後橫幅會自己消失。

定向追問在各模式下都只讓該成員回答一個回合，略過組隊與接力交棒。團隊設定、輪數及選用的首席審閱會照原設定運作。

![關於登入逾時的追問由 QA 回答](media/follow-up-zh-TW.png)

### 用 / 挑技能

在訊息開頭，或訊息開頭的 @ 成員之後（`@Bob /`）打 `/`，會列出成員能用的技能，繼續打字可以依名稱或名稱中某一段的開頭篩選（打 `doc` 會找到 harness-relay-doctor）（方向鍵加 **Enter** 或 **Tab** 選取，**Escape** 關閉清單）。**harness-relay-doctor** 永遠排第一，標為**內建**，只交給設定的**首席成員**執行（即使該對話的團隊裡沒有使用首席 CLI 的成員也一樣）。接著是各成員從工具庫拿到的技能（**技能庫**），最後是各成員的 CLI 自己載入、照 Harness Relay 執行時留下的技能（**CLI 自帶**，見[各 CLI 自己載入的內容](#各-cli-自己載入的內容)）。每一列寫出交給誰，以及技能的說明，太長時以「…」截斷；游標移到該列可以看到完整說明。訊息明確 @ 了成員時，清單只列他們的技能；若只是預設追問某位成員而未 @ 成員，首席成員的內建技能仍會一併列出。還沒有團隊的對話（例如組隊被停下），則列出你能用的每個 coding agent，首席成員的排第一（且只有它列出內建技能）。**新對話**、**新自動任務**與**新專案**的輸入框也有這份清單（見下文）。訊息其他位置的 `/` 只是文字（`ls /`、路徑），按 **Enter** 就會送出。打開清單不會再去問各 coding agent 載入了什麼：顯示的是它們上次的回答（在設定裡該 CLI 的卡片按**詢問**會重新問）；在這個工作目錄還沒問過的，才會問一次。

選了技能會把 `/名稱` 放進訊息，輸入框上方寫明這則**直接交給**該成員、**不經首席成員組隊**：只有那位成員回答一次，任何模式都一樣，接力模式下也不交棒，你回答它的提問後也一樣（還沒有團隊的對話，那個 coding agent 會成為唯一的成員；但內建技能會直接由設定的首席成員執行，不會為對話建立團隊）。按**取消技能**會把 `/名稱` 拿掉，從文字裡刪掉它也一樣。送出的訊息會標出用了哪個技能。只有團隊閒置時才能挑技能：團隊工作中、佇列裡有訊息，或有成員在等你回答時都不行。選好技能後團隊才忙起來（自動化、另一個瀏覽器）時，技能會等著，**送出**按鈕會停用，直到團隊再次閒置，或你取消技能。那位成員在等你回答時按**略過問題**，它會不帶回答、自己繼續。編輯訊息時，只要 `/名稱` 還在就保留技能；在該成員的回覆按**重試**，它會再帶著技能單獨回答。開啟首席審閱時，首席成員會審閱這則回覆，和追問一樣。

一則訊息最多可以挑五個技能，在訊息開頭一個接一個（`/review /test 修好登入`），給同一位成員或不同成員（`@Alice /review @Bob /test`）；清單不再列出已經選了的，選滿時會說明。多個技能一律經首席成員組隊，不會直接交給單一成員：上方那行寫明這些技能**交給首席成員組隊，由它分配給成員**。首席成員為這個問題組隊，同時知道要分配哪些技能（在你自己設定團隊的對話，也知道各是從哪位成員的技能挑的），為每個技能指定一位成員，它的卡片會在每位成員的名字旁列出分到的技能；團隊接著依它的模式與輪數回答，每位成員在這個問題的第一個回合會被告知分到的技能；接力模式下，每位分到技能的成員都會開始，就像你 @ 了他們，不論團隊的接力棒數多少；訊息 @ 了其他成員時，分到技能的成員也照樣參與。首席成員沒分配的技能，交給該 coding agent 的第一位成員；團隊裡沒有成員使用那個 coding agent 時，對話會說明，訊息上這個技能會標為**沒有成員使用**。

- **[自動組隊](#自動組隊)的對話**，以及還沒建立的對話，這個團隊和那裡的任何組隊一樣：立刻採用，或等你確認後採用。
- **你自己設定團隊的對話**，這個團隊會等你確認，除非在**團隊設定**勾了**直接採用首席成員組的團隊，不必等我確認**；對話不會因此改成自動組隊。確認後由那個團隊回答，每個技能交給首席成員指定的成員；選**不採用，沿用目前的團隊**，則由你的團隊回答，每個技能交給你當初挑選它時對應的成員。

送出的訊息會標出每個技能和用到它的成員。其餘規則和單一技能相同：只有團隊閒置時才能挑，按**取消這些技能**會把它們全部從文字裡拿掉。編輯訊息時，保留 `/名稱` 還在的技能：還有兩個以上就再經首席成員組隊，只剩一個就直接交給用過它的成員，一個都沒有就成為一般訊息；技能的成員已離開團隊時，若只剩這一個技能，或是你自己設定團隊的對話，就無法保留；自動組隊的對話還有兩個以上時，會交給首席成員重新組隊，不論原本是誰用的。在回覆按**重試**，那位成員會再帶著它的技能回答。

**新對話、新自動任務與新專案**的第一則訊息輸入框也有同樣的清單：還沒有團隊時，依那裡選的資料夾與權限，列出你能用的每個 coding agent，首席成員的排第一（且只有它列出內建技能）。選一個技能，那個 coding agent 就成為對話唯一的成員，不經組隊（若是首席成員的 coding agent，就用首席成員的模型、思考強度與帳號；若是內建技能，則直接由設定的首席成員執行，不建立團隊）；選多個則交給首席成員組隊。自動任務會記住它的技能，每次都帶著技能送出訊息：一個只直接交給它的成員；多個和在對話裡一樣經首席成員組隊，但是在儲存自動任務時，而不是每次執行時。新自動任務建立時就為它們組隊。既有對話的自動任務（清單列的是對話的成員），儲存時若有它原本沒有的多個技能，首席成員會為它們組隊（輸入框旁那行寫明**儲存後由首席成員為它們組隊**），你自己設定團隊的對話也一樣：那裡這個團隊會等你確認，除非勾了**直接採用首席成員組的團隊，不必等我確認**，確認之前自動任務的時間都會略過。確認後由那個團隊使用這些技能，每個交給首席成員指定的成員；選**不採用，沿用目前的團隊**，每個技能就留給你選取時對應的成員。之後以同樣的技能再儲存（換訊息或時間），或拿掉其中一個技能，都不會再組隊；在自動任務視窗按**重新組隊**，首席成員會依已儲存的技能重新組一次（例如組隊失敗或被你停止後；有修改要先儲存）。它的設計在等你確認時，要先確認或拒絕，才能再以啟用的狀態儲存自動任務。首席成員組隊期間到的時間會稍後再送，每次開新對話的自動任務也一樣；設計在等你確認時到的時間則略過。團隊正在回覆、有設計在等你確認、有成員在等你回答，或佇列裡還有訊息時，新的技能會被拒絕，什麼都不會儲存。每次執行都不組隊，因為那時可能沒有人能確認：每次都由對話的團隊依它的模式與輪數回答，每個技能由它的成員使用；接力模式下，每位有技能的成員都會開始，就像你 @ 了他們。既有對話還沒有團隊時，自動任務保留它為某個 coding agent 存下的技能，但在對話有成員之前只接受首席成員的內建技能。帶技能的訊息絕不排進佇列：時間到時團隊正在回覆或還有訊息在等，會一直重試到團隊空下來，過一陣子仍不行就略過，和任何無法送出的自動任務訊息一樣；技能的成員已離開團隊，或不再提供那個技能時，那一次會失敗並說明原因，直到你重新選取。在**新專案**的目標裡選了技能，專案會從一個任務開始，用這些技能送出目標（原本的開始方式選項會換成一段說明），並直接帶你進入那個任務；目標存下時不含技能名稱。

**harness-relay-doctor** 幫你精簡 coding agent 每個回合都會載入的東西，讓每回合用更少 token、回覆更快也更聚焦。首席成員會讀一份報告：這裡能用的每個 coding agent 自己載入了什麼（MCP 伺服器與其工具、指示與記憶檔及各約多少 token、技能、外掛、hooks、子代理與內建工具）、已經拿掉的與還能拿掉的，以及工具庫給它的東西。接著它一次處理一個區塊，省最多的先，問你用到哪些，說明關掉每一項能省什麼、會少什麼，每則回覆結尾附上步驟卡片，連到設定裡對應的位置。它自己什麼都不改：由你動手，它的下一則回覆再處理下一個區塊。全部做完後，在每張卡片再按一次**詢問**，確認現在執行時載入了什麼。

### 問題用量明細

在提問下方展開 **問題用量明細**，查看組隊規劃、每次模型可用性檢查、每位成員的回合，以及首席審閱各自回報的輸入 token、輸出 token 和美元費用。若有開啟實驗室的**決策模型**，這個問題期間觸發的每個決策點也會列在執行階段中，顯示決策模型的機率、是否通過（以及通過時的判定結果）與當時設定的閾值（token 與費用欄顯示為「—」）。當[本機工具輸出壓縮代理](#省-token-優化)在成員回合中實際省下工具輸出字元時，該成員下方也會列出**省 Token 優化**列（顯示壓縮處數或沿用先前壓縮、跨工具指標次數、快取前綴是否穩定，以及保守估計的 `省 ~N` 輸入 token），表尾並顯示**估計節省輸入**；決策模型與壓縮列都不會更動**已回報小計**。可以比較同一題的不同階段，也可以比較兩次提問的分工。CLI 未提供的數字顯示為「未知」，已回報小計只加總有數字的項目。背景命名與分組、首席成員的核准審查等其他執行不在表內。舊對話的組隊費用保留合計。編輯或重試會取代受影響的訊息，表格以對話目前保留的紀錄為準。

- **追問特定成員。** 例如「`@QA` 哪個測試失敗？請給我錯誤訊息和重現條件。」有團隊時，點名會略過這次自動組隊。圓桌及平行模式由被點名的成員作答；接力模式從被點名的人開始，可依需要繼續交棒。已開啟的首席審閱照常執行。
- **按工作選模式。** 實作後再審查，適合接力。需要各自提出獨立判斷，適合平行。需要每位成員聽過其他意見再討論，才增加輪數。
- **在角色欄寫交付內容。** 例如請實作者列出變更檔案、測試結果與待決問題；審查者回報風險與證據。下一位成員讀得到這些回覆，可以直接接著做。

![問題用量明細](media/question-usage-zh-TW.png)

<a id="首席-agent-審閱"></a>

### 首席成員審閱

每個新對話都預設關閉：新對話頁面與新自動任務頁面每次都不勾選 **團隊回答後，請首席成員審閱回覆**，不會記住你上次的選擇。只有你能切換：在那裡勾選，或之後在 **團隊設定**、最新一張團隊設計卡片上的勾選框切換（任何對話都可以開啟）；首席成員不會開啟或關閉它。如果只改了這一項，而且沒有團隊設計在等你確認（那時儲存會照常確認設計），團隊回覆中也能在 **團隊設定** 儲存，即使其他地方需要修正（例如資料夾不存在）也可以，所以沒有[自動組隊](#自動組隊)的對話，也可以為正在回答的問題切換。切換後，團隊正在回答的問題（如果還沒回答完）與這個對話之後的每個問題都照新的設定，直到你再次切換；下一個新對話仍然預設關閉。自動任務每次開的新對話（**每次開新對話**）沿用自動任務所在對話的設定，和它沿用的其他設定一樣。分支一開始的設定，是你建立分支當下對話的設定，和它複製的其他設定一樣，而不是你分支的那則回覆當時的設定。開啟時，團隊每次回答完，首席成員就會讀過新的回覆，在後面加上一張 **首席成員的審閱** 卡片：

- **摘要**：團隊做到哪裡。
- **特別注意**：需要你留意的地方，各有類型——**風險**（bug、安全問題、資料遺失、破壞性的步驟、超出你要求的修改）、**待你決定**（需要你做的決定）、**意見分歧**（成員意見不同，或某則回覆和先前的矛盾）、**待確認**（依賴之前應該先驗證的說法、假設或結果）或 **注意**——它針對哪位成員（點名稱就會跳到那則回覆中它引用的文字，那段文字會被帶到對話中間並短暫加強顯示；沒有引用文字時跳到那則回覆）、針對那則回覆中的哪些原文，以及為什麼。這些文字也會以該類型的顏色標在回覆裡，回覆的標頭會顯示首席成員在這則回覆指出幾處（**⚑ 2 處注意**，顏色取最嚴重的類型；點一下回到卡片）。沒有需要特別注意的地方時，卡片也會說明。
- **建議的下一步**，最重要的在前：只有你能做的（**你**：做決定、在自己的電腦上試、部署……）與團隊接著可以做的（**團隊**）。**交給團隊** 會把那一步的訊息（寫給應該做這件事的成員）放進輸入框，讓你修改或送出。

首席成員讀的是從你最新的問題開始說的內容（如果它上一次審閱在那之後，就從那次審閱之後開始；對話中途才開啟，或隔一陣子再開啟時，它讀的是你最新的問題，而不是之前的全部內容；你接連寫下、中間沒有完成的回覆的訊息算同一個問題，例如在設計團隊時或設計等你確認時寫的，或在被停止、失敗或 pass 的回覆之後寫的）：你的訊息與團隊的回覆，加上每個回合修改的檔案、之前對話的摘要，以及它上一次審閱說了什麼，避免重複。平行模式中每位成員在自己的 worktree 工作，它會知道每位成員的修改在哪裡。它會等團隊這次做完才審閱：團隊在等你回答問題時不會（你回答之後才審閱，連同那個問題），你的訊息還在等團隊時也不會。審閱進行中，**■ 停止** 會停止它，取消勾選（在 **團隊設定** 或設計卡片上）也會。送出訊息同樣會停止它，你的訊息則立刻送出，輸入框也這樣說明：你送出的任何訊息都不會等審閱。它和其他訊息一樣是新的問題：在[自動組隊](#自動組隊)的對話中，首席成員會為它組隊（除非你 @ 了成員，那就由他們回答），下一次審閱也會把被停止的那次的回覆一起讀。首席成員審閱期間工作目錄不會被鎖住，其他對話可以使用：如果這段期間有其他對話佔用了它，你的訊息照樣送出，你的團隊則改在資料夾的副本裡工作（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)）。否則，如果你的團隊會寫入這個資料夾，從你送出到新的執行開始為止，這個對話都會保留它，其他對話不會在這中間佔用。其他需要對話閒置的操作也會等審閱，不論哪種模式：**讓團隊繼續**、**套用到資料夾**、**重試**、編輯訊息，以及儲存 **團隊設定**（單獨改首席成員審閱勾選框除外），都要等審閱結束或你停止它，因為首席成員這段期間會讀團隊的 worktree 與工作目錄。審閱被停止之後的重試或編輯，和任何回答一樣會被審閱，連同被停止的審閱留下的回覆。只有審閱期間到期的自動任務的訊息會等審閱，放在佇列區（**略過審閱並立即送出** 會立刻送出它；這段期間另一個對話佔用了資料夾時，就在資料夾的副本裡進行，和送出訊息一樣）；審閱結束後由目前的團隊回答，下一次審閱也會讀它。如果你在那次審閱期間送出訊息，自動任務的訊息會在同一次執行中先送出：在自動組隊的對話中，它屬於首席成員要組隊的那個問題；如果你是自己確認首席成員組的團隊，在你確認那個團隊之前，自動任務之後的時間都會略過。如果審閱結束時有其他對話正在那個資料夾寫入，團隊就在資料夾的副本裡回答它。首席成員的模型連線有問題、服務過載或遇到速率限制時，審閱會像成員的回合一樣在同一個模型上重試（見[對話](#4-對話)的**模型失敗時**），這段期間卡片仍顯示正在審閱。審閱失敗或被你停止時，卡片會說明；下一次審閱會把這些回覆一起讀時，卡片也會說明（首席成員審閱關閉時，則說明要等你重新開啟，這些回覆才會被審閱）。開著[決策模型](#實驗室)的首席審閱預篩時，它判斷不需要的審閱會被略過，卡片會說明。失敗或略過的審閱卡片是對話最後一則訊息、團隊也沒在工作時，**再審閱一次**（略過的卡片是**仍要審閱**）會讓首席成員現在在同一張卡片上審閱同樣的回覆，團隊不用重新回答，對話的其他部分也不會改變；中途停止的話，卡片會回到原本的樣子，再加上被停止的那次審閱花的時間與費用。之後如果又回答了其他問題，下一次審閱就讀不到它們，卡片也不再提下一次審閱；分享頁面則拿掉這句說明。**搜尋** 找得到審閱的內容：摘要、說明、它引用的文字與下一步。卡片會顯示審閱花的時間、費用與 token。agent 永遠看不到這張卡片：要請他們做某一步（或其他事），請你自己送出。首席成員只會讀，不會修改任何檔案。

**要付出的成本。** 開啟之後請留意：每次回答之後都會多執行一次首席成員的 CLI，也就多一次要付費的執行（自動任務在沒有人看著時的執行也一樣），而且審閱結束前對話都算忙碌中（見上文）。如果首席成員的 CLI 無法在這個專案中執行（沒有登入，或拒絕專案自己的設定），卡片會說明它無法審閱：請在那個對話中關閉首席成員審閱，或在設定頁換一個首席成員（見[首席成員](#首席成員)）。

### 團隊檢查

在可修改檔案的對話中，Harness Relay 用同一份規則檢查整個團隊的工作，包含完全存取的對話。團隊回答後執行檢查，hook 則在各 CLI 涵蓋的工具呼叫前後執行。在**團隊設定**中，展開**進階設定**即可編輯規則。在**新對話**中，請先展開**更多設定**；**新自動任務**在最後一步的**更多設定**裡。編輯範本時，在最後一步的**更多設定**裡（新對話會帶進它範本的規則；對話有了自己的之後，換團隊或換範本都不會覆蓋）。**設定 → 工具 → 工具庫**的 **Hooks** 和**團隊檢查預設**決定每個新對話和新自動任務一開始帶著的規則，在那裡可以修改或拿掉；你還沒改過時，首席成員選用的範本若有自己的規則，會加進來（範本有 commit 格式時，以範本的為準）；之後再改預設，不會動到之前建立的對話和自動任務：

- **受保護路徑**：團隊不能新增、修改或刪除的檔案，一行一條，寫法同 `.gitignore`（`.env`、`*.pem`、`secrets/`、`config/prod.yml`），每個工作目錄都適用。被 git 忽略的檔案也會檢查：Harness Relay 比對的是磁碟上的檔案，不是 git 看到的。Claude Code、Codex、Copilot、Antigravity 和開源 agent 也會在寫入前就拒絕，各自擋得到的範圍不同（完全存取時較少；Linux 上只擋一輪開始時已存在的檔案）：[沙箱 → 團隊的受保護路徑](sandboxing.zh-TW.md#團隊的受保護路徑)寫明每個 CLI 涵蓋哪些工具和指令。Grok 和 Muse Code 還沒有。
- **commit 格式**：每個 commit 的標題都要符合的正規表示式（**填入 Conventional Commits** 會幫你填一個）。只在圓桌和接力模式檢查；平行模式套用結果時不帶 commit。
- **指令**：必須成功的指令，例如 `npm test` 或 `npm run lint`（**新增指令**），各有要執行的資料夾（相對於第一個工作目錄，或任何工作目錄內的絕對路徑）、時間上限，以及**試跑**：在現在的工作目錄上跑一次，確認它在檢查裡能跑。低於完全存取時在 Harness Relay 自己的沙箱裡執行：沒有網路，只能寫工作目錄，環境變數只有 `PATH`、`HOME` 等基本的，加上 `CI=1`；完全存取時不經過沙箱，和 agent 一樣；原生 Windows 上還不能執行。測試要開自己的伺服器時，macOS 上要開啟**允許所有本機連接埠**；要開自己的 socket 時，Linux 上要開啟**允許所有 Unix socket**：兩者都會讓指令接觸到這台電腦更多東西（開啟的地方有說明），只對需要的指令開啟。沙箱裡無法執行瀏覽器和端對端測試。指令在圓桌和接力模式、團隊做完、而且這一輪改了東西時執行；平行模式則在你套用某位成員的結果時執行，對象是你的工作目錄加上那個結果（在一份副本裡，並連進你已安裝的依賴；只要沙箱能啟動，完全存取也在 Harness Relay 的沙箱裡），沒通過的結果不會套用，直到你在它的卡片上按**仍要套用**（或在它改到指令會讀的東西時，按**確認後執行指令，通過就套用**）；副本裡沒有你其他被忽略的檔案（`.env.test`、建置出來的資料夾）、submodule 和 LFS 檔案，需要它們的測試在那裡會失敗；這一輪改到了指令會讀的東西（測試或 lint 設定、`.npmrc`、`package.json` 的 scripts、指令提到的腳本）時，會等你確認（**確認後執行指令**），之後的每一輪也是，agent 也不會被要求把那個修改改回去。**■ 停止**會停下執行中的指令；它就算無法執行，不代表團隊的工作有問題：不會擋住任何訊息，agent 也不會被要求修正它（原生 Windows 上不執行指令，也是這樣）。
- **團隊做的應用程式必須能在預覽中開啟**：團隊回覆完後，每一輪新增或修改的應用程式（它寫了 `Dockerfile`、compose 檔、`package.json`、首頁，或 `app.py`、`main.go`、`server.js` 這類應用程式入口的資料夾），都必須能照檔案現在的樣子在[應用程式預覽](#預覽應用程式)中執行：從 `Dockerfile` 或 compose 檔、作為有 `package-lock.json` 和 `start` 或 `build` 指令碼的 npm 專案，或作為首頁。Relay 只讀檔案來判斷，不會建置任何東西。沒有可執行指令碼的函式庫或 workspace `package.json`，以及依賴資料夾裡的檔案（`node_modules`、`.venv`、`vendor`…）都不算應用程式。未通過的應用程式要能執行才會通過：之後某一輪只改了其他檔案，不會讓它通過。這一輪沒做出應用程式就沒有東西要檢查；只有這條規則時也不會有卡片。套用平行模式的結果前若有其他規則要檢查，也會再檢查一次應用程式。agent 會被告知：有伺服器的東西和終端機程式都要有 `Dockerfile`，並在回覆中連結它。
- **請剛剛那位成員重試**（編輯區的第二步；選**先問我**就關閉）：未通過的結果會自動交回團隊，就像按**請成員修正**一樣。它會交給未通過項目提到的那位成員，否則交給最後修改檔案的成員，訊息上標著 **Relay 自動修正 1/3**。連續最多三次；之後對話會說明並 **交還給你**（你會像需要你時一樣收到通知），直到你請成員修正、略過檢查、按 **重新檢查** 後通過了，或傳訊息給團隊。只有未通過的會交回，無法執行的檢查（找不到指令或超過時間上限）不會。團隊在等你回答、你在回覆期間寫的訊息還在佇列裡等著（由你決定）、按了 **■ 停止**、沒人看著的自動任務那一輪，或修正的那一輪沒改任何檔案時（沒有新東西要檢查），都不會自動交回。你自己請成員修正，次數就重新計算。
- **Hook**：成員每次使用自己的工具時，Harness Relay 在前後執行的指令（**新增 hook**），各有執行的時機（**執行前**或**執行後**）、哪些呼叫（**指令**、agent 自己的工具做的**檔案修改**，或**所有工具呼叫**）、資料夾和以秒計的時間上限。平行模式會把工作目錄內的絕對 hook 路徑對應到該成員的 worktree。**執行前**的 hook 沒有成功（exit 0）就拒絕那次呼叫，它的輸出就是 agent 收到的原因；無法執行或超過時間上限也會拒絕。**執行後**的 hook 沒有成功，它的輸出會交給 agent 修正：呼叫已經執行，不會撤銷。hook 從環境變數讀這次呼叫，絕不放進它自己的指令：`RELAY_HOOK_COMMAND`（指令那一行）、`RELAY_HOOK_FILES`（修改涉及的檔案，一行一個完整路徑）、`RELAY_HOOK_TOOL`（agent 對它的工具的稱呼）、`RELAY_HOOK_KIND`、`RELAY_HOOK_INPUT`（呼叫的參數，JSON）、`RELAY_HOOK_AGENT`、`RELAY_HOOK_CLI`，呼叫之後還有 `RELAY_HOOK_OUTPUT` 和 `RELAY_HOOK_FAILED`。它們和指令一樣執行（低於完全存取時在 Harness Relay 自己的沙箱裡，每次呼叫都會等它們跑完），只在可以修改檔案時執行，原生 Windows 上還不行，目前也只有用 Claude Code、Codex、Copilot、Muse Code 和 Pi 的成員才有：用其他 agent 的成員不經過 hook，它的回覆會註明。每次拒絕和沒有通過都會在回覆裡註明。hook 的指令從工作目錄執行的腳本（`./scripts/allow.sh`、`sh ci/check.sh`、`node tools/check.js`）會像受保護路徑一樣受保護，成員就不能靠改它讓 hook 失效。所以請讓 hook 執行它自己的腳本，不要執行團隊會改的檔案或 build 會重寫的檔案（`node dist/index.js`、測試檔）：那個檔案一改，檢查就不會通過。只有那個腳本：hook 用其他方式執行的（`npm run …`、完整路徑）或腳本讀取的東西，請自己列進**受保護路徑**，或放在工作目錄以外。長到 hook 讀不完的呼叫（超過 100 KB 的指令）會在執行前拒絕，不會只判斷一部分。用 Claude Code 時，**執行後**的 hook 只在呼叫成功後執行。 Codex 也可能省略失敗呼叫的事後 hook。它的事前 hook 涵蓋啟動 shell、patch，以及支援的本機和 MCP 工具。向既有 shell session 輸入或使用網路搜尋等代管工具時，Codex 不會送出事前事件。你在 Codex 信任的原生 hook 可以在團隊檢查原始輸入後改寫它。見[架構 → 團隊檢查](architecture.zh-TW.md#團隊檢查)。

編輯區分三步，頂部有「1 / 3」，左邊是**返回**。**每次回答完，要確認什麼？** 用句子列出規則，例如「每次回答完，確認沒有改到 .env、\*.pem」，每條旁邊有 × 可以拿掉；**不要改密鑰**、**成果要能打開**、**先跑測試** 會加進常用的規則（常見的密鑰檔、App 預覽檢查、`npm test`），上面的每個欄位都在**詳細設定**裡。**沒過的時候誰來改？** 選 **請剛剛那位成員重試**（還沒有規則的清單預設選這個）或 **先問我**。**確認這些規則** 會列出摘要，每個部分旁邊有**修改**可以回到那一步；已經有規則的清單會直接打開在這裡。在哪一步都可以由外層儲存（**儲存**，或隨你建立的對話、自動任務、範本一起）。

以上每個地方的編輯區，每一步都有 **幫我填好**，會打開 **請首席成員撰寫規則**，替你寫出整份規則（這類欄位怎麼運作，見[首席成員](#首席成員)）：說說團隊不能弄壞什麼，例如「改完都要跑測試和 lint，不能動 .env 和 lockfile」，再按 **撰寫規則**。在對話裡，或在**新對話**和**新自動任務**頁面上，它會先唯讀查看工作目錄裡的專案：`package.json` 的 scripts、Makefile、CI workflow（例如 `.github/workflows`）、測試與 lint 設定，以及貢獻指南，讓它提出的指令確實存在於專案中，照原樣就能執行。它不會提出需要網路的指令（低於完全存取時指令沒有網路），只在指令需要時才開啟**允許所有本機連接埠**或**允許所有 Unix socket**，只在你要求、或專案寫明了它的慣例時才加 commit 格式，hook 也只在你要求時才加；原生 Windows 上還不能執行指令和 hook，所以除非你要求，它不會提出。工作目錄還不存在時，它不會查看專案，它的說明也會這麼說。範本和**團隊檢查預設**沒有專案可以查看：說說是哪一類專案會用，它會寫出適合這類專案的規則。它會交回整份規則，只改你要求的地方；它的說明會列出改了什麼（保護或不再保護的路徑、commit 格式、新增、移除或調整的指令與 hook、開啟或關閉 app 預覽檢查與自動修正）。它寫錯的規則（用不了的樣式或指令）會被略過，不會連累其他規則，說明裡會寫出有幾條。這時什麼都不會執行，也不會儲存：看過規則，指令可以先按 **試跑**，再像你自己寫的一樣儲存（在**團隊設定**、隨範本、在工具庫那一列按儲存，或隨你建立的對話或自動任務一起）。在**團隊檢查預設**裡，hook 分開放在 **Hooks**：首席成員不會動它們。

團隊停下來提問時，指令檢查會等到續跑結束，即使回答後未再修改檔案也一樣。提問前改到的檢查設定仍需確認。手動重新檢查若被中斷，待做的檢查會留到團隊續跑。分支保留複製來的檢查卡片作為歷史，使用自己的佇列和新檢查結果。

agent 一開始就會知道這些規則。在可以修改檔案的對話裡，團隊回答完（或停下來問你）之後，回覆後面會有一張**團隊檢查**卡片，說明每條規則的結果：**通過**、**未通過**（附上檔案、commit 或無法預覽的應用程式與原因，以及是誰發言時發生的）、**無法執行**（不會算通過，原因寫在卡片上）或**不適用**（沒有新的 commit，或沒有做出應用程式）。這一輪沒改到規則涵蓋的東西，就不會有卡片。最新的結果未通過時：

- 每位成員下一次發言時，會看到哪裡沒過，並被要求修正。
- 團隊回覆期間你寫的訊息會在佇列裡等你決定：**仍要送出**會送出。
- **重新檢查**會從那一輪的起點再比一次：檔案改回原樣就會通過。**請成員修正**會以你的名義傳訊息給那位成員，讓它發言一次。**略過**會送出等待中的訊息，也不再要求 agent 修正：未通過的紀錄會保留，不會變成通過。

之後的每一輪都會跟未通過那一輪的起點比，所以成員把受保護檔案改回原樣就會通過。之後工作目錄又改過的卡片，會標為過期。沒有人看著的自動任務那一輪，未通過就是那一次的結果（自動任務上會顯示），不會等你。這是事後檢查：只回報，不會撤銷任何修改；指令執行當下造成的傷害，要靠低於完全存取的權限來擋。指令檢查的是程式碼現在的狀態，不保證測試沒被動過：agent 關掉的測試照樣會通過。

### 範本

範本是你設計團隊的地方；首席成員會針對每個問題挑選、調整或取代它們。內建範本：

| 範本 | 模式 | 團隊 |
| --- | --- | --- |
| 架構師 → 實作者 → 審查者 | 接力 | Claude 規劃、Codex 實作、Grok 審查，用 `@` 交棒 |
| 三方辯論 | 圓桌兩輪 | 提案者、務實派、懷疑者，適合設計討論與技術選型 |
| 平行解題比較 | 平行 | 三個 agent 各自獨立解同一個問題 |
| 一般問題智囊團 | 圓桌 | 分析師 → 查核者 → 整合者，適合任何問題，不限寫程式 |
| 結對程式 + QA | 圓桌 | Navigator 指路、Driver 寫碼、QA 測試 |

打開 **設定 → 團隊**，點範本（或 **＋ 新增範本**）會跳出對話框，分三步，頂部有「1 / 3」。**這個團隊要一起做什麼？** 就是範本的**說明**（首席成員挑範本時會讀它，所以寫清楚這個團隊擅長什麼）；還沒填時，**整理再摘要**、**先寫再核對**、**只要一位** 會放進一整句，並依序把職責交給還沒有職責的成員。**誰先做？** 把**團隊成員**列成一列一位：頭像、名字和一句職責，由上往下輪流；**上移**、**下移**（或在成員上按 Alt + ↑ / ↓）調整順序，**詳細設定** 打開那位成員自己的設定（見[團隊成員](#團隊成員)），**＋ 加入成員** 列出每個 CLI，**更多設定** 裡是他們如何輪流（模式，以及輪數或交棒次數；見[對話規則](#對話規則)）。**確認這個團隊** 用一句話說出團隊（「@Claude 整理資料和重點，接著 @Codex 寫成一頁摘要……」），下面是**範本名稱**，**更多設定** 裡是它的團隊檢查；新範本按 **建立**。已經有的範本會直接打開在這個摘要，每一步都只差一下（**修改**），在哪一步都能儲存。你自己的範本修改後按 **儲存範本** 就地更新，按 × 刪除。內建範本不能修改，但調整過內容後，可以按 **另存成我的範本** 保留你調整過的版本。**＋ 新增範本** 會從空白團隊開始：每個可用的 CLI（已安裝且有登入的帳號）各一位成員，定位留白；頁面還在詢問各 CLI 時先不放成員，知道之後才出現。範本裡有成員用的 CLI 在這台電腦還不能用（沒有安裝或沒有登入）時，打開範本會把那位成員改用可以用的 CLI，有範本還沒用到的就優先選它：對話框會列出被改過的成員，儲存就會照這樣保存。有修改還沒儲存就關閉對話框，修改會留成草稿：**團隊範本** 會顯示「有 1 份未完成的草稿」、上次停在哪一步，以及 **繼續填寫** 和 **放棄草稿**，直到你儲存；打開別的範本前會先問要不要放棄它。草稿保留到頁面關閉為止。範本沒有工作目錄或權限：那些屬於對話。內建範本會跟著介面語言顯示。

對話框每一步都有 **幫我填好**，會打開 **請首席成員撰寫範本**，替你寫範本（這類欄位怎麼運作，見[首席成員](#首席成員)）：說說這個團隊要處理什麼問題，或想怎麼調整，例如「審 PR 的三人團隊，一位找 bug、一位看安全性、一位最後總結」或「加一位用 Codex 的測試人員」，再按 **撰寫範本**。新範本的成員還沒有定位，它會設計整個團隊：工作需要幾位成員就放幾位，用這台電腦上可以用的 coding agent，像[自動組隊](#自動組隊)那樣依各自的模型與工具能做什麼來分配，每個角色都照那位成員的模型最吃得進去的方式撰寫，並決定他們如何輪流。已經有團隊的範本，它只改你要求的地方，以及這個修改連帶需要改的（例如交棒給被改名成員的角色）；它留下或改名的成員會保留原本的設定。它也會寫好**範本名稱**和**說明**（首席成員挑範本時讀的就是說明；原本有的會保留，除非你要求或已經不符合），用你寫的語言。它的說明會列出改了什麼：新增、移除、改名或換 coding agent 的成員，改寫的角色、模型、發言順序、模式、名稱與說明。按 **建立**（**儲存範本**，內建範本是 **另存成我的範本**）之前，什麼都不會保存。範本沒有工作目錄或權限，它也就無法設定：它會說明，不會改動。

### 團隊成員

每張卡片是一個 agent：

- **@名稱**：用於 `@` 的名稱。可用字母、數字、`_`、`-`（中文也可以），團隊內不能重複。
- **Claude Code / Codex / Grok / Antigravity / Copilot / Muse Code / OpenCode / Goose / Cline / OpenHands / Pi**：由哪個 CLI 執行這個 agent。同一個 CLI 可以有多個 agent（例如兩個不同角色的 Claude）。CLI 尚未就緒的卡片會說明原因（未登入、沒有模型來源、找不到 CLI），並附上前往它設定卡片的連結。
- **帳號**：由這個 CLI 的哪個帳號執行這個 agent，CLI 有[多個帳號](#多個帳號)時才會出現。例如三位 Codex 成員可以各用一個帳號。
- **定位 / 角色**：自由描述這個 agent 的定位與職責。這是最重要的欄位：告訴它負責什麼、*不*該做什麼、要交棒給誰。
- **模型**：CLI 回報的可用模型，或選 **自訂…** 自行輸入模型 ID。「預設」會使用設定頁的預設值，沒有的話用 CLI 自己的預設。開源 agent 的模型寫成「模型來源/模型」（見[模型連線](#模型連線)）：從你設定好的模型來源中挑一個，或在設定頁指定它的預設模型。Claude Code、Codex、Grok 與 Copilot 也會列出你的自訂端點的模型，讓它們在你自己的伺服器上執行。
- **推理強度**：只列出所選模型支援的等級（例如 low / medium / high / xhigh）。換成不支援目前等級的模型時，會自動改回預設。
- **上限**：CLI 有這種上限時，這位成員最多可以用多少，單位依它的 CLI 而定，以一行顯示目前的值；按 **調整** 打開欄位，留白表示不設。Claude Code：一輪最多花多少美元，以 Claude Code 自己的估算為準（到了它就停下這一輪，回覆也會說明）。Copilot：這位成員的 Copilot session 最多用多少 AI 點數，包含之前各輪和（Copilot 1.0.112 起）subagent 用的，至少 30；這是寬鬆的上限，一次回應可能超過，Copilot 1.0.119 起才會遵守（在更舊的 Copilot 上，設了上限的成員不會開始這一輪，並請你更新 Copilot）。成員用你自己的模型端點時，這兩種都不會設。Goose：一輪最多呼叫模型幾次（Goose 預設 1,000），到了它就停下來問要不要繼續。OpenCode：一輪最多走幾步，到了它只能用文字回答。上限會跟著範本與分支走，首席成員重新組隊或修改團隊時也會保留。
- **檔案權限（選填上限）**：成員預設沿用對話的檔案權限。你（或在 **允許修改檔案**／**替我核准** 對話中設計團隊，以及調整團隊時明確要求由首席成員設定）可以調低個別成員的權限（例如將審查者或評測者設為 **唯讀**）。將對話切為 **完全存取** 時會自動清除既有的成員上限，且 **完全存取** 下的自動組隊預設讓所有成員以完全存取執行，事後仍可手動替單一成員設回更低權限；成員權限絕不會超過對話權限，被調低權限的成員會在團隊設計卡片、成員卡片與對話成員標籤上顯示權限標章。唯讀評測成員仍可檢視隊友的差異並透過 `preview_observe` 唯讀觀察對話中的應用程式預覽，而不具寫入權限。
- **↑ ↓**：調整順序。在圓桌模式中就是發言順序；在接力模式中第一位是**隊長**。
- **工具**：這位成員從[工具庫](#工具庫mcp-伺服器skill-與記憶)拿到的項目會以標籤列出，按 **調整** 打開清單勾選。預設勾選狀態依成員的 CLI 而定（預設不給這個 CLI 的項目會註明），其他 CLI 的記憶選項不會列出。伺服器或 skill 改名後選擇仍保留。這些是加在成員的 CLI 自己會載入的內容之外；卡片在工具庫沒有給這個 CLI 的項目時，以及按 **調整** 打開清單後在清單上方，會說明是什麼：有登入的 CLI 也會載入它自己的設定（它的 skill 和 MCP 伺服器，來自它自己的資料夾，這個資料夾會隨 **設定 → 進階 → 成員的工作紀錄** 或帳號移動；有些 CLI，例如 Grok 與 Codex，也會讀你家目錄的部分內容；「設定 → 成員 → 該 CLI」列出成員所用帳號會載入的 skill、MCP 伺服器與 hook，不含在那裡設成不載入的）；開源 agent 用的是 Harness Relay 自己的設定資料夾，而不是你家目錄裡它自己的那個，所以你在那裡的設定不會被讀取（「設定 → 成員 → 該 CLI」列出它還會自己載入的，例如專案的 `AGENTS.md`）。設定頁查詢的是預設工作目錄：在其他資料夾的對話，也可能載入那個專案自己的設定。工具庫沒有給這位成員的 CLI 的項目時（工具庫是空的，或只有給其他 CLI 的記憶），卡片會說明，並附上前往工具庫的連結。

用 **＋ Claude Code**、**＋ Codex**、**＋ Grok**、**＋ Antigravity**、**＋ Copilot**、**＋ Muse Code** 或各開源 agent 的按鈕新增成員（預設最多 8 位，可在 **設定 → 進階 → 執行上限與環境參數** 即時調整，或用 `RELAY_MAX_TEAM_AGENTS`）。

### 對話規則

**模式**

| 模式 | 行為 | 適合 |
| --- | --- | --- |
| 圓桌 | 依序發言，每個人都看得到前面的人說了什麼。可設定輪數（1–5）；某一輪所有人都回覆 `[PASS]` 時提前結束。 | 討論、審查、逐步改進答案 |
| 平行 | 所有 agent 同時、獨立回答；下一輪才看得到上一輪的答案。 | 比較不同做法、取得獨立意見 |
| 接力 | 一次一位發言。agent 用 `@名稱` 把發言權交給隊友；沒有 @ 任何人就交還給你。可設定每則訊息的最多交棒次數（1–30）。用完時對話交還給你：對話裡有一則說明，側邊欄顯示 **交還給你**，你會像需要你時一樣收到通知，按 **讓團隊繼續** 就接著做。 | 流水線：規劃 → 實作 → 審查 |

**資料夾**：所有 agent 工作的資料夾，大家共用。一個對話最多可以有八個，每個在輸入框裡是一個標籤（按 × 移除）；agent 從第一個（粗體）開始，其他的也以同樣的權限交給它們。每一個都和第一個一樣：在允許修改檔案時會變成 git repository，每則回覆會記錄在其中改了哪些檔案，平行模式下每位 agent 也各有一份副本。要加入資料夾，輸入路徑後按 Enter：輸入時，最後一個字後面會跟著一個 Enter 鍵提示（點它也能加入）。在空白的輸入框按 Backspace 會移除最後一個資料夾，離開輸入框時還留著的路徑也會加入。點一下輸入框或旁邊的箭頭，或按 ↓，就能從使用中的工作目錄挑選：預設工作目錄在最前面（標示 **預設**），接著是各對話使用的工作目錄，最近用過的在前；已經不存在的資料夾不會列出，已經選了的以粗體顯示。邊輸入，清單只留下包含你輸入的每個詞的路徑（不分大小寫，`~` 代表家目錄，在 Windows 上 `/` 與 `\` 視為相同），所以名稱含空格的資料夾也找得到。用滑鼠（清單會保持開著，方便再選一個），或用 ↑ ↓ 與 Enter 選擇；Esc 收起清單。有八個資料夾時，輸入框會說明已達上限，移除一個之前不能再加。輸入框有焦點時，箭頭旁會出現資料夾按鈕：點了會開啟系統的選擇資料夾視窗（就像選擇要上傳的檔案時那樣），可以一次選多個資料夾（macOS 與 zenity；kdialog 與 Windows 一次選一個），選好的資料夾都會加入。視窗會開在你正在輸入的路徑，否則開在最後一個資料夾（或它上層最近一個存在的資料夾）。這個按鈕只出現在執行 Harness Relay 的那台電腦的瀏覽器中，因為視窗開在那台電腦上；在 Linux 上需要 zenity 或 kdialog。設定頁的預設工作目錄也有同樣的輸入框、清單與按鈕。

**檔案權限**：對話中所有 agent **不必詢問**就能做的事：

| 等級 | 不必詢問就能做 |
| --- | --- |
| 唯讀 | 讀檔、搜尋、上網查資料，以及純讀檔 POSIX shell 指令（例如 `ls`、`cat`、`head`、`tail`、`grep`、`find`、`wc`、`stat`、`diff`、`pwd`、`tr`、單一輸入的 `uniq`、限於工作目錄內的 `cd`，以及無害的 `2>/dev/null`／`2>&1`；沒有沙箱的 CLI 僅限工作目錄內且不在受保護路徑內；原生 Windows 仍會詢問；Copilot 也會在它的沙箱中執行它認為是唯讀的指令，例如 `git status` 與 `echo`）。 |
| 允許修改檔案 | 另外還能修改工作目錄中的檔案，並執行測試、建置等專案指令（Claude Code 限常用的一組指令；Codex 則是沙箱內的任何操作，沙箱無法連網；Antigravity 在 macOS 與支援 unprivileged user namespaces 的 Linux 上以 `agy` 1.6.2 以上執行時為終端機沙箱內的任何操作，推送、發佈與要求繞過沙箱的指令仍會詢問，否則僅限工作目錄內的純讀檔 POSIX 指令直接執行、其餘指令都會詢問，寫到工作目錄以外、或寫進那些一改就可能讓程式碼之後執行的資料夾，例如 `.agents` 與 `.git/config`，一律會詢問；Copilot 則是沙箱內的任何操作，但寫進那些一改就可能讓程式碼之後執行的資料夾，例如 `.github/hooks` 與 `.git/hooks`，會詢問，MCP 工具呼叫與儲存記憶也會詢問；Muse Code 則是沙箱內的任何操作，但把內容用管線交給 shell 或要連網的指令會詢問，寫進 `.muse`、`.agents`、`.git/hooks` 與 `.git/config`（Muse 會詢問的那些）也會詢問）。不包含推送與發佈。 |
| 替我核准 | 「允許修改檔案」能做的事。超出的動作會先交給[首席成員](#首席成員)審查：它認為安全、也符合你要求的，直接執行不問你；只有它認為可能不安全的才問你（見[核准](#核准)）。推送與發佈一律問你。 |
| 完全存取 | 所有操作，不再詢問。請只在信任的目錄使用。 |

在完全存取以外的權限，Claude Code、Codex、Grok、Antigravity（macOS 與支援 unprivileged user namespaces 的 Linux 上為 `agy` 1.6.2 以上）、Copilot 與 Muse Code 的指令都在它們那個 CLI 的作業系統沙箱中執行，只能寫入工作目錄與暫存資料夾（有多個工作目錄時，每一個都可以）。Claude Code 2.1.341 起，它的沙箱也不讓指令讀取你已存的 SSH、雲端與類似的登入資料，所以透過 SSH 的 `git`、`aws` 與 `gcloud` 在那裡會失敗（這類工作請給完全存取）；2.1.340 起，在「允許修改檔案」下它每次 `mv` 都會先問你，不能問你的回合（首席成員的、自動化自己跑的）會被拒絕。Codex 的沙箱也讓指令無法連網，Claude Code 的沙箱會在指令要連到每個主機時詢問你；Grok 的沙箱只有在 Linux 上擋得了網路；Copilot 的沙箱讓指令可以連網，但讀不到你的家目錄（Harness Relay 會讓它們讀你的 git 設定，git 少了它就不能執行：`~/.gitconfig`，以及 `~/.config/git` 裡的 `config`、`ignore` 與 `attributes` 檔，不包括 git 可能放在那裡的憑證檔）；Muse Code 的沙箱會對要連網的指令詢問，Harness Relay 不論哪種模式都會問你。在原生 Windows 上只有 Codex 與 Copilot 的沙箱裝好就能用；Muse Code 1.4.18 在那裡完全存取以外的權限不執行任何指令，完成 Muse 自己的沙箱設定後也一樣，因為 Harness Relay 驅動它的那個模式在 Windows 上不用沙箱（見[各平台的作業系統沙箱](sandboxing.zh-TW.md)）。Copilot 的沙箱在 macOS 與 Windows 上不需要另外安裝；在 Linux 上需要 bubblewrap 0.5 以上、slirp4netns、util-linux 2.35 以上、iproute2、iptables、`/dev/net/tun`，以及 unprivileged user namespace 與 network namespace（Ubuntu 24.04 會限制它們），缺少時它執行的每個指令都會失敗，不會有任何指令在沙箱外執行（見[各平台的作業系統沙箱 → Linux](sandboxing.zh-TW.md#linux)）；都備齊時，它的指令連得到網際網路，但連不到這台電腦自己 loopback（`127.0.0.1`）上的服務，所以在那裡，連到你啟動的本機資料庫或 dev server 的測試會失敗：請改用這台電腦的區域網路位址。每一輪 Copilot 開始前，Harness Relay 會檢查 Copilot 回報的沙箱政策，不是 Harness Relay 設定的那一份時（或 Copilot 沒有回報它的 allow-all 開關，那時它可能是開著的），這一輪就不會開始。專案的 hook，或你自己的 Copilot hook、plugin、擴充功能或語言伺服器，會在 Copilot 的 session 開啟時執行的話，會先另外短短啟動一次、在什麼都不會執行的地方檢查沙箱，所以它們也在沙箱內執行。你自己的 Copilot 設定，它的執行只保留模型、proxy、你拒絕的網址、Copilot 是否把 session 同步到 GitHub（`remoteExport`）與是否自動更新，以及它自己載入的內容，絕不保留你的沙箱、允許的網址、權限模式或存下的核准。在允許修改檔案時，Copilot 寫入各工作目錄不必詢問，但那些一改就可能讓程式碼之後執行的資料夾（`.github/hooks`、`.github/copilot`、`.github/mcp.json`、`.agents`、`.claude`、`.vscode`、`.git/hooks`……，不分大小寫）除外，這些會詢問；寫到工作目錄以外，Copilot 自己會不經詢問就拒絕。它的指令也改不了這些資料夾：這一輪開始時已經存在的那些（`.git/hooks`、`.git/config`、`.vscode`、`.claude`……），Harness Relay 會交給 Copilot 的沙箱設為唯讀；它的 dev-tool access 本來會讓指令寫入的共用套件與建置快取（npm、pnpm、Yarn、Bun、Deno、pip、uv、Poetry、Cargo、Go、Maven、Gradle、Playwright 等）也一樣，所以之後在沙箱外的建置或指令，不會執行指令留在那裡的東西。和 Codex 與 Claude Code 一樣，在完全存取以外的權限，會寫入這些快取的安裝相依套件會失敗；請交給完全存取的一輪，或自己安裝。在 macOS 上，指令可以把工作目錄裡那些唯讀資料夾的上一層改名再改回來（`mv .git .g`…）來繞過它們；Harness Relay 自己的 git 絕不執行 repository 的 hook，但你之後自己執行的 git 會。允許修改檔案時，它的 MCP 工具呼叫與儲存記憶也會詢問（Copilot 內建的 GitHub MCP 伺服器能推送檔案、開 pull request，而且在任何沙箱之外；記憶則存在 GitHub 上，給所有使用這個 repository 記憶的人）。Antigravity 在完全存取以外的權限，當 `agy` 為 1.6.2 以上且主機支援時（macOS，或支援 unprivileged user namespaces 的 Linux），會使用它的終端機沙箱（macOS 上是 Seatbelt，Linux 上是 kernel namespaces，預設斷網）；在沙箱可編輯模式下，它的指令會在沙箱內直接執行（推送、發佈與要求繞過沙箱的指令仍會詢問）。無法啟用其終端機沙箱的環境（原生 Windows、較舊版本的 `agy`，或受限的 Linux user namespaces）則維持無沙箱並退回詢問模式：限於工作目錄內（且不在受保護路徑內、非原生 Windows）的純讀檔 POSIX 指令會直接執行，其餘它要執行的每個指令都會詢問你（對話設為自動拒絕時則直接拒絕），測試與建置也一樣；你允許的指令會在沙箱外以你的權限執行，也能連網。你自己的 Antigravity 設定，它的執行只保留模型（是 Google 自己的模型時），用 Gemini API key 時再加上你的自訂模型，所以你自己的權限與信任的資料夾在那裡都不適用。它自己的工具讀檔與網路搜尋不必詢問，在允許修改檔案時寫入各工作目錄也不必詢問，但那些一改就可能讓程式碼之後執行的資料夾（`.agents`、`.gemini`、`.claude`、`.cursor`、`.vscode`、`.mcp.json`、Copilot 的 `.github/hooks` 與 `.github/agents`、`.git/hooks`、`.git/config`……，不分大小寫）除外：這些會詢問，寫到工作目錄以外也會。Muse Code 在它自己的作業系統沙箱中執行（macOS 上是 Seatbelt，Linux 上是它自帶的 bubblewrap，Windows 上則是它自己的沙箱，要先完成設定），依 Harness Relay 每次執行替它寫的權限設定檔，並關掉 Muse 的核准評審（由一個模型決定要詢問什麼）；你自己的 Muse 權限設定與信任的資料夾在這些執行中都不適用。它自己的工具讀檔與網路搜尋不必詢問，在允許修改檔案時寫入各工作目錄也不必詢問，但 `.git`、`.muse` 與 `.agents` 底下（以及 `.envrc`）Muse 會詢問：寫進 `.muse`、`.agents`、`.git/hooks` 或 `.git/config` 會問你。工作目錄裡其他 agent 的設定（`.claude`、`.vscode`、`.mcp.json`…）它不經詢問就寫入，和 Claude Code、Codex 與 Grok 一樣；寫到工作目錄以外，Muse 自己就會拒絕。它的沙箱讓它的指令只能讀取 `.git`、`.muse` 與 `.agents`。在完全存取以外的權限，Muse 不信任任何工作區，所以專案自己的 `AGENTS.md`、skill 與 hook（`.muse/hooks.json`，Muse 會在沙箱外執行它）都不會載入；完全存取時會載入。沙箱也讓 agent 碰不到你瀏覽器的資料夾與 Harness Relay 的資料庫（`agy` 1.6.2 以上時由 Antigravity 的終端機沙箱封鎖；無法啟用沙箱時，只檢查它會詢問的呼叫，而它在各工作目錄內的讀取不在其中（經由連結讀到工作目錄以外的會詢問，指向受保護路徑時會被拒絕），它的指令只靠詢問；Muse Code 的靠它這次執行權限設定檔裡的拒絕規則，它的檔案工具與沙箱裡的指令都遵守）；工作目錄包含 Harness Relay 本身、語音輸入的資料夾（或位於它裡面）、你的家目錄或 CLI 自己的資料夾時，則會拒絕允許修改檔案。要開發 Harness Relay，請從另一個資料夾執行你使用的那份。允許修改檔案適合你信任的程式碼：測試、建置和專案腳本執行的都是 agent 能修改的程式碼，所以使用 Grok 時，agent 仍可能透過它們連上網路。使用 Grok、Copilot、Muse Code 與開源 agent 時，允許修改檔案時會在推送或發佈前詢問，指令包在 shell 語法裡（`if`、`while`、`!`、`{ }`、`eval`、`sudo sh -c`、heredoc）時也一樣，shell 或直譯器要執行從管線拿到的內容（`curl … | sh`）時也會詢問。這只是盡力而為：腳本與程式自己做的事（`npm run`、`make`、腳本檔、git alias、`find -exec`、`ssh`、`python -c`）不會被解讀。提高對話的權限時，每個 agent 下一輪都會帶著完整的歷史開始新的 session，所以以較低權限執行過的 session 絕不會以較高權限接續（Muse Code 會沿用 session 建立時的權限，所以權限往任何方向改變後，以及 Harness Relay 重新啟動後，它的 agent 都會開新的 session）。這是依 CLI 分別記錄的，所以成員換回一個上次以較低權限執行的 CLI 時，在那裡也會重新開始；開源 agent 為這位成員保存的資料夾會先清空，清不掉時這一輪不執行。不信任的程式碼或指示，請使用唯讀，或把權限範圍以外的動作設為自動拒絕。唯讀模式下，Claude Code 修改檔案的工具會完全關閉（顯示為「唯讀模式不允許寫入」）；Antigravity 與 Copilot 的每個寫入都會詢問，你允許的就會寫入（你允許的 Copilot 指令在各工作目錄裡寫入的也是）；Muse Code 寫入檔案的工具會被拿掉，但你允許的指令會在它的沙箱裡執行，而沙箱讓它可以寫入工作目錄。

**開源 agent**（OpenCode、Goose、Cline、OpenHands、Pi）沒有自己的沙箱，所以在完全存取以外，Harness Relay 會把它們每一個，連同它們啟動的一切，放進[它自己的沙箱](sandboxing.zh-TW.md#harness-relay-自己的沙箱)執行：

| 權限 | agent 會詢問什麼 | 沙箱允許它做什麼 |
| --- | --- | --- |
| 唯讀 | 每個修改與純讀檔 POSIX 指令以外的每個指令（讀取、搜尋、純讀檔指令與上網照常執行） | 不能寫入工作目錄，即使你允許了修改或指令也一樣：只能寫入這次執行的暫存資料夾與它自己的 session 資料夾 |
| 允許修改檔案 | 推送與發佈，以及 shell 或直譯器執行從管線拿到的內容（`… \| sh`）；修改與其他指令照常執行 | 也能寫入各工作目錄與對話的附件資料夾 |
| 完全存取 | 都不詢問（agent 自己的全部允許模式） | 沒有沙箱，和其他 CLI 一樣 |

沙箱也讓它們碰不到你瀏覽器的資料夾與 Harness Relay 的資料庫，並讓它們自己的設定維持唯讀。網路方面，這次執行的模型來源不必詢問就連得到；其他主機會在對話中詢問（對話設為自動拒絕時則直接拒絕），但這台電腦自己的位址（或會解析到它的名稱）、agent 自己會連的少數主機，以及一次執行中第 30 個之後的主機，都不詢問就直接拒絕。在 macOS 上，它們執行的指令讀得到上層每個程序啟動時的環境變數，包括 Harness Relay 的伺服器與啟動它的 shell，所以請不要在環境變數裡放 API key 再啟動 Harness Relay（把金鑰存在設定頁）。沙箱無法啟動時（在 Linux 上它需要 `bubblewrap`、`socat` 與 `ripgrep`），這一輪會失敗並說明如何修正；在原生 Windows 上這些 agent 只能以完全存取執行。

**權限範圍以外的動作**：選 **詢問我**（預設）時，agent 想做權限沒涵蓋的事，會在對話中詢問你（見[核准](#核准)）。選 **自動拒絕** 時，這類動作會直接被拒絕，agent 會被告知並改用其他方式。（完全存取時不會顯示這個設定；選 **替我核准** 時也不會，那時先由首席成員決定，其餘才由你決定。）

**git 與檔案安全（允許修改檔案 / 完全存取）。**若工作目錄還不是 git repository，Harness Relay 會自動在該處執行 `git init`（絕不會在家目錄或整個磁碟執行），也絕不會 commit 到你的分支。如果工作目錄位在涵蓋整個家目錄的 repository 裡（例如 dotfiles repository），會被拒絕，因為每一輪都得記錄整個資料夾。接著：

- **圓桌 / 接力**：agent 輪流直接修改工作目錄，每則回覆都會記錄該 agent 改了哪些檔案。多個對話可以同時處理同一個資料夾：有一個對話正在修改它時，這段期間你在那裡開始的對話會改在**自己的副本**（它的 agent 共用的 git worktree）裡工作，並在對話中說明，直到你套用它的結果為止都在那裡進行（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)）。
- **平行**：每個 agent 在**自己的副本**（git worktree）中工作，不會互相覆蓋。直到你選定一份結果並套用之前，工作目錄都不會被改動（見[檢視與套用修改](#檢視與套用修改)）。

**第一次在某個資料夾。**為了記錄修改，Harness Relay 會在它的資料夾裡保存每個工作目錄檔案的一份副本，從不寫入專案的 `.git`。第一次需要它時（開啟一個可以修改那裡檔案的對話，或改變它的資料夾時），會在背景建立這份副本，對話會在輸入框上方說明：「正在為這個資料夾準備修改紀錄（只有第一次），之後每一回合都會比較快。」（還不是 git repository 的資料夾，會在第一回合變成 repository，那時才建立這份副本，也會這樣說明。）小專案只要一下子，大專案會久一點；之後每一回合都會更快開始。這份副本占用的磁碟空間約和專案一樣多。

有多個工作目錄時，每一個都各自這樣處理：每一個都會變成 repository（同一個 repository 裡的兩個資料夾共用它），回覆會依資料夾列出改了哪些檔案，另一個對話正在修改其中任何一個時開始的對話會在每一個的副本裡工作，平行模式下每位 agent 也會各有每一個的副本。

**軟預算上限（選用）。** 你可以在三個層級分別設定累計的**花費上限（美元）**與／或**Token 上限**：**對話**（在**新對話 → 更多設定**的**進階設定**上方，或**團隊設定**的**進階設定**上方）、**專案**（加總該專案所有討論串的用量，在**新專案 → 更多設定**的**檔案權限**下方，或**專案設定**的**檔案權限**下方），以及**自動任務**（加總該排程每次執行的用量，不論在原對話或每次開新對話，在**新自動任務 → 更多設定**的**進階設定**上方，或自動任務抽屜的**更多設定**中）。設定好軟預算上限時，上限值也會一併顯示在**更多設定**下方的摘要文字中。每次新回合、重試、排程執行、專案喚醒或重啟接續之前，Harness Relay 會依序檢查「對話 → 專案 → 自動任務」。只要任一上限達到或超過，團隊便會在下一回合前停下、把對話交還給你（側邊欄顯示**交還給你**，對話中寫明達到哪個層級與指標），並發送收件匣與推播通知；調高或清除上限後即可繼續。針對 Claude Code 回合，剩餘美元預算也會在回合重試時同步收緊 `--max-budget-usd`，避免重試時重複取得完整的新預算。請注意：不回報美元費用的 CLI（如 Codex、Antigravity、Copilot 與 Muse Code）不會計入美元累計——有回報時的 token 上限與回合／時間限制仍照常生效，介面也會在有未回報美元費用的回覆時提示涵蓋範圍。

**需要 Git 時安裝。** 建立或修改可寫入的對話，或使用 Git 檢視差異、分享檔案或上傳問題回報的截圖時，如果找不到 Git，Harness Relay 會顯示「**需要 Git**」對話框。按「**安裝 Git**」可在執行 Harness Relay 的電腦上安裝。macOS 會顯示系統對話框，請完成 Apple 命令列工具安裝，再按「**重新檢查**」。Windows 使用 WinGet 安裝 Git for Windows，系統可能會要求確認權限。Linux 上能取得管理員權限時，會使用 apt、dnf、pacman 或 zypper。無法自動安裝時，對話框會提供手動安裝說明。Git 可用後，再試一次原本的操作。沒有 Git 也能建立唯讀對話。

## 4. 對話

- 按 Enter **送出**，Shift+Enter 換行。用注音或拼音輸入時，Enter 只會選字，不會送出。在手機和平板上，Enter 換行，按 **↑** 送出（接實體鍵盤時，⌘/Ctrl+Enter 也能送出）。你的訊息會照你輸入的方式換行；agent 的回覆則以 Markdown 排版。網址後面直接接中文時（`請看https://github.com/org/repo及…`），連結會在中文開始的地方結束，點了才會開到正確的頁面；網址本身的中文（`/wiki/臺灣`、`?q=中文`）仍然算在連結裡。
- **附加檔案和資料夾**：可以把圖片（例如截圖）直接貼到輸入框、把檔案或資料夾拖到輸入框上，或按 📎 再選 **檔案…** 或 **資料夾…**（一次選一個資料夾：要多個就再選一次，或一次拖好幾個進來；在手機和平板上，只有選擇器能選資料夾的瀏覽器，📎 才會有 **資料夾…**：iOS 或 iPadOS 18.4 以上的任何瀏覽器（加到主畫面的 app 也是），以及 Android 或其他沒接滑鼠的觸控螢幕（Windows 或 ChromeOS 平板）上 132 版以上的 Chrome（Edge、Samsung Internet 等以 Chromium 為基礎的瀏覽器看它們的 Chrome 版本）或 142 版以上的 Firefox；其他瀏覽器，以及 Android 上其他 App 裡的瀏覽器，📎 只能選檔案）。每則訊息最多 10 個檔案和資料夾，每個檔案最多 20 MB（資料夾裡的也是），一個資料夾最多 1,000 個檔案，合計最多 200 MB，可以不打字只傳檔案。資料夾會照原樣附加，包含子資料夾（空的子資料夾不會送出，資料夾本身名稱開頭的點會去掉：`.config` 會變成 `config`），但不含 `.git`、`.hg`、`.svn` 和 `node_modules` 資料夾，以及系統的 `.DS_Store`、`Thumbs.db`、`desktop.ini` 檔案（滑過它的標籤會顯示略過了什麼）；名稱會改成每個系統都能用的樣子（有些系統不接受的字元換成 `_`、去掉結尾的點或空格、`CON` 這類 Windows 裝置名稱前面加上 `_`、超過 255 個位元組的名稱會縮短並保留副檔名），資料夾裡有兩個名稱在有些系統上會撞在一起時（只差大小寫，或同名的檔案和資料夾）不會附加。拖放的資料夾在讀完之前顯示 **讀取中…**，訊息會等它讀完再送出。每個讀到這則訊息的 agent 都會拿到每個檔案和資料夾的路徑，用自己的工具開啟；圖片（PNG、JPEG、GIF、WebP）也會直接給它看（資料夾裡的圖片除外）。送出的圖片會顯示成縮圖（點一下開啟原圖），其他檔案則顯示成可以下載的標籤；資料夾顯示成寫著檔案數的標籤，點了會下載成 ZIP 檔。
- **很長的問題** 在聊天中只會顯示前幾行；按 **顯示更多** 可以看完整內容，按 **收合** 再折起來。
- **`@` 指定成員**：輸入 `@` 會跳出成員清單。訊息中有 @ 時，**只有被 @ 的 agent 會回覆**（接力模式則由他們開始接力）；沒有 @ 時，整個團隊依模式參與。名字後面可以直接接文字（`@Builder請實作`）；程式碼中的 @ 會被忽略。
- **即時串流**：回覆會一邊產生一邊顯示。工具動作（讀檔、改檔、執行指令）和步驟之間的思考會收在同一個可展開的列中，並顯示數量（**5 個動作 · 4 段思考**）；進行中時，這一列會顯示旋轉的 Harness Relay 標誌和正在進行的步驟（或最新一行思考）。展開後可依序看到每一步，被拒絕或失敗的步驟會顯示原因。放不下的長檔案路徑會保留結尾，檔名一直看得到；滑鼠移到步驟上可看完整內容。標題下方的成員標籤會標示誰正在發言；成員很多時這一列可以左右捲動（滑鼠滾輪也可以），並會自動捲到發言者。agent 存在工作目錄裡、並嵌入回覆中的圖片、影片與音檔（`![chart](out/chart.png)`、`![Narration](out/narration.mp3)`）會直接顯示在聊天室：點圖片可開啟原圖；影片與音檔用瀏覽器自己的控制列直接播放（影片是 MP4、WebM、MOV；音檔是 MP3、M4A、AAC、WAV、OGG、Opus、FLAC、WebA，以你的瀏覽器能播的為準）。agent 原生生成的圖片、音訊與影片——例如 Codex 的 `image_generation`（`$imagegen`）、Antigravity 的 `generate_image`，以及 Claude Code、Grok、Copilot、Muse Code、五個開源 agent（OpenCode、Goose、Cline、OpenHands、Pi）、自訂 ACP harness 或 MCP 媒體工具回傳的圖片、音訊與影片——也會隨對話保存並直接顯示或播放於回覆中，即使在唯讀模式也能看到與收聽，並在分支對話時一併保留（生成的圖片在分享對話時也會一併保留）。來自網站的圖片會以連結顯示，不會自動載入。agent 為你做的檔案，例如 PDF、簡報或試算表，會顯示成帶有下載箭頭的連結（`[Slides](out/deck.pptx)`）：點一下就會存到你正在用的裝置，不論是那台電腦，還是透過 Tailscale 連線的手機。只有工作目錄（或該 agent 的 worktree）裡的檔案可以下載；agent 會被告知把檔案存在那裡並附上連結。連到那裡的影片或音檔的連結（`[Narration](out/narration.mp3)`）旁邊有 **播放**：按了在連結下方播放，按 **收合** 收起播放器；連結本身仍然是下載。連結的檔案不存在時，連結後面會顯示 **⚠ 無法下載 …** 與原因；等 agent 做好檔案後再點一次即可。Mermaid 程式碼區塊會畫成圖表：按 **原始碼** 看程式碼、按 **複製** 複製它，點一下圖表可在「符合寬度」與「實際大小」之間切換。LaTeX 數學式會排版顯示：`$…$` 與 `\(…\)` 在行內，`$$…$$`、`\[…\]`（以及 ```` ```math ```` 區塊）獨立成一行（`\[…\]` 要從一行的開頭寫起，而且它的第一個 `\]` 要落在一行的結尾才算：其他地方，例如 `array\[0\]` 或 `\[Ctrl\] + \[C\]`，是跳脫的方括號）。表示金額的錢字號照原樣顯示（`$5 and $10`、`100$`），複製含有數學式的文字時會得到它的 LaTeX。緊接在數字後面的錢字號是金額，所以數字後面直接接數學式要寫成 `2\(\pi\)` 或 `2 $\pi$`；兩個金額可能被湊成一個數學式時（`$10, or 100$ in all`），把後面那個寫成 `100\$`。比聊天室還寬的數學式可以在自己的框裡左右捲動。無法排版的數學式會顯示原始碼並附上說明。比聊天室還寬的表格可以左右捲動：短的儲存格維持一行，長的會換行但保有好讀的寬度，不會每欄都被擠成一行一個字。程式碼區塊也可以左右捲動。
- **回到最新的訊息**：團隊回覆時，對話會跟著每一行新的內容往下捲。往上捲去看前面的內容時，畫面會停在原處，訊息框上方中間會出現一個圓形的 **↓** 按鈕；按一下就回到最後，之後對話會再跟著新的回覆（自己捲到最後也一樣）。按它不會改變訊息框的狀態，打到一半的訊息可以繼續打；用鍵盤在它上面按 Enter 也一樣，並會回到訊息框。
- **回覆中插話**：團隊回覆時輸入框照樣可以用。按 Enter，訊息會先停在輸入框上方，在下一位 agent 發言前送到（平行模式則在下一輪開始前）；當時正在發言的成員，下一次發言時才會看到。@ 了成員的訊息會等到該成員發言（之後送出的訊息也會排在它後面，維持你送出的順序）。如果直到這次執行結束都沒有回合接到它，團隊會開新的一輪回答它。它在對話中會標上 **插話**。送到之前可以按 **編輯**（文字會回到輸入框）或 **撤回**。首席成員審閱回覆時，訊息不會放進上方的等待區：它會停止審閱並立刻送出（見[首席成員審閱](#首席成員審閱)）。
- **直接送進進行中的回合**：在 **團隊設定** 勾選 **團隊工作時，把訊息直接送進進行中的回合**（預設關閉）後，成員工作時你送出的訊息，會直接送進正在發言那位成員的回合，他在同一個回合裡就會看到並回應；平行模式下則同時送進這一輪每位成員的回合，但只在他們都還在進行、他們的 CLI 也都能接收時。訊息會立刻出現在對話中它送進去的那則回覆之後，標上 **已送進 @名稱 的回合**，之後的成員照常在自己的回合前收到。Claude Code、Codex、Grok、Antigravity、Goose 與 Pi 能在回合中接收訊息；其他的（Copilot、Muse Code、OpenCode、Cline、OpenHands）不能，**團隊設定** 會說明團隊裡是哪幾位。送不進去時（沒開啟、附有檔案、上方已有訊息在等、只 @ 了其他成員、首席成員正在設計或審閱，或 CLI 拒絕），訊息照上面的方式在上方等待。這個設定隨時都能切換，團隊回覆中也可以。
- **停止並改問這個**：團隊工作時按 ⌘+Enter（Windows 與 Linux 為 Ctrl+Enter），會停下 **■ 停止** 會停下的事（團隊的回覆、正在跑的團隊檢查、正在準備的執行），等它們結束後送出這則訊息（排在等待中的訊息之後）；上方等待區的 **停止並立即送出** 則是對等待中的訊息做同樣的事。首席成員審閱回覆時，按 Enter 或 ⌘+Enter 都只會停止審閱並立刻送出你的訊息，上方等待區的 **略過審閱並立即送出** 則是對等待中的訊息做同樣的事（見[首席成員審閱](#首席成員審閱)）：這些都不算停止。
- **■ 停止**：停止目前的執行，並結束 agent 的程序。等待中的訊息會留在上方（**這些訊息還沒送出**），可以送出、編輯或撤回；你的下一則訊息或 **讓團隊繼續** 會先把它們送出。在那之前，這個對話會等你，就像團隊在等你回答時一樣：Harness Relay 不會在這裡自己開始任何東西，重新啟動後也一樣。等用量上限重置的一輪（等多久都會等）、結束的背景工作、討論串裡的回覆、專案任務的第一則訊息、從專案任務板傳給這個對話的訊息（你傳的也一樣）、自動任務的觸發條件或固定指令找到的東西或再試一次的事件（你繼續之後才送出），以及你按停止時剛回答的卡片的回答（卡片照你的決定保留），都會等你；這段期間到了時間的自動任務會略過，對話裡會說明，下一次照常，但只執行固定指令的自動任務照樣執行，就像團隊在等你回答時一樣；呼叫它 webhook 的程式會被告知稍後再呼叫。你自己開始或交給團隊的事會繼續，並結束等待：你的訊息、**讓團隊繼續**、**重試**、**立即執行一次**（它把訊息交給團隊時）、檢查卡片上的 **略過** 或 **請成員修正**（團隊接著做時）、你確認的團隊、任務板上的 **現在開始**。你按停止時還在途中、你開始或交給團隊的其他事則會取消，即使你這段期間已經繼續：它不會送出，或會被拒絕，也不會做任何事，包括它自己的停止：訊息（例如還在上傳的，或正送進進行中回合的）、點擊（例如 **重試**）、**停止並改問這個**（團隊還在結束時你又按了停止也一樣）。訊息會留在你的輸入框：要繼續，請再做一次。**停止並改問這個**和佇列的 **停止並立即送出** 算是你按下的停止，而且只算一次，即使瀏覽器得再送一次；首席成員審閱時你送出的任何東西都不算（訊息，或佇列的 **略過審閱並立即送出**）：它只會停止審閱，不會取消任何事。被停止的執行還沒結束 Harness Relay 就停下的話，重新啟動後它不會接著做，即使你這段期間已經繼續。固定指令卡片上的 **停止** 只針對那個指令，不會取消其他任何事：團隊沒在回覆時，它也會這樣擋住對話；團隊回覆中時，它只停下那個指令。
- **讓團隊繼續**：不輸入新訊息，讓團隊接著做（再跑一組輪次，或從隊長開始再接力一次）。接力達到交棒上限、對話顯示 **交還給你** 時特別好用。
- **模型失敗時**：成員的模型連線有問題、服務過載或遇到速率限制時，Harness Relay 會在同一個模型上重試那一輪，每次等久一點（10 秒、30 秒……；預設兩次）。一直失敗，或遇到方案用量上限、帳號不能用的模型、登入失敗時立刻，它會把這一輪換到同一個 CLI、同一家廠商的另一個模型，或你登入的另一個帳號（預設兩次）：用量上限時先換同一個模型的另一個帳號。每次回覆都會說明發生了什麼、為什麼。它絕不會把一輪換到另一個 CLI，也不會換到用 API 金鑰執行的帳號（那會讓方案的用量上限變成花錢）；在 API 金鑰與你自己的模型連線上，每個請求都要付費，所以只會重試，絕不換到可能更貴的另一個模型。成員保留自己的模型，下一輪仍從它開始，除非那個模型在最近十分鐘內失敗過：在那之前，它在那個對話的回合會留在換過去的地方（直到你改了它的模型），回到自己的帳號時會在那裡開新的 session。成員開始回答之後才失敗的，會在同一個 session 從中斷處接著說，不會從頭來；在接續的 session 中重試又失敗的，會在新的 session 再試一次。一輪可以重試、換幾次，可在 **設定 → 進階 → 執行上限與環境參數** 調整（**回合自動重試次數**、**回合自動切換模型次數**；0 表示關閉）。方案的用量上限讓這一輪沒有其他模型或帳號可換，而 CLI 說得出上限何時重置時，那位成員會在重置一分鐘後自己再回覆一次，團隊其他成員則照常進行：它的回覆會說明何時，附上 **取消** 可以取消，到了那時（中間 Harness Relay 重新啟動過也一樣），那位成員會再輪一次，為了同一則訊息等同一次重置的其他成員也一起，回答它沒能回答的那則訊息（為了另一則訊息在等的成員，緊接在後），規則和它失敗的那次執行一樣（什麼都不能核准的自動任務，仍然什麼都不核准）。如果那時團隊正在回覆，或對話被別的東西佔著（自動任務的指令、團隊檢查），對話一空出來就輪到它，排在你這段期間送出的訊息之後；你按了 **停止** 的話，它會一直等到你繼續；如果有別的東西在等你（問題或核准、等著確認或設計失敗的團隊設計、沒通過的團隊檢查、交還給你的對話，或留下來的訊息），它最多等半小時，之後說明它放棄了，以及是什麼擋住它。那一輪只回答它自己的那則訊息：它進行時你送出的訊息會等它做完，再交給整個團隊；如果那位成員在這段期間已經回答（例如你又問了一次），或已經離開團隊，就不會再做什麼。對話的分支不會接手它。一輪最多只會這樣延後一次。成員的 CLI 整整 15 分鐘沒說任何話、也沒輸出任何東西，而它沒有在跑指令、也沒有東西在等你時，會被當成卡住：它的這一輪會停下並重試（**執行上限與環境參數 → 失敗與重新啟動 → 回合沒有動靜多久就重試**；0 表示關閉）。
- **團隊回覆時 Harness Relay 停止**：更新、重新啟動或當掉會中斷正在進行的工作；被中斷的成員回覆會顯示 *（Harness Relay 停止時中斷）*。Harness Relay 再次啟動時，對話會自己接著做：被中斷的回合由被打斷的成員先發言（它會被告知自己被中斷、已經做的事都已完成），再來是還沒發言的成員；正在進行的團隊設計（包含確認團隊檢查與自動化／技能組隊）、團隊檢查（回合後檢查與 **重新檢查**）、首席成員審閱（回合後審閱與 **再審閱一次**）、側邊追問以及跨專案轉達也會自動接續。預設最多連續自動接續 10 次（**設定 → 進階 → 執行上限與環境參數 → 重新啟動後自動接續**，範圍 0–20；0 表示關閉）；超過上限，或你在這期間改了團隊的模式時，系統訊息會請你按 **讓團隊繼續**（或依當時階段提示對應按鈕：再送一次訊息、**請首席成員組隊**／**重新組隊**、**確認團隊**、**重新檢查** 或 **再審閱一次**）。在它接著做之前，你在那裡送出的訊息會等它，按 **停止** 則會讓它一開始就停下（手動 **停止**、等你回答、已過期的核准與預算上限一律會被遵守）。團隊做完之後原本接著要做的事（首席成員設計的團隊開始回答、團隊檢查的修正、等著的訊息）仍會開始，也算一次自動接續：超過上限時，系統訊息會改說要按什麼（**讓團隊繼續**、在檢查卡片上按 **請成員修正**，或自己送出等著的訊息）。還在準備、沒有任何成員開始前就被中斷的執行，和其他執行一樣從頭接著做。當自動化在它自己的對話裡無法自動接續（例如把重新啟動後自動接續設為 0），它的事件或 webhook 呼叫會在幾分鐘後再送一次，和執行失敗後一樣，系統訊息會說何時。你只回答了某位成員、其他成員還在等你時，那位成員會接著做，其他成員繼續等你回答。
- **長對話裡的新 session**：開新 session 的成員（之後才加入的成員、換了模型、當掉之後）會照原文讀到對話最新的部分，較舊的部分則是一段簡短摘要：一開始的要求、那一段裡你最新的訊息、追蹤中的目標與它最新的進度、改過的檔案、最新幾則回覆的第一行，以及還沒處理的事（**執行上限與環境參數 → 新 session 讀到的對話長度**，預設 200,000 字；0 會送出整段對話）。它正要回答的訊息在較舊的部分時，它會讀到那則訊息的全文。本身有單次 prompt 位元組上限的 CLI（Antigravity 為 192 KB UTF-8；OpenHands 為 64 KiB JSON-RPC 單行）即使在接續 session 或此上限設為 0 時，仍會將較舊訊息整理成摘要並保留最新訊息與本輪提問，避免 CLI 截斷最新回合。摘要沒收進去的較舊細節不在新的 session 裡：重要的細節請再說一次。
- **PASS 的回覆**：沒有補充的 agent 會回覆 `[PASS]`，以淡色的「沒有補充（PASS）」顯示。
- **向你提問**：好答案取決於只有你知道的事（你的情況、目標或偏好）時，agent 會先問你、不亂猜，團隊也會停下來：其他人不會發言，問題下方標示 **等你回答**，側邊欄顯示 **等你回答**。直接在輸入框回覆：提問的 agent 會先依你的回答給出完整答案，接著這一輪的其他成員繼續（平行模式中，提問的成員會在下一輪前重新回答；接力模式則把發言權交回提問的成員）。回覆中 @ 了提問者以外的成員，會重新開始一次執行。**略過問題**（或問題下方的 **略過，讓團隊繼續**）讓其他成員不等你的答案繼續做。提問的 agent 回覆期間你送出的訊息，會等你回答時一起送出。
- **要你做的步驟**：工作需要只有你能在 Harness Relay 之外做的事（登入某個網站、在開發者主控台建立 app 或金鑰、付款、按裝置上的按鈕）時，agent 會把步驟交給你，而不是要你回一句「好了」。它的回覆會以卡片 **@成員 給你的步驟** 顯示這些步驟，每一步都有一個方框，做完一步就勾一步：你勾的會被保留，重新載入或換一個瀏覽器也看得到。步驟裡的連結和回覆裡的一樣，在新分頁開啟。團隊會像等你回答問題一樣等你（側邊欄顯示 **等你回答**，也會通知你）。做完後可以加個備註，再按 **完成**（還有沒勾的步驟時，按鈕會是 **送出（完成 2 / 3）**，沒勾的會說成還沒完成）；或按 **我卡住了**，選出卡住的那一步、寫下哪裡出了問題，再按 **送出**。你的回答會以你的訊息送出，逐步標示完成、未完成或卡在這步，連同你的備註；給你步驟的 agent 會像回答問題後一樣先繼續。之後卡片會顯示你的回答，不能再改。還有其他 agent 也在等你回答時（平行模式），卡片會告訴你：在卡片上回覆只會交給它自己的 agent，其他的仍等你各自回答。那個 agent 的回合進行時，其他卡片會說明，等它結束就能回覆。你也可以直接在輸入框回覆（或按 **略過問題**），這會回答所有在等的 agent：卡片就保持你離開時的樣子。agent 被告知不會在步驟裡、也不會在對話的任何地方向你要密碼、token 或金鑰：請不要貼上來。分享的頁面會顯示你留下的步驟狀態，但不含卡片的按鈕。
- **agent 的思考與動作**：agent 的推理過程和工具步驟收在同一個摺疊列中（串流時顯示 **思考中…** 和最新一行）；展開這一列後，每段思考以第一行列出，點一下可以看完整內容。它的計畫 / 待辦清單會以 **計畫** 核對清單顯示並隨進度更新，每個工具步驟也都能展開查看輸出。agent 把部分工作交給它的 CLI 自己的 subagent 時（Claude Code 的 `Agent` 工具，以及 Codex、Grok、Copilot 的 subagent），啟動它的那一步會顯示 subagent 的名稱、模型與它做了幾個動作；展開後可以看到 subagent 自己的步驟（左側以一條線連到它）與它回報的結果（subagent 再啟動的 subagent 往內再摺一層）。執行中，摺疊列會在它的名稱後面顯示它正在做的步驟（**Explore › Read · test/files.test.ts**）。CLI 回報它自己這次執行的事，例如壓縮了上下文、重試了請求或換了模型，會在回覆中以附註顯示。Grok 的 subagent 或指令在背景繼續執行時，這一輪會等到它們完成，Grok 那時說的話也會接在同一則回覆裡。
- 每則回覆會顯示耗時；CLI 有回報時也會顯示費用與 token 數（Muse Code 兩者都不回報；Antigravity 與 Copilot 回報 token 數，不回報費用）。

### 重點閱讀

團隊說了很多時，**重點閱讀**讓你只讀對話的結果。它預設開啟，對每個對話、每個瀏覽器都一樣；要關掉或再打開，到[設定 → 成員 → 首席成員](#首席成員) → **重點閱讀**（再按**儲存**）。成員會被要求在每則回覆開頭先講結論（發現了什麼、決定了什麼、做出了什麼或建議什麼，以及你必須決定、核准或留意的事），隊友發言之後只補充新的內容；重點閱讀會讓你先看到這段開頭：

- **每則完成的回覆收合到它的答案**：只顯示開頭幾行（大約七行），下方有**顯示完整回覆**。成員在得出答案前說的話、工具步驟和待辦清單會先隱藏，展開後才看得到；按**只看重點**可以再收合。仍在撰寫的回覆、團隊在等你回答的回覆、首席成員審閱標記的回覆（**注意**以外的任何種類），以及失敗的回覆都不會收合。回覆裡的每張卡片都會留著：核准、寄件匣、密鑰、指令、步驟、排程、進度、記憶和成果。
- **本輪重點**是團隊最新一次回答後的一張卡片（對話最後是首席成員的審閱時，放在審閱上面：先看本輪重點，完整的審閱就在下面），先列出**需要你處理**的事：在等的核准、交給你的瀏覽器、寄件匣裡等你確認的訊息；團隊停下來後，再加上它在等的提問與步驟、等你確認的團隊設計、卡住你訊息的團隊檢查、失敗的回覆，以及首席成員審閱標記的事。按**前往**會捲到該處（指向成員原話的要點，會先展開收合的回覆，再標出那段話）。接著是**審閱摘要**：開著首席成員審閱時，是[首席成員審閱](#首席成員審閱)的摘要（**看完整審閱**會捲到審閱卡片）；最後發言的成員說的話絕不會拿來頂替；本輪的審閱被略過或沒有完成時，卡片會說明，審閱卡片和它的按鈕就在下方；沒開審閱時卡片會告訴你團隊設定裡勾哪一項能開啟。最後是**各成員重點**：兩位成員以上時，列出每位成員本輪最新一則回覆的第一句話（點一下會捲到那則回覆）。團隊工作時，卡片只列需要你處理的事。一輪以首席成員的審閱結束時，對話會停在這張卡片頂端，而不是最底部，讓你先讀本輪，再讀下面的審閱；**捲到最新的訊息**會帶你到最底部。

不會刪掉或改動任何內容：按**顯示完整回覆**，或關掉重點閱讀，每個字都還在；[分享頁](#分享對話)同樣預設將每位成員較長的回覆收合到重點，點**顯示完整回覆**即可零腳本展開完整細節、點**只看重點**再收合，並在該輪有首席審閱摘要或兩位以上成員回覆時一併附上**本輪重點**卡片（不含團隊設定開啟審閱的提示、需要你處理與右上角的聽重點／語音簡報按鈕）。側邊欄的**搜尋**也找得到收合部分裡的字；瀏覽器自己的「在頁面中尋找」要等你展開回覆才找得到。用 **Tab** 移到收合處之後的連結時，那則回覆會展開。

**回到對話時。** 在這個瀏覽器打開一個你曾讀到底的對話，而之後又有新內容時，或你離開對話的分頁或視窗期間又有新回覆、再回到這裡時，標題列下方會有一則提示說明新增了什麼（**你上次看到這裡之後，@Claude、@Codex 回覆了 3 則，首席成員也審閱好了。**）。按**從那裡讀**會捲到訊息之間的**上次看到這裡**那條線，按 **×** 關掉提示；送出訊息後兩者都會消失。只有在對話頁面位於前景、且列表在最底部（或停在首席成員審閱上方的本輪重點）時才算讀過。不論重點閱讀開或關都有效，而且只記在這個瀏覽器（最近讀過的 300 個對話）。

### 技術說明程度與白話輔助

當你在不熟悉的技術領域做事時，不必先讀懂術語或自己選系統架構也能順利推進：

- **技術說明程度**：在[設定 → 成員 → 首席成員](#首席成員) → **技術說明程度**設定預設值（**白話優先**（預設）、**平衡**或**完整工程細節**），也能在單一對話（**新對話 → 更多設定**或**團隊設定**）與單一專案（**新專案 → 更多設定**或**專案設定**）單獨覆蓋。選**白話優先**時，成員會先講結果與對你的影響，純架構與實作細節直接採用穩妥預設而不拿來考你，只針對使用體驗、範圍或花費用白話提問並標註建議選項。
- **一鍵「白話解釋」**：在成員回覆中反白選取看不懂的名詞或段落，點浮動列上的**白話解釋**（在**追問 @成員**旁），就會立刻在私下側邊追問面板取得白話拆解與類比，完全不影響主對話；空的側邊追問面板也內建**白話翻譯這則回覆**與**幫我白話分析怎麼選**捷徑。
- **一鍵「交給團隊決定」**：在等待回答的提問卡、互動選擇卡（`relay-ui`）與專案需求釐清列，隨時都能點**交給團隊決定**（或**技術細節交給團隊決定**），讓團隊直接套用建議預設做法繼續進行，並用白話說明結果。
- **分層的專案規劃草案**：專案規劃草案會把團隊先選好的實作做法收在可折疊的**團隊暫定的技術做法（不熟技術可略過）**，而**需要你確認的問題**每題旁都有**白話解讀**按鈕，點一下就透過唯讀「問專案」請首席成員用白話分析差別與建議。

### AI 協作引導

即使介面再簡潔，從單輪聊天轉向指揮 AI 團隊仍需要工作思維與習慣的轉換。**AI 協作引導**預設開啟於[設定 → 成員 → 首席成員](#首席成員) → **AI 協作引導**（亦可在啟動伺服器時以 `RELAY_COACHING_MODE=off` 關閉），不跳說教彈窗，而是將六個實戰引導融入日常流程：

- **四階段實戰里程碑與首席互動引導**：顯示在首頁與功能導覽的**AI 協作心法與四階段**（從發問到交辦 → 分工與審閱拍板 → 安心授權與迭代 → 把好習慣複利化）。點任一階段按鈕都會開啟**快速問首席成員**進入階段引導模式：首席成員先說明該階段帶來的思維與工作模式改變，一步步引導你問出第一個真實問題，並提供一鍵帶入卡片，把提問內容、工作資料夾、首席審閱設定與附上的檔案直接帶到新對話、新專案或自動任務。每個里程碑都依真實使用行為自動打勾，四個全部完成或收起後首頁進度卡即自動隱藏。
- **首次使用光影聚焦引導**：全新安裝在送出第一個新對話前，系統會以暗化遮罩與光暈聚焦目前該操作的那一個步驟——**步驟 1 / 3**（從首頁到設定連接第一位 AI 成員）、**步驟 2 / 3**（成員就緒後前往新對話）、**步驟 3 / 3**（挑選團隊工作法或輸入任務並按下「送出問題」）。送出後即全面解鎖介面，過程中隨時也能點「跳過引導」。
- **新對話團隊工作法起手式**：在三顆快速範例膠囊下方提供**試試團隊工作法**四組結構化起手式（**幫我釐清需求**先由團隊提問再動手、**分工整理＋審閱**並自動開啟首席審閱、**雙角度比較方案**、**做互動預覽稿**），讓新手從不知道怎麼下筆到多成員分工、審閱與互動預覽都能直接上手；四項實戰習慣全部體驗過後，這個區塊會自動隱藏，讓新對話保持清爽。
- **模糊需求自動對齊引導（Lead Brief Coach）**：互動新對話輸入過於籠統（缺少對象、格式、參考檔或完成標準）時，首席成員在組隊前先用 2–3 題簡短選擇題對齊，並在理由中用一句白話說明為什麼補上這些脈絡能讓初稿品質更好；需求清楚時直接組隊，排程、無人值守或按過跳過時絕不觸發。
- **安靜的情境升級小提示**：只在團隊閒置且沒有急事等你決定時，針對六種常見新手瓶頸（純文字對話未附檔或產出檔案、只和單一成員聊而未試過分工或首席審閱、單一對話累積 8 輪以上且主題連貫相關、團隊已自動存下長期記憶但尚未由你檢視或釘選規則、多次使用卻未設自動任務、從未試過分支或私下追問——直接附對應 UI 操作小動畫）最多顯示一條可單鍵關閉的小提示；執行中、有待決事項或分享頁一律不顯示。
- **快速問首席成員個人協作健檢**：打開**快速問首席成員**點選**看看我最近怎麼跟團隊合作，有哪裡可以更省力？**，首席成員會唯讀檢視你近期的對話、專案與里程碑，提出兩個貼合你真實工作的改進建議與一鍵前往按鈕。

### 核准

agent 想做權限沒涵蓋的事時（安裝套件、在唯讀模式執行指令、推送程式碼、寫入工作目錄以外的地方、從沙箱連到某個主機），它的回覆中會出現一張卡片，說明它想做什麼（確切的指令、檔案、網址或主機）以及原因。指令上方有一行白話，寫出 Harness Relay 依指令讀出它會做的事，最多四件（*這條指令會查看檔案和資料夾、讀取檔案內容、執行一段 Python 程式。*）；只是切換資料夾或印出一行字的指令沒有這一行。如果允許它會讓指令在目前資料夾的保護範圍（沙箱）外執行，或涉及刪除檔案、系統管理員權限等高風險操作，卡片會加上清楚的影響範圍標籤，並將超過 3 行的沙盒外腳本預設收合為 2 行預覽（可點開查看完整指令）。成員的 CLI 對這個請求的說明（有給的話就是成員對指令的說明；成員被要求盡量留在沙箱內，並用你的語言白話寫出用途）照原樣留在指令下方。你允許的是指令本身。agent 會等你回應：

- **允許**：只允許這一次。超出保護範圍的指令只能允許這一次，不會設為本對話都允許。
- **開放「…」並留在保護範圍內**：當沙箱擋下的路徑位於對話外某個安全資料夾（可編輯模式且非專案資料夾對話）時顯示；只把該資料夾加入本對話的保護資料夾（下一輪生效），並拒絕在保護範圍外執行。
- **改在保護範圍內處理**：超出保護範圍的指令提供此一鍵選項，送出引導說明請成員改用只在目前資料夾與暫存空間內可行的方法，或用白話說明為何做不到。
- **幫我白話解說**：請唯讀的首席成員翻譯這個動作在做什麼、為什麼超出保護範圍、影響與風險及建議做法，絕不自動放行。
- **本對話都允許「…」**：這次以及之後在沙箱內類似的請求，在這個對話接下來都不再詢問（指令的話，指的是同一個程式與子指令，例如 `npm install`；串接的指令要每一段都符合才會允許；設定了會決定執行什麼的變數，例如 `PATH` 或 `LD_PRELOAD`，或把內容用管線交給 shell 的那一行，只依它完整的原文比對）。
- **拒絕**：可以先輸入要它改做什麼（選填）；agent 會收到你的訊息（Muse Code、Cline 與 OpenHands 的 agent 只會知道你拒絕了）並繼續（Antigravity 或 Copilot 的 agent 則會結束這一輪：見下文）。

回答之後，卡片會變成一行：它要做的事與你的回答。很長的指令（超過 160 個字元，例如一段腳本）只顯示第一行和後面還有幾行；點一下那一行就能看完整的指令。

**替我核准。**選這個權限時，每個請求在問你之前，會先交給[首席成員](#首席成員)審查：它把你在對話中寫的訊息當成你要的事，把請求當成資料來讀（不論請求裡寫了什麼，都不當成指示），然後判斷能不能放行。探索[提議](#主動提議探索)的對話裡，或[專案](#專案)的規劃與檢視開始的對話裡，第一則訊息是首席成員寫的，不是你的：審查從不把它當成你要的事，也絕不因為那則訊息要求就核准請求。專案裡的對話，審查也會把專案目標當成你的話，因為只有你會寫它：朝這個目標的一般步驟（讀專案的程式碼、跑它的測試），即使你還沒在對話裡寫過任何東西，也能被核准。成員拿到可讀的專案資料夾時，它也會知道：成員可以讀，絕不寫。審查中時卡片是一般樣式、logo 在轉（不是等你決定的彩色卡片），顯示 **首席成員審查中…** 並說明接下來會怎樣；你也可以先按 **不等審查，直接允許** 或 **拒絕** 自己決定；這時對話還不會標成需要你，也不會通知你。它核准的動作會直接執行，卡片顯示 **首席成員已替你核准** 與理由。它認為可能不安全的（刪除或覆寫難以復原的東西、會影響這台電腦以外的動作、機密與憑證、系統設定、與你的要求無關的事，或它不確定時）會和一般請求一樣等你決定，卡片上寫明原因；它無法審查的請求（首席成員沒有登入、回答看不懂，或超過三分鐘）也一樣。推送與發佈（`git push`、`npm publish`、`gh pr create`…），以及在這一輪剩下的時間取得更多權限（Codex 要放寬沙箱的請求），一律不送審，都會等你決定，卡片會說明原因。沒說要做什麼的請求（只有工具名稱）也一樣。沙箱中的指令要連到某個主機時，首席成員只知道主機、不知道送出什麼，所以只核准你的要求明顯需要的下載或文件主機，從不核准接受上傳或推送的主機。同一次執行中它已核准過的同一個指令或檔案，再出現時直接放行，不再審查，直到你在對話中寫了訊息（工具呼叫則每次都審查）；你設定的「本對話都允許」仍會先回答，首席成員也從不新增這種規則。每次審查都是首席成員的 CLI 一次被告知不用工具的唯讀短執行，所以會花幾秒鐘，也會用到首席成員的模型；同時最多三個，每次審查的 session 會和這個對話的一起顯示在 AgentsView。CLI 與它們的沙箱都和允許修改檔案時完全一樣執行：改變的只有超出權限的動作由誰回答。

訊息框上方的橫幅會指出正在等待的請求；側邊欄會把這個對話標為 **需要你決定**，瀏覽器分頁標題也會顯示有幾個對話在等你。按 **■ 停止** 會拒絕所有還在等待的請求；agent 已經停止（當掉或逾時）的請求也會失效；Harness Relay 本身停止時還在等待的請求，會在它重新啟動時失效。agent 的 CLI 不再等你回答就繼續時（例如它自己的規則或 hook 先做了決定），卡片會立刻顯示 **已撤回**，你的回答也不會再送到它那裡。Claude Code agent 的回覆結束後，只要它的背景子代理還在工作，它的請求仍然可以回答。在唯讀對話中允許某個動作時，若另一個對話正在修改同一個目錄，這個動作會被拒絕，並告知 agent 原因。Codex 在自己的沙箱中執行指令，只有在它判斷需要超出沙箱允許的範圍時才會詢問。

**Obsidian 筆記。** 在**常用 App** 展開 **Obsidian**，首次連結時按**選擇筆記庫**，之後按**加入筆記庫**可繼續加入。在執行 Relay 的電腦上，macOS 或 Linux 的 Zenity 選擇器支援一次選取多個資料夾。若使用 Windows 或 KDE 的 KDialog 選擇器，請先選一個，再按**加入筆記庫**選下一個。若無法使用資料夾選擇器，請在「筆記庫的完整路徑（每行一個）」逐行輸入。應選取本身含有實際 `.obsidian` 目錄的資料夾，且要連結的筆記庫不能彼此巢狀。Relay 會先確認所有資料夾都有效，再一次加入。連結多個筆記庫後，收合時會顯示數量，展開即可查看各自的完整路徑。在**選擇成員以啟用工具**勾選可存取所有已連結筆記庫的助理。若有多個筆記庫，請在要求中指明目標，例如「把這項決議加進工作筆記庫的 Meeting.md」。若筆記庫同名，可提供完整路徑。待送出匣的卡片會顯示筆記庫的完整路徑、庫內的筆記路徑與完整的 Markdown 提案。編輯既有筆記時，還可比對完整原文。新增筆記須在既有資料夾內使用尚未用過的檔名，原文與提議的文字各以 48 KiB 為限。按**建立筆記**會寫入新檔案，按**儲存變更**會套用編輯，按**先不要**會取消這項提議。即使在「完全存取」模式下，每次寫入仍須由你確認。確認時 Relay 會再次檢查筆記。若筆記已有變動，或筆記庫曾經解除連結，請助理重新提議。

**待送出匣。** agent 要 [Harness Relay 的工具](#harness-relay-的工具瀏覽器郵件與行事曆)把東西送給別人時，它的回覆會改為顯示一張卡片：要送出的內容，一個欄位一個欄位（收件人、主旨、內文、活動時間），和實際送出的一樣。這時還沒有送出任何東西。按 **確認寄出** 會用你的帳號照顯示的內容送出；按 **先不要** 則不送出；之後卡片會說明結果，對話中也會留下一則說明。在你決定之前，這個對話會標為 **需要你決定**，也會通知你，和核准一樣（通知會寫出是哪個 agent、要送出什麼，和卡片的標題一樣）；但 agent 的那一回合不會等待：它會被告知項目在等你，沒人看著的自動任務執行也一樣，所以你可以晚一點再送出。在項目等待時又做了一次同樣的呼叫（例如重試的執行），會是同一個項目。收回一則回覆時（**重試**、**重新送出**、編輯你的訊息），它還在等待的項目會被捨棄，再來一次的回覆會重新詢問；對話的分支不會複製等待中的項目。agent 可以用 `outbox_status` 工具查看自己的項目後來怎麼了。Harness Relay 停止時正在送出的項目，會標為不確定有沒有送出，卡片也會這樣顯示，而且永遠不會再送一次。

在完全存取以外的權限，專案替 Claude Code 準備的設定可能讓 Claude Code 自己執行程式或放寬權限時，Harness Relay 會在 Claude Code 的這一輪開始前先問你：工作目錄的 `.claude/settings.json` 或 `settings.local.json` 裡，除了少數不影響這些的設定之外的任何一項（hook、`apiKeyHelper`、`env`、`sandbox`、`model`、plugin、任何允許規則……）；工作目錄或它上層任何一個資料夾的 `.mcp.json` 裡的 MCP 伺服器；以及那些資料夾或工作目錄底下的 `.claude` 裡的任何 skill、subagent 或指令，因為它們可能帶著自己的 hook、MCP 伺服器與權限。Harness Relay 讀不了的也算，要看的資料夾超過兩萬個的工作目錄也算。Claude Code 會在它的沙箱外執行它們，不經詢問，唯讀模式下也一樣（以 claude 2.1.332 試過）；而允許修改檔案的另一個 agent，或做出這個 repository 的人，都可能把它們放進去。卡片會列出每個檔案和其中的項目；只要它們的內容，以及它們在工作目錄裡直接指名的程式（hook 的 script、伺服器的程式）不變，**本對話都允許** 就一直有效；那些程式再執行或匯入的其他檔案不算在內。**替我核准** 不會替你決定這張卡片，它會等你回答。允許後，這一輪不能修改它涵蓋的東西。你拒絕時，這一輪照樣進行，但不載入這個專案自己的任何 Claude Code 設定：它的 `CLAUDE.md`、規則、skill、subagent 與 MCP 伺服器也一併不載入（`--setting-sources user`），對話中會說明。不能問你的這一輪（[首席成員](#首席成員)的，或設為自動拒絕的對話裡的）也一樣；詢問你的期間設定改變了（下一輪會再問），或其中有含 `*`、`?` 或 `[` 的路徑、沒有規則能保護它不被修改時，也一樣。完全存取時不會詢問。在完全存取以外的每一輪，Claude Code 自己的工具或指令要寫入 `.claude` 資料夾或 `.mcp.json` 前都會先詢問；即使是你允許的指令，也無法寫入工作目錄自己的這些路徑（在 Linux 上只限這一輪開始時已經存在的），在 macOS 上也無法寫入它們底下任何一個 `.claude` 資料夾（在 Linux 上只限這一輪開始時已經存在的：在那裡，你允許的指令可以新建一個）。

在 macOS 與支援 unprivileged user namespaces 的 Linux 上，`agy` 1.6.2 以上的 Antigravity 在完全存取以外的權限會使用終端機沙箱（推送、發佈與要求繞過沙箱的指令仍會詢問）；在其他環境（原生 Windows、較舊版本的 `agy` 或受限的 Linux user namespaces）則沒有沙箱，每個非純讀檔指令都會詢問，你允許它執行的每個指令都在沙箱外執行（它的卡片會註明）。任何一種拒絕（你的、自動的，或不經詢問就拒絕的受保護路徑）都會立刻結束它的這一輪：Antigravity 什麼都不告訴它的模型就停下，對話中被拒絕的呼叫會標上「（Antigravity 在拒絕後會結束這一輪）」；你的說明只會顯示在對話中，所以要它改做什麼，請在下一則訊息裡說。它的簡報（Harness Relay 把它加進 Antigravity 的系統提示）也會告訴它這件事：在可能需要你核准的呼叫之前，先說明它要做什麼、為什麼；要問你問題時，照 Harness Relay 的 agent 的方式問，不要用它自己的 `ask_question` 工具（它若還是那樣問，問題會成為它的回覆，並結束這一輪）。

在完全存取以外的權限，工作目錄裡有專案替 Antigravity 準備的設定時，Harness Relay 會在 Antigravity 的這一輪開始前先問你：MCP 伺服器、hook 或 plugin（從每個工作目錄往上到它的 repository 根目錄，`.agents`、`.agent`、`_agents` 或 `_agent` 裡的 `mcp_config.json`、`hooks.json`、`plugins/` 或 `plugins.json`）。Antigravity 一開啟就會啟動它們，在任何沙箱之外執行，也不經詢問，唯讀模式下也一樣；而允許修改檔案的另一個 agent，或做出這個 repository 的人，都可能放進這些檔案。卡片會列出這些檔案；只要它們的內容不變，**本對話都允許** 就一直有效。你拒絕（或對話設為自動拒絕）時，這一輪不會開始。Antigravity agent 移到背景的指令，例如它啟動的伺服器，會隨它的這一輪結束；你停止這一輪時還在執行的指令也一樣。

Copilot 在完全存取以外的權限，在它的沙箱中執行指令，所以你允許它執行的指令也在沙箱中執行。它和 Antigravity 一樣，任何一種拒絕（你的、自動的，或不經詢問就拒絕的受保護路徑）都會立刻結束它的這一輪：Copilot 只告訴它的模型那個呼叫被拒絕了，就停下，對話中被拒絕的呼叫會標上「（Copilot 在拒絕後會結束這一輪）」；你的說明只會顯示在對話中，所以要它改做什麼，請在下一則訊息裡說。它的簡報（Copilot 每次啟動時都會當成它自己的指示讀取）也會告訴它這件事，並請它在可能需要你核准的呼叫之前，先說明它要做什麼、為什麼。寫到工作目錄以外的檔案，以及它要以 detached（在背景）執行的指令，它的沙箱不允許，Copilot 自己會不經詢問就拒絕；它的這一輪會繼續。透過 ACP 執行時，Copilot 沒有自己的提問工具（它在那裡的工具裡沒有 `ask_user`），所以它的簡報會請它照 Harness Relay 的方式（`[ASK_USER]`）問你，就像上面的 **向你提問**。

在完全存取以外的權限，工作目錄裡有專案替 Copilot 準備的 hook 時，Harness Relay 會在 Copilot 的這一輪開始前先問你：從每個工作目錄往上到它的 repository 根目錄的 `.github/hooks/*.json`，以及專案的 `.github/copilot/settings.json` 或 `settings.local.json`、`.claude/settings.json` 或 `settings.local.json` 裡定義的 hook。Copilot 會在它的 session 開啟時與每次使用工具前執行那些 hook 檔，不經詢問，唯讀模式下也一樣（在它的沙箱中）；它的說明也說會執行那些設定檔裡的 hook（在不信任任何資料夾的 Harness Relay 執行中，它們沒有執行，但還是會問你）。允許修改檔案的另一個 agent，或做出這個 repository 的人，都可能放進這些檔案。卡片會列出這些檔案；只要每個完整 `.github/hooks` 資料夾（包括 JSON 檔旁邊的 script）與那些設定檔的內容不變，**本對話都允許** 就一直有效（hook 執行的、放在別處的 script 不算在內）。你拒絕（或對話設為自動拒絕）時，這一輪不會開始；所以不能問你的 Copilot [首席成員](#首席成員)，在這種專案裡不會啟動。你允許之後，Harness Relay 會先另外短短啟動一次、在什麼都不會執行的地方檢查 Copilot 的沙箱，hook 接著在沙箱內執行。帳號設定裡略過了 hook 時（見[各 CLI 自己載入的內容](#各-cli-自己載入的內容)）也會詢問：那只會關掉你自己的 hook，因為不管設定怎麼寫，Copilot 都會執行專案的 hook（以 copilot 1.0.109 試過）。完全存取時不會詢問。

Muse Code 只會詢問它的設定檔與沙箱不讓它執行的事，權限涵蓋的部分 Harness Relay 會直接回答，不顯示卡片。在完全存取以外的權限，唯讀時每個指令都會來問你；允許修改檔案時，則是推送、發佈或把內容用管線交給 shell 的指令，以及 Muse 詢問的、寫進 `.muse`、`.agents`、`.git/hooks` 或 `.git/config` 的寫入；兩種模式下，要連網的指令也會（允許後只有那個指令能連網，仍在沙箱裡執行）。你允許的指令仍在 Muse 的沙箱裡執行（卡片上會說明），受保護的路徑則不經詢問直接拒絕。Muse 對同一個呼叫詢問兩次時（例如寫到工作目錄以外的指令），你只會被問一次；指令要連網則另外詢問。Muse 拒絕時不帶任何訊息：它的模型只會收到 Muse 自己的話，說你拒絕了這個動作、除非你要求否則不要重試，你的留言只顯示在對話中。它的說明會告訴它這一點，並請它說出需要這個呼叫做什麼，或問你。

開源 agent 也透過同樣的卡片詢問。Harness Relay 對它們的每個請求都只回答「這一次」：**本對話都允許** 由 Harness Relay 自己在這個對話裡記住，所以 agent 不會因此不再詢問，也不會改寫它自己的設定。唯讀時，允許修改、指令或 MCP 工具並不會讓它寫得進去：沙箱仍然會拒絕，卡片也會說明；需要時請把對話改成允許修改檔案。MCP 工具的卡片會顯示交給工具的內容（OpenCode 的請求只寫出工具名稱）。它們的沙箱擋下某個程式連到這次執行的模型來源以外的主機時，卡片會詢問那個主機（選 **本對話都允許**，這個對話之後的執行也會允許，但只限那個主機的那個埠號）。完全沒說是什麼的請求（例如 OpenHands 之前沒有宣告任何動作的請求）只能允許一次：**本對話都允許** 會允許所有這類請求。它們的請求還在等待時按 **■ 停止**，會取消這個請求，而不是拒絕它；在 prompt 送出前停止，則什麼都不會送出。agent 的回合結束後才來的請求不會出現卡片，直接拒絕。權限提高時，它們的每位成員也會從清空的狀態開始；刪除對話時，會移除這些 agent 為它保存的東西。你拒絕時的留言會不會傳給模型，要看是哪個 agent：OpenCode、Goose 與 Pi 會轉交；Cline 與 OpenHands 只會告訴它們的模型你拒絕了，留言只顯示在對話中（見[各 agent 要注意的地方](#各-agent-要注意的地方)）。

### 密鑰與固定指令

有些工作需要只有你能提供的東西，例如 API 權杖、App Secret 或密碼，以及用到它的腳本，例如每天早上替你發文的腳本。agent 從不請你把密鑰貼在聊天裡、在終端機輸入，或放進檔案：它們用卡片來要，腳本則由 Harness Relay 自己執行。

**密鑰。** 卡片列出密鑰的名稱、agent 為什麼需要它、給哪個工作目錄用，每個密鑰一個遮蔽的輸入框（**顯示**會顯示你輸入的內容）。**儲存**會把值存進這台電腦的金鑰儲存區，給這個工作目錄用；**不提供**就是拒絕。不論哪一種，團隊都會知道你提供了哪些密鑰，但從不知道值，提出要求的 agent 會接著做。值不會再顯示：不在聊天裡、不給 agent，也不在分享頁裡。Harness Relay 從不需要你帳號本身的密碼：要這種密碼的卡片不可信。如果金鑰儲存區拒絕保存（例如透過 SSH 連上的伺服器，Linux 的 keyring 一直是鎖住的），卡片會說出儲存區回報的原因：在那台機器上用 `RELAY_KEYRING=off` 啟動 Harness Relay，密鑰和 API 金鑰就會改為加密存在它的資料庫裡。

**從網頁取得的密鑰。** 值在網頁上時（權杖產生器、App 的金鑰頁面），agent 可以指出那個網頁：卡片會以連結完整顯示它，**取得它的網頁（用你自己的瀏覽器開）**，點了會在你自己瀏覽器的新分頁開啟，你在那裡通常已經登入。在那裡複製那個值，再貼到卡片上。這個網頁從不在 agent 的瀏覽器裡開，所以它顯示的內容不會到 agent 手上。

**固定指令。** agent 提議一個用到密鑰、或需要定時執行的指令：卡片列出指令、執行位置、能連的主機（或「不能連網」）和它拿到的密鑰。**儲存**會把它存給這個工作目錄（**修改**可以先改；**不儲存**會告訴團隊你沒有儲存）。執行它的是 Harness Relay，不是 agent，而且一律在 Harness Relay 自己的沙箱裡：它只能寫入工作目錄、只能連上列出的主機，密鑰放在只有它讀得到的檔案裡，輸出在任何人看到之前，每個密鑰都會換成 `••••`。儲存之後：

- **試跑**會執行一次（**這次額外加的參數**可以在指令後加上像 `--dry-run` 這樣的參數；**這次給它的輸入**是它要讀的內容，agent 有建議要打什麼時，一開始就是那段）。會發布、貼文或寄出東西的指令（agent 會標出來，你也可以在儲存前於**修改**裡勾選）會先詢問，因為試跑會真的這麼做：按**確定，試跑一次**才執行；卡片會顯示結果和輸出，不論你怎麼回答，提議它的 agent 都會在下一個回合聽到。執行過之後，**把結果送給團隊**會把那段輸出（已遮蔽）當作你的回答送出，每個隊友都看得到；執行之前，**告訴團隊已儲存**只說已經儲存。agent 放進待送出匣的一次執行，在你按那裡的**確認寄出**時執行：聊天裡會寫它執行了、結果如何，附上輸出（已遮蔽），要求它的 agent 也會在下一個回合聽到。
- **執行期間**（不論是試跑、待送出匣還是自動任務啟動的），卡片會說它什麼時候會自己停止（10 分鐘後），並用**停止**取代**試跑**；團隊沒有在回覆時，聊天本身也會出現**停止**，輸入框和它下面那一行也會說明在它結束前什麼都送不出去（你打的字會留著，之後再送）。桌面版會等它結束才更新自己。目前為止印出的內容收在**目前的輸出**底下，密鑰已遮蔽：點開就能看著它跑（每一行在印出後一兩秒出現）。沙箱擋下它要連、但不在它可連主機裡的主機時，卡片會立刻說是哪些，結束後也還會寫著，就算結束碼是 0 也一樣：會重試或放棄的程式，可能這樣結束卻沒做完事（請 agent 把那個主機加進去）。你停止的執行會顯示**已停止**；在設定裡刪除指令，也會停止它正在進行的執行。
- **儲存前可以先看它的程式碼。** **儲存**會把它要執行的程式碼照當時的樣子鎖定，不論你有沒有先打開來看。**查看它要執行的程式碼**會一個檔案一列地列出來（它執行的腳本、這個對話的 agent 改過的腳本和設定，不論有沒有提交，以及它的 git 設定和 hooks），每一列標出它是什麼（新檔案、修改了幾行、目前的內容），點開可以看內容或改動，第一列預設打開；`.env` 檔只顯示名稱，從不顯示值。它只列出這個指令自己的程式碼：它執行的腳本所在的資料夾，以及上面各層的設定，不列工作目錄裡的另一個專案，那裡改過的檔案只說有幾個（它們一樣會鎖定）。已安裝的套件（`node_modules`、`.venv`…）不論在哪一層都不鎖定。讀取之後程式碼又改了，就不會儲存：打開著的內容會換成現在的樣子，再按一次**儲存**就會鎖定它。自動任務的執行提議的指令不能從卡片儲存。
- **它鎖定了自己的程式碼。** 儲存之後，資料夾裡的腳本、模組或設定改過時（例如 agent 改了腳本），它就不會執行：卡片會列出那些檔案，**查看變更**會像查看程式碼那樣一個檔案一列地顯示，你看過沒問題後，按**核准變更**就會鎖定那份程式碼（只核准你看過的那一版：如果之間又改過，要再看一次）。核准不會執行它：接下來由**試跑**、待送出匣的**確認寄出**或它的自動任務執行。哪裡有執行在等它，哪裡就能核准：它的卡片、待送出匣裡它的執行，以及自動任務略過那次時間的說明，不必再往上捲去找它的卡片。它的資料（例如它更新的 CSV）可以自由改變。團隊正在它的資料夾裡寫入時，它也不會執行。鎖定的範圍包括資料夾裡的腳本和設定、每個有執行權限的檔案和連結、指令列提到的程式碼檔案（不含它讀寫的資料），以及會執行東西的 git 設定和 hooks；**查看變更**會顯示每個改過的設定、hook 或儲存庫外面的檔案現在的內容。資料夾裡有指向外面的連結時，就不能有固定指令；指令提到暫存資料夾裡的腳本時也不行。如果卡片提議的指令和你已經儲存的同名，卡片會說明儲存會取代原本的指令。
- **從待送出匣。** agent 可以把它的一次執行放進待送出匣（例如要發一段文字）：卡片列出指令和它會讀到的輸入，只有你按**確認送出**時才執行。它的程式碼在你儲存或核准之後改過時，卡片會說明並列出那些檔案；你在那裡核准變更之前，**確認送出**會等著。
- **定時執行。** 在自動任務的設定裡，**先執行固定指令**可以選這個工作目錄的一個指令。每次到時間，Harness Relay 會先執行它，不呼叫任何模型：結束碼 0 表示沒事，就不送訊息（「固定指令執行完畢，沒有新內容，所以沒有送出」）；結束碼 10（有新內容）或指令失敗時，才把自動任務的訊息連同指令的輸出送給團隊。勾選**只執行固定指令，不交給團隊**時，訊息從不送給團隊：指令的發現或失敗，會連同輸出記在聊天裡，不管團隊在做什麼（每小時發一則文字，不需要模型，也不用按**確認寄出**）。agent 不會讀到這些說明；它們知道自動任務的設定和上次的結果，並讀取指令留在資料夾裡的東西。以結束碼 0 結束、但沙箱擋下了它要連的主機的執行，會記在聊天裡並寫出那些主機（它可能沒做完事）。你停止的執行會略過那次時間：不送任何東西給團隊，聊天裡會記下那次時間被略過。agent 也可以直接提議這種自動任務：卡片會寫出指令，說明到時間就會直接執行、不再問你，指令儲存之後就能建立。

**回覆漏掉的卡片。** agent 可能只提到卡片卻沒做出來：它寫了像固定指令那樣讀取密鑰的腳本卻沒提議指令、提議了執行這種腳本的指令卻沒指名任何密鑰，或提議了用到某個密鑰的指令卻沒人去要那個密鑰。Harness Relay 會檢查每則回覆，發現時在同一則回覆裡再問 agent 一次，卡片就出現在那裡，上面有一行 *這則回覆少了它需要的卡片，Harness Relay 已請 @… 補上。*（在那之前，回覆裡的卡片要等它寫完才能回答）。如果還是沒給，Harness Relay 會自己要那個密鑰（卡片上會寫明），或寫明哪個腳本或指令缺了什麼，讓你請 agent 補上。agent 只用文字要 token、沒有寫腳本；同一則回覆另外提議了別的指令時旁邊的腳本；以及原生 Windows 上的一切，它都無法判斷：請直接請那個 agent 給你卡片。

固定指令需要 Harness Relay 自己的沙箱，所以原生 Windows 上還不能執行：在那裡，提出固定指令的卡片會直接說明，也不能儲存（Linux 上沙箱需要什麼，見[檔案權限](#對話規則)）。**設定 → 進階 → 密鑰與固定指令**依工作目錄列出密鑰（只有名稱和設定時間：可以**取代**或**刪除**）和固定指令（附上次執行結果：可以**刪除**）。

在 macOS 和 Linux 上低於完全存取時，這保護的是：任何 agent 的沙箱都讀不到密鑰，和密鑰一起執行的程式碼在執行之前會先把變更給你看，執行的程式只連得到你看過的主機。你允許在沙箱外執行的指令（Antigravity 在無法啟用或繞過終端機沙箱時執行的指令，或 Claude Code 要求在沙箱外執行的指令），以及完全存取時的每個 agent，都以你的權限執行，在固定指令執行期間讀得到密鑰。細節在[架構 → 密鑰與固定指令](architecture.zh-TW.md#密鑰與固定指令)。

### 你自己執行的指令

有些步驟只有你能在命令列上完成：會顯示連結或代碼的登入（`gcloud auth login --no-launch-browser`、`npm login`），或要你輸入密碼的提示（`sudo -A …`）。agent 沒辦法替它們執行的指令輸入內容，所以 agent 會請你自己執行：它的回覆會出現一張**請你自己執行一個指令**卡片，列出指令和原因，團隊會等你，就像等你回答問題一樣。

- **執行位置。**預設在它自己的空資料夾裡，除非你選擇**資料夾**（agent 說指令需要時，例如 `git push`，卡片會說明，但從不替你選好）。這時卡片會列出程式在那裡可能載入、agent 改得到的東西：設定檔（`.npmrc`、`.env`、`package.json`、`.git/config` 等）、在那裡執行的指令會用你的權限執行的 git hook（`.git/hooks/pre-push` 等），以及這個資料夾安裝的程式和 `make`、`just` 讀取的檔案（`node_modules`、`.venv`、`Makefile` 等）：啟動前請先看過，而且只有需要這個資料夾的指令才選它。如果你按下啟動前那裡多了別的東西，或其中有東西改過，就不會啟動，卡片會再列一次。
- **啟動**會用你在這台電腦上的權限執行它，不在任何 agent 的沙箱裡，環境變數只有 Harness Relay 自己的簡短清單（你的 `PATH`、家目錄、使用者、shell 和語言；不含伺服器的任何 API 金鑰或權杖）。你按下之前什麼都不會執行；自動化執行時提議的卡片（agent 寫下它時沒有人在看）不能啟動：請在聊天裡再要一次。登入時存下的資料會放在程式自己存放的地方，通常是你的家目錄（`~/.config/gcloud`、`~/.npmrc`），權限低於完全存取的 agent 也讀得到。
- **執行時**，卡片會顯示它的輸出，並挑出要開的網頁和要輸入的代碼（點代碼就能複製）。輸入一行後按 Enter 送出，內容照原樣送出（空行也可以）；勾選**隱藏我輸入的內容**時，卡片上不會顯示，程式把它印出來時也會遮蔽；程式看起來在要密碼時會自動勾選。這個工作目錄的密鑰值也會遮蔽。`sudo -A`、ssh 和 git 會透過 Harness Relay 的密碼小幫手詢問：卡片會顯示它們的問題和一個隱藏的欄位，可以**回答**或**拒絕**（小幫手需要 Node.js；沒有時卡片會說明）。**取消執行**會停止它，執行超過 15 分鐘也會自動停止。
- **把輸出送給團隊**（結束後才能按）會把它怎麼結束和遮蔽後的輸出當成你的回答貼出，團隊接著繼續。在那之前 agent 完全看不到它。**再執行一次**會重新啟動；**不執行**會告訴團隊你沒有執行。

它沒有終端機，所以需要終端機的程式（全螢幕程式，或只在終端機裡才會提示的程式）在這裡無法回應。原生 Windows 上還不能執行，卡片會說明。詳見[架構 → 互動指令](architecture.zh-TW.md#互動指令)。

### 檢視與套用修改

成員這一回合新增或修改了文件（PDF、Word／Office／OpenDocument／RTF／iWork 檔、試算表、簡報、Markdown、文字檔、CSV 或圖片）時，回覆裡每個檔案都會有一張**成果卡**，在修改清單上方：檔名、類型與大小、開頭三行（PDF 取自它的第一頁，Office／OpenDocument／RTF 取自開頭內容）或圖片（包含 iWork 封面預覽），以及**開啟**（在「檔案」面板打開這個檔案）和**下載**。程式碼不會有成果卡。檔案已經不在資料夾裡時，卡片會說明；一則回覆做出超過四個時，其餘的會列出數量，在**檔案**裡可以找到。在[分享出去的頁面](#分享對話)上，成果卡保留檔名與預覽，沒有按鈕。

agent 修改檔案時，回覆最後會有一張卡片，列出改了哪些檔案（A 新增、M 修改、D 刪除，以及增刪行數）：

- **查看這回合 diff**：這個 agent 在這一回合改了什麼。
- 平行模式中，卡片會標示 **在 worktree** 與該 agent 的分支，而它最新的那張卡片還有：
  - **查看 @名稱 的完整結果**：這次執行開始以來，這個 agent 改的所有內容；
  - **套用到資料夾**：把這份結果複製到你的工作目錄（有多個時，複製到它改過的每一個：全部套用，或其中一個有衝突時都不套用；之後從清單移除的資料夾不會套用）。不會自動 commit：請用你平常的工具檢查後自行 commit。首席成員審閱回覆期間，**套用** 要等審閱結束或你停止它（見[首席成員審閱](#首席成員審閱)）。

diff 會把改到的每個檔案各列成一個區塊，預設收合：顯示狀態、路徑（diff 跨多個工作目錄時，前面是資料夾名稱）與增刪行數，一眼就能看出改了哪些檔案。點一下檔案就展開它的修改，再點一下收合；有多個檔案時，**全部展開** 會打開全部，**全部收合** 則全部收起。捲動瀏覽展開的檔案時，檔名會一直留在頂端。超過 1 MB 的 diff 會被截斷：上方會寫出顯示了幾個檔案，被截斷的那個檔案則標示 **已截斷**。

套用其中一份結果後，其他 agent 的結果會標示為過期（工作目錄已更新），下一輪平行作業會讓每個 agent 從更新後的目錄重新開始。如果你的工作目錄在這段期間有跟結果衝突的修改，就不會套用任何變更，並說明原因；可以請 agent 以目前的狀態為基礎重做。

### 兩個對話同一個資料夾

你可以讓多個對話同時處理同一個資料夾。第一個開始在那裡寫入的對話（圓桌或接力，允許修改檔案或完全存取）會直接修改資料夾。另一個對話正在修改資料夾時才開始的團隊不會被拒絕：它改在**這個對話的 worktree** 裡工作，也就是所有成員共用的資料夾副本，對話中會有一則說明，指出是哪個對話正在修改資料夾。

- 它的回覆卡片會標示 **在這個對話的 worktree** 與它的分支；最新的那張有 **查看團隊的完整結果** 與 **套用到資料夾**，和平行模式一樣。**檔案** 會把副本列為 **這個對話的 worktree**。
- 它之後的回覆也都在副本裡進行，直到你套用它的結果為止，即使另一個對話已經結束：團隊在那裡做的事會保持在一起。
- **套用** 要等另一個對話不再修改資料夾（會告訴你是哪一個）。套用之後，這個對話會回到資料夾本身工作（除非那時有別的對話正在修改它）。
- 編輯或重新送出較早的訊息，或重試回覆，會讓副本裡的檔案維持原樣，和資料夾裡的檔案一樣；只有倒回到第一則在那裡改了檔案的回覆之前，才會丟掉團隊在副本裡做的事。
- 副本裡只有 git 看得到的檔案：`node_modules/` 這類被忽略的資料夾不在裡面，所以 agent 需要時會在那裡安裝相依套件。團隊檢查看的是副本；它的指令會在你套用結果時執行。

### 對話中修改團隊

點上方的 **⋯ → 團隊設定** 可以修改角色、模型、推理強度、模式、權限或工作目錄，從下一回合開始生效。更換某個 agent 使用的 CLI 時，該 agent 會開新 session 並重新讀一次對話紀錄。團隊回覆中無法儲存設定，只改了 **團隊回答後，請首席成員審閱回覆** 與 **團隊工作時，把訊息直接送進進行中的回合**、而且沒有團隊設計在等你確認時除外（見[首席成員審閱](#首席成員審閱)與上方的「直接送進進行中的回合」）。這裡顯示的成員是 **目前的團隊**：首席成員可能在你的下一個問題時更換它（見[自動組隊](#自動組隊)）。你也可以在這裡勾選或取消 **直接採用首席成員組的團隊，不必等我確認** 與 **團隊回答後，請首席成員審閱回覆**。

想讓首席成員幫你改，就在 **團隊設定** 最上面的 **請首席成員調整** 寫下想怎麼改（例如「加一位用 Codex 的測試人員」、「改成接力模式」或「讓 Reviewer 專注在安全性」），再按 **請首席成員調整**（或按 ⌘/Ctrl+Enter）。它會讀到目前為止的對話，改好下方顯示的團隊，但還不會改到對話的團隊：它的說明會講為什麼，列出改了什麼（新增、移除、改名或換 coding agent 的成員，改寫的角色、模型、發言順序、模式），並顯示花了多少時間與費用；**復原** 會把團隊改回原樣，按 **儲存** 才會採用（對於等待確認的設計，儲存就是確認，如上所述）。它留下或改名的成員會保留工具與 session；換到另一個 coding agent 的成員會保留工具，並重新讀一次對話，和你自己換的時候一樣。做不到的要求（例如更改權限），它會說明原因，團隊維持原樣。它調整期間無法編輯或儲存團隊；按 **停止**，或關閉 **團隊設定**，就會停止。如果這段期間團隊變了（例如首席成員剛設計好團隊），這次的調整不會套用，請再問一次。儲存前你可以再請它調整，或自己動手修改它的團隊。

### 自動任務

上方的 **⋯ → 自動任務** 會在有東西啟動它時，把一則訊息傳給這個對話（或每次開的新對話）的團隊，就像你自己送出的一樣；啟動它的可以是你（**立即執行一次**）、設定的時間、某件事發生（收到新郵件、行程即將開始、GitHub 上新的 pull request 或失敗的 CI、檔案出現或變動），或呼叫它 webhook 的程式。例如每個平日 09:00 傳「@Reviewer 看一下昨天合併的 PR，列出可能的風險」、客戶來信時傳「整理這封信並擬一份回覆」，或在 CI 呼叫時傳「CI 失敗了，找出原因」。

想直接從自動任務開始、而不是先開對話，就按側邊欄頂端 **新對話** 旁邊的 **▾**（**其他新增**），選 **新自動任務**。它分三步，頂部有「1 / 3」，左邊是**返回**，右邊是**下一步**。先是 **要讓團隊做什麼？**：輸入或口述想讓團隊做的事，或按空白框下面的範例（**每日英文單字**、**規劃一週晚餐**、**五分鐘伸展**）放進一整句，再修改。每個範例都不需要你的檔案或帳號，團隊每次都能做完。可用迴紋針選檔案或資料夾，也可以貼上檔案，或把檔案和資料夾拖進來；每次執行都會拿到自己的一份。附件會列在操作列下方。按迴紋針前的**常用 App**（四個方格的圖示），勾選每次執行想請團隊使用的可用服務。名稱會加在儲存的任務訊息中。返回草稿及建立前會重新檢查，若已選的 App 失去存取權，請檢查剩餘選項再建立。需要連結服務時，按**管理 App 連線**，再按**返回自動任務草稿**，訊息、附件、仍可使用的 App 與排程都會保留。每次執行都會收到一份副本，每次開新對話時也一樣。要調整之後執行會收到的檔案，可在對話的**自動任務**設定中新增或移除附件。需要時在這一步的**更多設定**填寫**追蹤的目標**。接著是 **什麼時候做？**（見下方**時間**），最後是 **確認後才會開始**：做什麼、何時、下一次，各有**修改**可以回到那一步。這一步的**更多設定**（那一行寫的和新對話的一樣）可調整資料夾、權限（和新對話一樣預設 **替我核准**；預設資料夾不能修改時為 **唯讀**），接著是要先確認團隊或自動採用、[首席成員審閱](#首席成員審閱)、選用的 **軟預算上限**（有設定時也會顯示在 **更多設定** 下方的摘要文字中），最後是 **進階設定**（[團隊檢查](#團隊檢查)），以及**執行方式**：建立 webhook、每次開新對話，以及執行時超出權限的動作怎麼處理。前往首席成員或連接帳號的設定頁後，可返回草稿繼續填寫。若建立在此時完成，可按 **開啟已建立的自動任務** 查看對話及剛建立的 webhook。最後按 **建立**。**返回**、**幫我填好**、**下一步**（最後一步是 **建立**）固定在表單框內的底部，上方的設定可以捲動。離開這一頁去別處（設定和從設定回來除外）時，草稿會留著：回到 **新自動任務**，「有 1 份未完成的草稿」會說明草稿內容和上次停在哪一步，可以按 **繼續填寫** 或 **重新開始**。對話的 **自動任務** 視窗新增自動任務時也是這三步；已儲存的（或回覆提議的）會直接打開在摘要，每一步都只差一下，在哪一步都能儲存。建立時會開啟對話並組隊，任務會在觸發時執行。團隊還在組、或在等你確認時到期的時間，最多會再試 30 分鐘，之後才略過。如果組隊被停止，自動任務視窗會提供 **請首席成員組隊**。

在訊息開頭打 `/` 可以挑技能，每次都帶著它們送出訊息，和對話裡一樣（見[用 / 挑技能](#用--挑技能)）。

![手機的新自動任務中，依序有「常用 App」、迴紋針與麥克風三個圖示，下方有 10 個附件，錄音計時顯示 1:58](media/new-automation-zh-TW.png)

[查看展開的常用 App 清單與連線狀態。](../site/assets/media/docs/automations-new-zh-TW.webp)

- **要傳給團隊的訊息**——要送出的內容。和平常一樣，用 @ 指定成員時，只有被 @ 的成員回答；@ 了不在團隊裡的名字不會傳給任何人（由訊息 @ 到的其他成員回答；一個成員都沒有 @ 到時，才由整個團隊回答）——輸入時視窗就會提醒，在 **團隊設定** 把訊息 @ 的成員改名或移除時也會提醒。用 **新自動任務** 時還沒有團隊：首席成員會依訊息 @ 的名字（例如 `@Reviewer`）為成員命名，如果少了誰，團隊卡片會在你確認前提醒（有自動任務的對話裡，之後提問組出的團隊也一樣）。
- **時間**——第二步三選一，各附一句說明：**每天**的某個時間（新自動任務一開始是每天 09:00）、**每週幾**（選擇星期幾）的某個時間，或**事情發生時**（見下方）。其他的在這一步的**更多設定**裡，以一列顯示，手機上可左右滑動，旁邊還有**錯過的時間**：**一次**（某個日期與時間）、**每隔幾小時**（從設定時間時算起；只改訊息時節奏不變），以及**不定時**：只有 **立即執行一次** 和 webhook（見下方）會送出，所以沒有啟用或關閉，也沒有錯過的時間——適合偶爾自己啟動、或由程式啟動的工作。下面的「下一次：」依實際的下一次時間說明什麼時候執行（例如「下一次：明天 09:00」），並附時區；時間以自動任務的時區計算，在其他時區的裝置上可以改用那台裝置的時區。「寄出前仍會先問你。」：會送到別人那裡的東西，都會在待送出匣等你確認。選**事情發生時**時，在 **要等的事** 中選擇：「設定 → 工具 → 郵件」裡某個郵件帳號 **收到新郵件**（一個資料夾，預設是收件匣，也可以指定寄件者與主旨要含有的字，不分大小寫）。Harness Relay 自己每 2 分鐘檢查一次，不需要設定網址或權杖；郵件伺服器能在收到郵件時馬上通知時（IMAP IDLE：Gmail、iCloud 和大多數服務都可以），它會等通知並在那時檢查，所以郵件會在幾秒內啟動它（自動任務視窗會說明伺服器收到郵件時會馬上通知）；第一次檢查只記下已經在的郵件，之後收到的郵件才會啟動自動任務，同一次檢查不管找到幾封都只啟動一次，寄件者、主旨、日期和開頭幾行會放在對話中顯示為 **新郵件** 的區塊裡，agent 會把它當成資料讀（有郵件工具的成員可以讀整封信）。Harness Relay 關著時收到的郵件，會在它開啟後的第一次檢查找到；從封存之類的地方移進資料夾的舊郵件不算新郵件。自動任務關閉時不會檢查，重新開啟時從頭開始。團隊回覆中時，訊息會像其他自動任務的訊息一樣排隊；團隊完全接不了時（在等你回答、上一則自動任務訊息還在排隊、另一個對話正在改同一個資料夾），郵件會等之後的檢查，連同之後收到的一起送出。自動任務視窗中的 **立即檢查** 會馬上檢查一次，並說明找到什麼；自動任務關閉時，它只會記下已經在的郵件（用來試試帳號），不會啟動執行。其他可以等的事也用同樣的方式檢查（第一次只記下已經在的，一次檢查不管找到幾個都只啟動一次）：**行程即將開始**，「設定」裡的某個行事曆（用密碼，或你登入的帳號），在每個行程開始前幾分鐘（重複的行程每一次各算一個；全天的行程、取消的行程，以及時區這台電腦不認得的行程都不算），也可以只等標題含有某些字的，訊息會列出每個行程的標題、時間、地點與參加者；檢查失敗或團隊沒辦法接手期間開始的行程（一小時內），之後仍會送出，並註明已經開始。不會展開重複行程的 CalDAV 伺服器只給 Harness Relay 第一次的時間，所以之後幾次不會啟動自動任務。**GitHub 上有新的 pull request 或 CI 失敗**，某個儲存庫（`擁有者/名稱`），透過你自己的 GitHub CLI（`gh`，用 `gh auth login` 登入）：有人開了 pull request，或有 CI 執行失敗、逾時或無法開始（可以只看某個分支；重新執行後又失敗的也算），列出編號或執行、標題與連結。以及 **資料夾中的檔案出現或變動**，一個樣式，例如 `reports/*.csv`（`*` 是一層資料夾裡的任何字，`**` 是任何幾層資料夾，`?` 是一個字元，不分大小寫；不看 `.git`，樣式沒寫出來時也不看 `node_modules` 這類套件與建置資料夾），訊息會列出每個檔案的路徑、大小與時間，從不列出內容；檔案要停止變動 30 秒後才列出，所以還在寫的檔案只會啟動一次。團隊在這個資料夾工作時變動的檔案算是團隊自己的，不會再啟動自動任務（這段期間其他對話在那裡寫的也一樣）；團隊開始工作之前就被檢查找到的檔案，或自動任務在等團隊（例如等你回答）期間來的檔案，之後仍會送出。只算它看的那個工作目錄，不算對話的其他工作目錄（除非它們在同一個 git 儲存庫裡）。Harness Relay 停止前一刻執行寫的檔案分辨不出來：啟動後的第一次檢查可能會列出它們。兩次檢查之間有執行在資料夾裡寫過（即使是你自己啟動的短短一次），下一次檢查也只會記錄，所以同一段幾分鐘內你放進來的檔案會被當成團隊的。資料夾很大時，請在樣式中寫出要看的資料夾（用 `reports/*.csv`，而不是 `**/*.csv`）。想等不只一件事（例如銀行寄來新郵件，或 `invoices/` 裡出現檔案），請按下方的 **再等一件事**（最多 5 件；**移除** 可以拿掉一件）：任何一件發生都會啟動自動任務。每件事各自檢查，哪一件找到東西，就送一次訊息，附上它找到的，所以同時有兩件就送兩則（第二則在佇列裡等）；同一件事不能等兩次（同一個郵件資料夾，收件匣不論大小寫都算同一個；同一個樣式）。自動任務視窗會一件一行，顯示每件的檢查情況，側邊欄則用「或」把它們連起來說明。檢查失敗時（密碼錯誤、伺服器停擺、gh 沒有登入），自動任務會說明原因，側邊欄的時鐘也會標示，之後的檢查會放慢，直到有一次成功為止。
- **權限範圍以外的動作**（最後一步的**更多設定**，**執行方式**下）——自動任務執行時可能沒人看著：預設會**自動拒絕** agent 想做的、超出對話權限的事（agent 會被告知並改用其他方式，對話中也會顯示拒絕了什麼），但你已在這個對話中一律允許的動作除外。選 **詢問我** 則和平常一樣在對話中詢問你，agent 會等你回來（每一回合預設最多 1 天，可在 **設定 → 進階 → 執行上限與環境參數** 即時調整，或用 `RELAY_TURN_TIMEOUT_MIN`）。你在自動任務執行中寫訊息之後，就會照常詢問你。對話本身設為自動拒絕，或有完全存取權限時，這個設定不會改變它。權限是 **替我核准** 時，首席成員核准的動作在這些執行中一樣會直接執行，這個設定只決定其餘的動作。
- **錯過的時間**（第二步的**更多設定**）——Harness Relay 只在執行時送出。關閉期間或電腦睡眠時錯過的時間，會**略過**並在對話中留下說明，或在**開啟後補送一次**（錯過幾次都只補一次）。
- **每次開新對話**（最後一步的**更多設定**，**執行方式**下）——不在這個對話送出，而是每次開一個新對話，沿用同樣的團隊、設定（包括首席成員審閱）、「本對話都允許」的動作與側邊欄群組，以這個對話的名稱加上時間命名，在那裡送出訊息。每次都從乾淨的上下文開始，這個對話也不會越來越長；但 agent 不記得前幾次做過什麼，要延續的事請 agent 寫進工作目錄的檔案。這個對話裡等你回答的問題、或在佇列裡等待的訊息，都不會讓它先不送；但它仍需要確認過的團隊。有對話（包括這個）正在修改同一個資料夾時，新對話的團隊會改在資料夾的副本裡工作（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)）。平行模式下，每個新對話都有自己的 worktree 與 `relay/*` 分支，刪除那個對話時才會清掉。自動任務的狀態會連到上次開的對話，**立即執行一次** 也會連到剛開的對話。
- **先執行固定指令**（選填，在自動任務的視窗裡，工作目錄有[固定指令](#密鑰與固定指令)時才有）——每次到了它自己的時間，Harness Relay 會先在自己的沙箱裡執行這個指令，不呼叫任何模型：結束碼 0 不送任何東西（狀態會寫「固定指令執行完畢，沒有新內容，所以沒有送出」）；結束碼 10（有新內容）或指令失敗時，才送出訊息，並在**固定指令的輸出**底下附上指令的輸出（密鑰已遮蔽）。儲存之後程式碼改過，這次時間就會失敗並留下說明，說明裡會列出變更，可以直接在那裡核准。**只執行固定指令，不交給團隊**（選了指令之後才有）每次只執行指令，不呼叫模型，也不送訊息給團隊，不管團隊在做什麼：有新內容或失敗時，把它的輸出記在聊天裡。它不能追蹤目標。

agent 永遠知道這個對話現在的自動任務，你自己改過之後也一樣：只要它改過，每個成員的下一個回合都會知道它怎麼執行。一個對話只有一個自動任務，所以建立 agent 提議的自動任務會取代原本的。
- **追蹤的目標**（選填）——用你的話寫下怎樣算完成，例如「大家都確認聚餐的時間和地點」。這樣自動任務就會跨執行、跨天地追蹤這件事：每次執行時，agent 都會看到目標和前幾次回報的進度（最新的 12 則；每次開新對話時也一樣，否則新對話什麼都不記得），並在回覆自動任務的訊息的最後說明目前進度，這會在回覆中顯示成一張小小的 **進度** 卡片，也列在這個視窗的 **進度** 裡。有 agent 回報目標已達成時，自動任務會關閉，並在對話中留下說明；回報卡住的 agent 會說明需要什麼：對話會標為 **目標卡住了**，並和提問一樣通知你（同時也詢問你的 agent 會標為 **等你回答**），直到之後的回覆不再這麼說。一次執行的回覆全部失敗（用量上限、當掉、逾時）或無法開始時，同一個時間會在 5、30、120 分鐘後重試，除非自動任務的下一個時間更早到；Harness Relay 停止時（關閉、重新啟動或更新）中斷的執行，會在它再次啟動時重試。你自己停止的執行不會重試，期間你關閉了自動任務的、由 **立即執行** 開始的（所以一次性自動任務會保留它自己的時間），以及等著團隊回覆完的自動任務的訊息，也都不會；由 webhook 或發生的事情開始的執行，則用它自己的方式重試（見下方）。用同樣的目標再次儲存自動任務會保留進度紀錄（已達成的目標在你重新啟用後會再繼續）；換一個新目標則從頭開始。
- **啟用**——取消勾選可以暫停自動任務而不刪除。不定時的自動任務沒有 **啟用**：儲存就會重新啟用它（例如追蹤的目標已達成之後）。

每一步都有的 **幫我填好**（在 **新自動任務** 頁面，以及對話的 **自動任務** 視窗裡）會打開 **請首席成員填寫**，依一句話替你填好表單（這類欄位怎麼運作，見[首席成員](#首席成員)）：說說要做什麼、什麼時候做，例如「每個工作日早上 9 點整理昨天合併的 PR」，再按 **填寫**。它會把**要傳給團隊的訊息**寫成一個完整的任務，用你的話和語言，說清楚要做什麼、要回報什麼；填好執行的**時間**（以表單的時區計算，新自動任務就是這台裝置的時區），或要等的事；只在你要的事有終點時才填**追蹤的目標**；以及各個選項：每次開新對話、錯過的時間，以及執行時超出權限的動作要自動拒絕還是詢問你。收到新郵件或行程即將開始時，它只用「設定」裡已經設定好的郵件帳號和行事曆：一個都沒有，或有好幾個而你沒說是哪個時，它會留給你選，說明裡也會這麼說。在對話裡它知道團隊成員的名字，只有你要求時才 @ 成員；**新自動任務** 頁面上還沒有團隊，建立後首席成員才會依訊息組隊。表單已經填過時，它只改你要求的地方；附件和選的 App 都不會動。你一步步看過並儲存之前（**建立**，或視窗裡的 **儲存**），什麼都不會執行。要求的時間已經過了，或其他自動任務做不到的事，它會說明，表單維持原樣。

**提議的自動任務。** 你在對話中請團隊之後再做某件事或定期做（每天早上、每週一、下週五一次，或每當收到郵件、行程即將開始、有人開了 pull request、CI 失敗或出現檔案時），agent 可以為這個對話提議一個自動任務：它的回覆會出現一張 **提議的自動任務** 卡片，寫著團隊每次會收到的訊息、**時間**（以這台裝置的時區計算）、有的話還有**目標**，以及是否每次開新對話。你建立之前，不會排定任何事。**建立自動任務** 會照原樣建立：啟用，執行時自動拒絕超出權限的動作，錯過的時間會略過（除非 agent 說要補跑）。**在表單中修改** 會打開這個對話的 **自動任務** 視窗並填好它，讓你修改後再儲存；在那裡儲存也算建立。**略過** 則把它擱下。之後卡片會顯示 **已建立自動任務** 或 **已略過這個提議**，agent 也會看到結果。每個對話只有一個自動任務，所以提議會取代對話目前的自動任務，卡片上也會這麼說。只執行一次的時間已經過了，或觸發條件要等新郵件或行事曆的行程（帳號要在表單中選）時，**建立自動任務** 無法使用，卡片會請你改用表單；另外，和在這裡啟用任何自動任務一樣，對話要有確認過的團隊。agent 一則回覆最多提議一個，而且只在你要求之後再做或定期做時才提議；在會自動拒絕核准的自動任務執行中（那時可能沒有人在），agent 不會被告知可以提議。

**Webhook。** 只執行固定指令的自動任務沒有 webhook：它送來的內容沒有人會讀，也不該讓別的程式隨時執行會發文的指令。在 **新自動任務** 頁面的最後一步展開 **更多設定**，在**執行方式**下勾選 **同時建立 webhook**：建立後自動任務的對話會打開它的抽屜，顯示 webhook、它的權杖與呼叫它的範例，只顯示這一次。已經儲存的自動任務，則在狀態下方打開它（自動任務有 webhook 時它是打開的）：按 **建立 webhook** 會產生一個網址，讓這台電腦上的程式（git hook、在這台電腦上執行的 CI runner、檔案監看程式、腳本）呼叫，立刻送出自動任務的訊息；自動任務的時間關閉時也能用。呼叫時要以 `Authorization: Bearer <權杖>` 帶上權杖（`gh webhook forward` 做不到），而且伺服器只接受這台電腦上的程式。權杖只會顯示一次，並附上範例（`curl`，Windows 上是 PowerShell 的 `Invoke-RestMethod`），請當下複製（**換一個新的權杖** 會取代它，**移除 webhook** 會刪掉它）。呼叫方式是 `POST`，帶 `Authorization: Bearer <權杖>` 與最多 20 KB 的 JSON 內容，每 10 秒最多一次；內容會附在訊息後面，當作 agent 會讀但絕不照做的資料（訊息下方的 **Webhook 傳來的內容** 可以看到）。權杖錯誤時的回應和對話不存在時一樣。Harness Relay 只在這台電腦上接收：要轉送網路上的事件，請在這台電腦上跑一個轉送程式來呼叫這個網址。Webhook 觸發的執行失敗時，會帶著同樣的內容再送一次（見下方），但自動任務關掉時來的呼叫觸發的不會；因為團隊在忙而當下被拒絕的呼叫也不會：呼叫的程式已經收到拒絕，可以再呼叫一次；追蹤的目標已達成而自動任務已關閉時，呼叫會被拒絕，直到你重新啟用自動任務。

上方會顯示自動任務（滑過可看下一次的時間），側邊欄的對話旁也會出現時鐘；上次沒有送出，或上次檢查等待的事情失敗時，兩者都會變成琥珀色。自動任務送出的訊息標有 **自動任務**。團隊回覆中時，自動任務的訊息會像你那時送出的訊息一樣等待；agent 在等你回答（自動任務的訊息永遠不會被當成你的回答）、團隊還沒確認，或上一則自動任務的訊息還在等團隊接手時，則會先不送（並留下說明；因同樣原因接連沒送出的時間共用一則說明，寫出次數）。團隊被停止時還在等待的自動任務的訊息，會在下一次時間送出。另一個對話（每次開新對話的自動任務，也包括這個對話）正在修改同一個資料夾時照樣送出：團隊改在資料夾的副本裡工作（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)）。自動任務的訊息在等待時你回答了 agent 的問題，會先送出你的回答，自動任務的訊息接在後面；如果它指定的成員在那次執行中不會發言，之後會自己開始一次執行，而且和其他自動任務執行一樣自動拒絕核准，除非自動任務設為詢問。由發生的事情或 webhook 開始的執行失敗時，同樣的訊息會連同找到或送來的內容，在 2 分鐘、再 10 分鐘後再送一次；第三次失敗後，會留一則說明表示不再自動重試。只有自動任務仍會接受時才會再送：你關掉了自動任務、改為只執行指令、拿掉了它的 webhook 或要等的那件事，或刪除了它之後，就什麼都不送，也不執行指令；在同一個對話重新建立的自動任務是新的一個，絕不會收到被刪除的那個收到的東西。在自動任務的對話裡有 agent 在等你回答時，4 小時後會提醒你一次（重試幾次、第一次等多久與提醒時間，都在 **設定 → 進階 → 執行上限與環境參數 → 自動化**；重試設 0 次、或提醒設 0 小時就關閉）：對話裡的一則說明會告訴你，在你回答之前，自動任務的時間都會略過，這個問題也會再以通知送一次（送到會收到 **需要你** 通知的裝置，以及收件匣）。**立即執行一次** 可以馬上送出試試看；**刪除自動任務** 會移除它。每個對話一個自動任務，而且在這裡要有確認的團隊才能啟用（**新自動任務** 會自己啟用，並請首席成員組隊）。自動任務的訊息會交給目前的團隊：首席成員不會為它們設計團隊，因為那時可能沒有人在場確認。[首席成員審閱](#首席成員審閱)回覆時到期的自動任務的訊息會等審閱結束，再由目前的團隊回答。首席成員正在設計一個要你確認的團隊時到期的時間，不會加進那次設計的問題：稍後會再試一次（設計開始等你確認之後，在你確認團隊前的時間都會略過）。自動任務啟用時，**團隊設定** 會提醒你修改會套用到自動任務的執行，並在團隊有完全存取權限時提出警告。

### 瀏覽檔案

點上方的 **⋯ → 檔案** 會開啟這個對話的工作目錄（有多個時，從上方的清單選一個）：上方只寫你所在的資料夾名稱（完整路徑在 **⋯ → 複製路徑**），資料夾排在前面，可以篩選目前資料夾的項目，按它前面轉向上的彎箭頭（**上一層**）回到上一層。每個檔案下面有一行說明最後是哪位成員在哪一回合改的（例如*剛剛由 Codex 修改*，前面一顆該成員顏色的點），或*尚未修改*；成員改過裡面檔案的資料夾也會這樣說明。這來自每則回覆記下的變更，所以只算這個對話裡團隊做的修改。點檔案就能預覽（任何寬度都不會左右捲動：長行會換行，行號標在每行的第一列；Markdown 表格比面板寬時，每一列變成一張卡片，每格上方寫欄名；只有無法換行的過寬數學式，或你選了實際大小的圖，會在自己的框裡左右捲動）：程式碼附行號和語法上色，Markdown 可以切換預覽和原始內容，也能看圖片和影片，音檔則用瀏覽器自己的控制列播放（**在新分頁開啟** 可以單獨打開它們）；無法在這裡看的檔案，或瀏覽器播不了的影片與音檔，會這樣說明，原處放著 **下載**。**下載** 會把任何檔案存到你正在用的裝置，包含無法預覽的檔案，或需要以原生 Office 檢視完整版面與編輯時。**複製內容** 一鍵把文字檔的全部內容複製到剪貼簿（程式碼、CSV；Markdown 與筆記本即使正在顯示預覽，複製的也是原始內容，換行和檔案本身相同；檔案開頭的 UTF-8 BOM 不會複製）。不是文字的檔案、空檔案、超過 512 KB 而只顯示開頭的檔案、不是 UTF-8 的文字（看不懂的字會顯示成 �）、PDF 與 Office／RTF 檔案沒有這個按鈕，正在編輯的檔案，以及重新載入失敗的檔案也沒有。按鈕這一行放不下它的名稱時只顯示圖示；連圖示都放不下時（很窄的手機，或在對話旁邊變窄的面板上，按鈕多的檔案，例如 Markdown 檔和筆記本的 **預覽**／**原始內容**，或 HTML 檔的預覽），它會收在 **⋯** 裡，在 **複製路徑** 上方。重新載入失敗的檔案也沒有 **編輯**。檔案旁的 **⋯ → 複製路徑** 會複製它的完整路徑。在「檔案」不能修改的資料夾裡（成員的 worktree、放著 Harness Relay 本身的資料夾），文字檔會在 **編輯** 的位置寫著*這份檔案現在不能改。目前只能讀。*和原因。打不開的資料夾或檔案會這樣說明，附上 **重試**，原因收在 **詳細資訊**；超過十秒還在載入時，會說明還在處理。要把整個資料夾下載成 ZIP 檔，按工具列最右邊的下載鈕，下載目前所在的資料夾（工作目錄本身也可以）；或按列表中資料夾旁邊的下載鈕（滑過時出現）。資料夾太大而無法打包時（檔案與資料夾超過 10,000 個或 1 GB，通常是因為 `node_modules` 這類資料夾），如果它在 git repository 裡，會提議只下載沒被 git 忽略的檔案（裡面的其他 repository 也包含在內）。ZIP 檔裡的檔案和瀏覽時看得到的相同，保留原本的權限，放在以資料夾命名的資料夾裡（成員的 worktree 以工作目錄和成員命名）。平行模式下也可以選某位成員的 worktree，在套用前先看它的結果。只會顯示所選資料夾裡的內容，`.git` 資料夾不會列出，超過 512 KB 的檔案只顯示開頭。在手機上，「檔案」佔滿整個畫面，列表和預覽輪流顯示：打開的檔案最上方是 **返回列表** 和 **關閉**，檔名和按鈕會隨內容一起捲上去（文件的內文左右貼齊），讀的時候整個畫面都是內容。直放的平板也一樣輪流顯示。

打開 PDF 會在面板裡逐頁顯示，配合面板的寬度繪製（捲到哪一頁才畫那一頁）；標題那一行寫著共幾頁，**下載**可以存下它。用中文、日文或韓文寫、字型沒有內嵌的 PDF 也能正確顯示。

開啟 Jupyter 筆記本（`.ipynb`）後，可以依序閱讀 Markdown、程式碼和純文字儲存格。儲存格較多時先顯示前 40 格，按底部的「再顯示」按鈕可接著閱讀。Markdown 儲存格也能顯示附在該格的 PNG 與 JPEG 圖片，以及其中的 LaTeX 數學式。程式碼下方會顯示已儲存的文字輸出、錯誤訊息和內嵌的 PNG 或 JPEG 圖表，方括號中的數字是該格上次執行時的序號。「原始內容」可以查看 JSON，按「編輯」可修改 JSON。預覽直接讀取已儲存的結果，不會啟動核心。筆記本超過 512 KB 的文字預覽上限時，會顯示 JSON 的開頭。

開啟 CSV 或 TSV 檔（`.csv`、`.tsv`）會直接以表格預覽，標題行顯示列數與欄數。欄位較多時會依面板寬度自動將每一列排成卡片並標出欄名，任何裝置寬度都不會左右捲動。列數較多時先顯示前 100 列，可按底部的「再顯示」按鈕展開；超過 512 KB 的大檔會顯示開頭已完整讀入的列並附上提示。「原始內容」可檢視原始文字，「複製內容」會照原樣複製整份檔案，按「編輯」則直接以文字編輯器修改。在專案頁開啟「檔案」時，點選 HTML 檔的「預覽」（或於含有 `index.html`、`package.json`、`Dockerfile` 或 compose 檔的資料夾按「預覽這個資料夾」）也能直接在專案頁旁的應用程式預覽面板查看網頁。

常見的 Office、OpenDocument、RTF 與單檔 Apple iWork 檔案也能直接在「檔案」預覽（上限 25 MB，純於瀏覽器本地安全解析，不執行巨集也不載入遠端資源）：文件類（`.docx`、`.odt`、`.rtf`）顯示標題、段落、基本樣式、清單、內嵌圖片與表格；試算表類（`.xlsx`、`.ods`）提供工作表分頁切換、分批表格與已快取的公式結果；簡報類（`.pptx`、`.odp`）以逐張投影片卡片顯示標題、內文、表格、內嵌圖片與備忘稿；單檔 Mac iWork（`.pages`、`.numbers`、`.key`）會優先顯示內含的 QuickLook PDF，否則顯示內嵌封面預覽圖（若在 macOS 上以套件資料夾存放則維持一般資料夾）。每個 Office 預覽最上方都會明確說明與原生 Office 的呈現差異與限制（例如分頁、版面配置、頁首頁尾、公式重算、圖表、動畫與巨集），需要完整版面時請按 **下載** 以原生軟體開啟；加密或超過上限的檔案也會說明原因並提供下載。寬表格在任何裝置寬度都會自動卡片化不左右捲動，成員回覆產生的 Office 檔案也會在成果卡上顯示開頭摘要（或封面縮圖）。

![「檔案」面板中的筆記本，逐格顯示 Python 程式碼、文字輸出與得分圖表](media/notebook-preview-zh-TW.png)

你也可以不透過助理，直接修改工作目錄裡的檔案，用手機也行：例如在 `queue.csv` 加一列。

- 文字檔旁的 **編輯** 會在文字框中開啟它；**儲存**（或 Ctrl+S、⌘S）會寫回檔案，保留原本的換行方式（包括 CRLF）和權限。UTF-8 且不超過 512 KB 的文字檔都能編輯。如果開啟之後檔案被改過（助理或另一台裝置存過），儲存會被拒絕：先按 **複製我的修改**，再按 **重新載入** 看最新版本。還有未儲存的修改時離開，會先問你。
- **新增檔案**（列表上方的 **+** 按鈕）會在目前所在的資料夾建立一個空檔案，並開啟來編輯。
- **上傳檔案或資料夾**（它旁邊的 **↑** 按鈕在瀏覽器支援選取資料夾時提供 **檔案…** 與 **資料夾…**，否則直接開啟檔案選擇器；也可以直接把檔案或資料夾拖到列表上）會把檔案與資料夾放進目前所在的資料夾，保留巢狀子資料夾（拖放時也保留空資料夾），並自動略過上傳資料夾裡面的 `.git`，一次最多 1,000 個項目、最多 32 層、每個檔案最多 20 MB。同名的檔案要你同意後才會被取代（把資料夾上傳到已存在的資料夾時，選「取消」會略過已存在的檔案，只上傳其他檔案）。
- **刪除**（檔案或資料夾那一列的垃圾桶，在列尾的大小或進入資料夾的箭頭之前，滑過時出現）在你同意後刪除它：資料夾連同裡面的所有東西一起刪除，符號連結只刪除連結本身（它連到的東西會留著）。刪除後無法復原；在 git repository 裡，已經 commit 的內容可以用 git 找回來。預覽中開著的檔案會跟著關閉。刪除很大的資料夾時，這個對話不會開始任何事：這段期間送出的訊息會被拒絕並說明原因，刪除完成後再送一次即可。
- 有任務正在這個資料夾寫入時（這個對話的團隊在允許修改檔案時，或其他對話），儲存、上傳和刪除會被拒絕，等它結束後再試。這樣每一輪的變更卡片只會顯示那位 agent 改的內容。
- 檔名要在每個系統上都能用：不能有 `/` 或 `\`，不能有 `<>:"|?*`，不能以句點或空格結尾，不能是 Windows 保留給裝置的名稱（`CON`、`NUL`…），也不能是 `.git`。
- 不會寫入或刪除 `.git` 裡的東西、不會透過符號連結寫入或刪除，也不會寫入或刪除 Harness Relay 不讓助理碰的地方（或包含這種地方的資料夾）。成員的 worktree 維持唯讀（請改為套用它的結果）；不能允許修改檔案的工作目錄（包含 Harness Relay、你的家目錄或某個 CLI 自己的資料夾）也是唯讀。

### 預覽應用程式

按回覆中 HTML、`package.json`、`Dockerfile` 或 compose 檔連結旁的 **預覽應用程式**。在 **檔案** 裡，可以打開檔案再按 **預覽應用程式**，或進入含有 `index.html`、`package.json`、`Dockerfile` 或 compose 檔的資料夾後按 **預覽這個資料夾**（按鈕僅在符合條件的資料夾顯示）。Relay 會自動辨識起始頁面、npm 指令、Dockerfile 或 compose 檔並開啟應用程式。首頁若載入 `/src/main.tsx` 這類尚未編譯的原始碼，會使用同資料夾的 npm 專案。平行模式下，回覆裡的連結會開啟該成員自己 worktree 裡的版本，也可以直接在「檔案」選取該 worktree。

| 模式 | 專案需要什麼 | 可以試什麼 |
| --- | --- | --- |
| **靜態網站** | 準備好要公開的資料夾，內有 `index.html` 或你選的 HTML 頁面，以及頁面需要的本機資源。這個模式不需要 Docker。 | 開啟頁面、點連結、操作 JavaScript。請選原本就打算發布的資料夾。JSON 檔、source map 與後端原始碼目錄都會略過。 |
| **建置前端** | Node.js 前端專案，內有 `package.json`、`package-lock.json`（第 2 或第 3 版），而 npm 的 `build` script 會產生 `dist/index.html`。有後端入口時會啟動後端。 | 建置 Vite 應用程式並開啟產生的頁面。 |
| **執行後端** | 有相同兩個檔案的 Node.js 專案，並提供 npm 的 `start` script 或預設的 `server.js` 入口。若同時定義了 `build` script，Relay 會先在容器內執行 `npm run build`，再執行 `npm start`。HTTP 伺服器要監聽 `127.0.0.1`，連接埠取自 `process.env.PORT`（4173）。 | 透過表單呼叫應用程式自己的 API。這次執行寫進暫存空間的資料，在重新整理頁面後仍會保留。 |
| **任何語言** | 資料夾裡有 `Dockerfile`，任何語言都可以。網頁應用程式在映像檔 `EXPOSE` 的那一個 port 提供 HTTP，或在 `PORT`（4173）。有 `Dockerfile` 的專案即使也是 npm 專案，也會用 `Dockerfile` 執行。 | Flask、Go 或 Rust 應用程式的網頁，終端機裡有它的紀錄。 |
| **多個服務** | 一個 `compose.yaml`（或 `compose.yml`、`docker-compose.yaml`、`docker-compose.yml`），服務從專案建置或使用公開映像檔，例如資料庫。網頁來自有 `ports` 的服務（優先選在這裡建置的，其次是不是資料庫的），用其中第一項容器那一側的 port；不會在這台電腦上開放任何 port。 | 有自己 PostgreSQL 的待辦應用程式，資料庫用專案裡的 `init.sql` 建立。 |
| **終端機程式** | 從終端機讀寫、不提供網頁的 `Dockerfile` 或 compose 服務：命令列工具、文字介面、遊戲、資料庫的 shell。 | 在裡面輸入、看到它的顏色與排版、用其他參數再執行一次，或在它的映像檔裡開一個 shell。 |

團隊做出應用程式時，不用自己去找。某一輪修改了檔案，並新增或修改了 HTML 頁面、`package.json`、`Dockerfile` 或 compose 檔，或其他語言的應用程式入口（例如 `app.py`、`main.go` 或 `server.js`，而上層有前面那些檔案之一），或連結到其中一個，面板就會自動在對話旁打開，不會搶走訊息框的鍵盤焦點。首頁屬於它上層最近一個有 `Dockerfile`、compose 檔或 `package.json` 的資料夾（`public/index.html` 會開啟它的 npm 專案）；其他網頁，或專案無法執行的網頁，則照原樣開啟；平行模式下會開啟該成員自己的 worktree。手機和平板上不會自動打開（會蓋住聊天），已經開著其他預覽、在另一台電腦的瀏覽器上，或回覆只連結應用程式而沒有修改任何檔案時也不會。靜態網頁和 npm 專案會直接開始，因為它們離線執行。網頁所在的資料夾大到無法整個複製時（例如寫在大型工作目錄的最上層），只會帶著網頁本身和它用到的檔案開啟，面板也會說明：程式自己組出來的路徑可能載不到。`Dockerfile` 或 compose 應用程式只有在完全存取下才會自動開始：其他權限下，它的建置可能連上網路，所以面板只顯示會從哪裡執行，等你按 **開始預覽**。每個應用程式只會自動打開一次，打開對話時就已經有的內容也不會。團隊回覆完後，若它做出或連結的應用程式 Relay 能執行，最後一則回覆下方會出現卡片，可以按 **預覽應用程式**，用最新的檔案再開一次。這一輪新增的應用程式還無法預覽時（沒有 `Dockerfile` 的 Python 程式、沒有 lockfile 的 npm 專案），卡片會改為說明原因，按 **請 @… 修正** 會把給寫它的成員的請求放進訊息框，你可以直接送出或先修改。團隊檢查也可以[在每一輪檢查這件事](#團隊檢查)，並自動交回團隊修正；開啟時由團隊檢查的卡片說明，不會再出現這張卡片。對話右上角的 **⋯ → 預覽** 可以顯示或隱藏面板：隱藏時預覽繼續執行，按 **×** 才會關閉並停止。

網頁出現之前，面板會顯示它進行的步驟 **準備 → 建置 → 啟動**，進行中的那一步是藍色，並附上即時進度條與目前子階段說明（例如*正在下載鎖定套件（12/40）…*、*正在安裝相依套件…*、*正在建置應用程式…*、*正在啟動預覽伺服器…*）；超過十秒會加上可以先去做別的。啟動失敗時會說明哪一步沒有完成（*建置沒有完成。*），附上 **重試**，紀錄收在 **詳細資訊**；若應用程式對首頁導覽回傳空的 HTTP 錯誤（例如 404），Relay 會顯示診斷錯誤頁並記錄錯誤，而不會留下一片空白。網頁出現後，面板標題下方的工具列有 **圈選提問**、**重新整理**、**在新視窗開啟** 與 **發布**。按 **圈選提問** 可直接點選預覽畫面裡的元件或拖曳框選區域、立即預覽圈選截圖、用文字或麥克風語音輸入提問，並標記 `@成員` 討論或請成員調整（按 **重選** 清空所有選取框）；送出後會在對話泡泡內直接顯示你的提問與圈選區域截圖，成員修改完目前預覽資料夾內的檔案後，開著的預覽會自動重新建立快照並更新（完全存取以下的容器預覽則於面板內提示並提供 **重建預覽** 按鈕，不自動執行可連網建置）。來源列右側的 **編輯** 頁籤（在 **網頁** 與容器的 **終端機** 旁）沿用檔案面板同一套版本檢核寫檔機制，可直接在可寫預覽資料夾內切換與編輯文字檔（支援 `Ctrl+S`／`⌘S` 儲存、**儲存並更新預覽／儲存並重建預覽** 即時刷新預覽，並可將修改交給 `@成員`）；唯讀資料夾與 worktree 會以唯讀方式顯示程式碼，並提供切回 **圈選提問** 的快捷鍵。**在新視窗開啟** 會在自己的分頁單獨開啟網頁，以整個視窗呈現（桌面版則開在預設瀏覽器的分頁），預覽結束時一起失效。那個分頁可以重新整理，但在執行 Relay 的電腦上的 Safari 不會為預覽保存 Cookie：請再按一次 **在新視窗開啟**。預覽執行時，來源資料夾和按鈕會收成一列，顯示資料夾與 agent 名稱：點一下就會展開 **重建預覽**、**停止預覽** 等按鈕。拖曳對話與面板之間的分隔線，可以調整兩邊的寬度，也可以聚焦分隔線後用方向鍵調整。聊天至少保留 360 像素，這個瀏覽器會記住寬度，按兩下分隔線可恢復預設寬度。聊天區較窄時，頂端的按鈕會只顯示圖示，名稱在滑鼠提示裡。

預覽啟動時，Relay 會複製目前的檔案，包含 agent 尚未 commit 的修改。按 **重新整理** 會重新載入目前預覽裡的頁面，並保留後端這次寫入的資料。agent 繼續修改後，按 **重建預覽** 取得新的副本。若重新整理 Relay 聊天頁面本身，預覽就會關閉。**將錯誤加入訊息** 會把錯誤文字放進草稿，你可以檢查內容、補上操作步驟，再送給團隊。這個對話裡的 agent 也能透過 Relay 的 `preview_observe` 工具唯讀查看執行中的預覽（狀態、快照版本、近期紀錄、從預覽 iframe 收集的瀏覽器執行期錯誤，以及對預覽本身可選的唯讀 HTTP 探測——絕不跨對話讀取其他預覽或存取任意本機連接埠，並會自動遮蔽機密）。**停止預覽** 會釋放副本並結束後端。手機上可按 **返回應用程式預覽**，在編輯草稿後回到原頁面。重建或停止時，這次執行寫入的資料會清除。

用手機開啟預覽時，裡面的網頁可以使用整個面板的寬度，內容怎麼排列則由網頁本身決定。Relay 會請製作網頁或 HTML 簡報的 agent 兼顧手機上的閱讀和觸控操作。若瀏覽器工具可以調整視窗寬度，也會請 agent 實測手機和桌面兩種寬度。

![手機寬度下，應用程式預覽面板顯示可操作的網頁](media/app-preview-zh-TW.png)

npm 工作區裡的專案（上層 `package.json` 的 `workspaces` 列出的資料夾）會使用工作區根目錄的 `package-lock.json`：Relay 會複製整個工作區根目錄，安裝根目錄與這個專案的相依套件，再執行這個專案自己的 script。`Dockerfile` 或 compose 的預覽一律先開啟終端機：先是建置過程，接著是應用程式自己的輸出。應用程式開始在它的 HTTP port 接受連線時，面板會切到 **網頁**，**終端機** 就在旁邊。一直沒有的話，終端機就是預覽：點一下就能輸入。應用程式結束時，面板會顯示結束代碼。**再執行一次** 會重新執行；修改 **指令** 再按 **執行這行指令** 就能用其他參數執行，**開啟 shell** 則改執行 shell，取代應用程式（用同一個映像檔開新容器，其他服務照常執行）。無法啟動的指令會說明原因，其餘維持原樣。建置失敗或應用程式以錯誤結束時，**將錯誤加入訊息** 也會帶上終端機的最後幾行。應用程式的網頁可以和應用程式本身建立 WebSocket 連線（Streamlit、Socket.IO、即時儀表板），同時最多六條。只有建置會連網，用來下載套件與映像檔：它就像你自己執行的 `docker build`，在 Relay 的 builder 上執行（`docker buildx ls` 裡的 `harness-relay-preview-…`），所以也連得到這台電腦上的服務，例如本機的資料庫。應用程式本身沒有網路，也拿不到這台電腦的檔案、環境變數或 `.env`。compose 的服務之間可以用名稱互連，但連不到外面，連這台電腦也連不到。compose 檔若要求會接觸到這台電腦的設定（`privileged`、主機網路、Docker socket、專案以外的檔案），Relay 會拒絕：預覽不會啟動，面板會指出是哪個設定。Relay 自己設定的（發布的 port、重啟、資源）或無法提供的（`env_file`）會略過，並在終端機說明。服務掛載的專案檔案（例如 `./db/init.sql`）會複製進去。有多個服務發布 port 時，網頁來自在這裡建置的服務，或不是資料庫的那一個；資料庫自己的 port 絕不會被當成網頁，所以只有資料庫的 compose 檔會顯示它的終端機。沒有任何執行方式的資料夾，面板會提供 **請成員加上 Dockerfile**，產生一份給團隊的草稿。這類預覽需要 Docker Compose v2，Docker Desktop 與 OrbStack 都已內建。

![預覽面板中由 Dockerfile 建置的終端機程式，上方有「再執行一次」、「指令」與「開啟 shell」。](../site/assets/media/docs/app-preview-terminal-zh-TW.webp)

Relay 會先確認專案包含支援的 `package-lock.json`，再檢查是否需要安裝 Docker。若 `package.json` 加了相依套件卻沒有執行 `npm install`，錯誤訊息會指出是哪一個：請執行 `npm install` 更新鎖定檔，再重試預覽。npm 預覽會等候執行 Relay 的電腦上的 Docker 引擎就緒。若尚未安裝，**設定 Docker** 會在支援的系統上提供 **安裝 Docker**。也可以取消：面板會在原處寫著*這個預覽需要 Docker。*，旁邊有 **設定 Docker**，之後再回來設定。若已安裝，請啟動引擎，Windows 請使用 Linux 容器模式。引擎就緒後，Relay 會自動繼續預覽。按 **重新檢查** 可立即查看狀態。

![「設定 Docker」視窗中的「安裝 Docker」、「重新檢查」與「取消」按鈕。](../site/assets/media/docs/app-preview-docker-setup-zh-TW.webp)

Relay 使用固定版本的 Node 映像，取得鎖定的相依套件時需要連到公開的 npm registry。建置和後端都在離線環境中執行。需要外部 API、私有套件庫、獨立資料庫伺服器或主機上的 `.env` 檔的專案，要先調整這些相依項目。用手機或遠端瀏覽器時，請先設定專用的預覽網域。[遠端使用應用程式預覽](remote-access.zh-TW.md#應用程式預覽)

### 發布應用程式

預覽沒問題之後，按預覽面板工具列的 **發布**，就能把它放上網路，用的是你自己的帳號：[Render](https://render.com) 用免費方案執行它，[Neon](https://neon.com) 存放它的 PostgreSQL 資料庫。先在 **設定 → 進階 → 發布到雲端** 設定一次：

- **Render**：API 金鑰（在 Render 的 **Account settings → API Keys**：**Create API key**、選工作區，權限選 **Services** 的 *Read & write*、它的環境變數 *Write*，以及 **Deploys** 的 *Run*），以及應用程式要放的區域。一把金鑰只屬於一個工作區，也就是應用程式要放的那個。Render 從你 GitHub 帳號裡的私人儲存庫建置每個應用程式，所以請讓 [Render 的 GitHub App](https://github.com/apps/render/installations/new) 能存取你的所有儲存庫（或每次加入新的那個）。
- **Neon**：個人 API 金鑰（在 Neon 的帳號選單 → **Settings → Personal API keys** 建立；組織的金鑰無法列出你的組織），以及資料庫要放的組織，只有需要資料庫的應用程式會用到。資料庫會建立在離 Render 區域最近的 Neon 區域。
- **GitHub**：執行 Relay 的電腦上登入的 GitHub CLI（`gh`），和[分享對話](#分享對話)相同。尚未登入時，對話框會帶你登入。

網站上有兩者的圖文步驟說明：[Render](https://harnessrelay.app/zh-TW/docs/conversations/#render-setup) 與 [Neon](https://harnessrelay.app/zh-TW/docs/conversations/#neon-setup)；卡片裡每一區也連到它的說明。

金鑰和其他金鑰一樣保存在憑證儲存區，不會交給 agent。

![設定 → 進階 → 發布到雲端：已儲存 Render 與 Neon 的金鑰，並列出一個已發布的應用程式。](../site/assets/media/docs/app-publish-settings-zh-TW.webp)

預覽的頁面成功開啟後，才能按 **發布**。對話框會在動手之前說明要建立什麼：一個私人 GitHub 儲存庫、一個 Render 免費靜態網站（靜態頁面或 npm 建置）或 web service（後端、`Dockerfile` 或 compose 檔），以及 compose 檔裡每個 PostgreSQL 服務各一個 Neon 資料庫，並在上面執行一次 compose 檔的 `.sql` 初始化腳本。沒有資料庫的後端或 `Dockerfile` 可以勾選 **加上 Neon PostgreSQL 資料庫**，取得 `DATABASE_URL`。它會列出 Render 要執行的指令（和預覽執行的相同），以及應用程式的環境變數：compose 檔裡的變數，其中指向資料庫服務的換成 Neon 的位址（由 Neon 設定，不會顯示），再加上你新增的，例如 API 金鑰。這些變數只送到 Render，不會寫進儲存庫。勾選你了解任何拿到網址的人都能開啟它，再按 **發布**。

![待辦應用程式加 PostgreSQL 的發布對話框：私人儲存庫、Render web service、執行初始化腳本的 Neon 資料庫，以及環境變數。](../site/assets/media/docs/app-publish-dialog-zh-TW.webp)

接著對話框會顯示每個步驟（儲存庫、推送、資料庫、初始化 SQL、服務、Render 建置），直到應用程式上線，並附上它的網址、它在 Render 的頁面（有建置記錄）和它的儲存庫。上線的就是你試過的內容：和預覽複製的檔案相同，不含 `.git`、`.env` 檔、憑證或已安裝的相依套件。預覽開始後檔案若有改變，發布會被拒絕：請按 **重建預覽**、再試一次，然後發布。之前發布過的資料夾會顯示 **發布更新**：推送新的 commit，並在同一個服務上部署；環境變數維持 Render 上的設定，要修改請到 Render。

![應用程式上線後的發布對話框：每個步驟都已完成，附上網址、它在 Render 的頁面與儲存庫。](../site/assets/media/docs/app-publish-live-zh-TW.webp)

第一次發布若失敗（例如 Render 還讀不到新的儲存庫），排除原因後再按一次 **發布**：會沿用已建立的東西繼續。儲存庫建立之前可以改名稱（這裡的應用程式或你的 GitHub 帳號已有的名稱，會建議加上 `-2`）；Render 服務建立之前，請再輸入一次環境變數（Relay 不保存任何值），第一次建立的資料庫會繼續使用。初始化腳本以一般的 SQL 執行，每個腳本是一個 transaction：失敗的腳本不留下任何東西，下一次會跳過成功的腳本，執行它和之後的腳本。有 psql 自己的指令（以反斜線開頭的行，例如 `\c` 或 `\set`），或有結束 transaction、無法在 transaction 裡執行的陳述式（`COMMIT;`、`CREATE DATABASE`、`VACUUM`…）的腳本，會在建立任何東西之前被拒絕。如果目前的 Render 金鑰已碰不到應用程式所在的工作區，按 **只從清單移除** 只會在這裡把它移除，網路上的一切都保留。

compose 檔要能用 Render 免費方案的一個服務執行才能發布：一個從專案 `Dockerfile` 建置的應用程式服務（不用 build 參數、target，也不掛載專案檔案），旁邊可以有 PostgreSQL 服務。其他情況（例如 Redis 或第二個應用程式服務）會在建立任何東西之前被拒絕，並說明原因。免費方案的 web service 閒置 15 分鐘會休眠，下次有人開啟時約需一分鐘喚醒；重新啟動後，它寫在容器裡的檔案會消失，存在 Neon 資料庫的資料不受影響。和預覽不同，上線的應用程式可以連上網路。

在 **設定 → 進階 → 發布到雲端** 按 **取消發布**，會刪除應用程式在 Render 的服務；勾選的話也會刪除它的 Neon 資料庫（Neon 會保留 7 天，期間可以還原）。需要能存取應用程式所在工作區的 Render 金鑰。GitHub 儲存庫會保留，不再需要時請到 GitHub 刪除。[發布的運作方式](architecture.zh-TW.md#發布應用程式)

### 複製、編輯與重試

- 訊息下方的按鈕都是圖示（指著按鈕會顯示名稱）。agent 回覆下方的按鈕一直顯示；你自己的訊息要滑鼠移到訊息上才會出現（手機和平板上一直顯示）。agent 回覆下方，複製、重試、分享和分支在左邊，這則回覆的時間、費用與 token 數在最右邊；你自己的訊息下方，複製和編輯在泡泡底下。
- **複製**（兩張紙）會把這則訊息的文字複製成 Markdown，內容和原文完全一樣：連結保留完整網址，格式、表格、程式碼與換行都不變（用一般 http 開啟時也一樣，例如從手機連線）。在 iPhone 或 iPad 上，如果訊息以網址開頭、後面接著問題，貼上時會保留網址與問題原文，並以 LF 換行。自己選取文字再複製的話，複製的是畫面上顯示的內容（連結只有文字、沒有網址）。上方 **⋯ → 分享** 裡的 **複製成 Markdown** 會把整段對話複製下來（見[分享對話](#分享對話)），每則都標明是誰說的（使用 agent 當時的名字與 CLI）；被停止的回覆若留下沒結束的程式碼區塊，會自動補上結尾。工具動作不會包含在內。
- 你自己的訊息下方的 **編輯**（鉛筆）可以修改後重新傳送（Enter 傳送、Shift+Enter 換行、Esc 取消；在手機和平板上 Enter 換行，按 **傳送** 送出）。這則之後的對話會被刪除，團隊從這裡重新回答；每個 agent 都會開新的 session，重新讀到你修改的這則為止的紀錄。被刪除的回覆改過的檔案**不會**還原；如果其中有回覆改過檔案，送出前會先請你確認。團隊回覆中無法編輯。
- agent 回覆下方的 **重試**（兩個繞圈的箭頭）會讓這位 agent 重新回答。它的回覆與之後的所有內容都會被刪除（之後還有訊息時會先請你確認）；不是接力模式時，同一輪中排在它後面的成員也會重新回答。

### 分支對話

在側邊欄對話列的 **⋯** 選 **從這裡另開一個對話**，就會複製到最近一則可分支的 agent 回覆。要指定較早的位置，在該則回覆下方選 **分支對話**。兩個入口都會打開「**從這則回覆另開一個對話**」，先顯示帶到哪一則為止（時間和回覆開頭）和兩種帶走紀錄的方式，按 **建立新對話** 才會建立（期間顯示*正在建立新對話…*）；按 **取消** 或 Escape 關閉。

- **帶著紀錄，換個問法**（預設選這個）：在目前群組的頂層開一個獨立對話，保留來源連結，游標移到輸入框。舊問題會留作歷史。你可以帶著「研究」中的訪談紀錄準備業務簡報，再把簡報單獨移到「業務」群組。即使刪除來源，仍可繼續使用已複製的紀錄。
- **從這裡分出去**：在同一串分支下探索另一個方向。子分支會隨整串對話移動；截止回覆若有提問，就會等你在子分支裡另外回答。

複製的細節如下，其中的巢狀規則適用於子分支：

- 新對話裡有到這則回覆為止每則訊息的副本（附加檔案與改動檔案的 diff 也一起），以及原本的對話**現在**的團隊、設定、「本對話都允許」的回答和側邊欄群組（不是那則回覆當時的樣子）。對話標題後方、以及複製過來的訊息後面的一條線，都會寫著 **延續自 <標題>**，點了會回到原本的對話（原本的對話刪除後，只顯示它的標題，不再是連結）。對話標題和原本對話的標題放不下時，兩者各占一半（其中一個較短時，剩下的空間讓給另一個），並以 … 縮短，所以兩者都看得到。
- 建立子分支時，如果那則回覆向你提問，子分支裡的問題也會等你回答，即使你在原本的對話已經回答過：從某個問題分支，就能換個方式回答。那裡的步驟卡片也會等你另外回答，方框保持原本勾選的樣子。
- 原本的對話完全不變，分支時它也可以繼續回覆；只有到你分支的這則為止的回覆必須已經完成。
- 平行模式中，複製過來的回覆所顯示的圖片與檔案，來自原本對話中那位成員的 worktree，所以原本的對話刪除後就看不到了（diff 還在）。結果只能在做出它的對話裡套用。
- 分支裡的 agent 會開新的 session：第一次發言時會收到複製過來的訊息，之後兩個對話各走各的。
- 兩個對話共用工作目錄，檔案**不會**倒回去：檔案是原本的對話留下的樣子，不是那則回覆當時的樣子。分支裡的 agent 會被告知這一點。
- 自己的訊息下方沒有分支：想在某個問題之後改問別的，可以從它前一則回覆分支，或編輯這個問題（會取代它之後的內容）。
- 你在分支裡送出的第一則訊息的第一行會成為它的名稱，讓名稱說出這個分支往哪裡走（你自己改過名稱的不會被改掉；首席成員只替新對話命名，不替分支命名）。編輯第一則複製過來的訊息，會讓它成為獨立的對話（複製的訊息一則都不剩），並以編輯後的訊息命名。
- 側邊欄會把子分支列在原本的對話底下，它們一起待在同一個群組：見[側邊欄裡的分支](#側邊欄裡的分支)。分支也可以再分支，沒有深度限制。
- 新議題會開始自己的一串分支，從它所帶入的紀錄建立子分支時，子分支屬於這個新議題。在一般的分支樹內，子分支屬於寫出該則回覆的對話。分支裡到分支點為止的訊息是從原本的對話複製過來的：從其中的回覆（包括最後一則複製的）再分支，做出的是原本對話的分支，就像你當初在那裡分支一樣，會列在原本的對話底下並以它命名，而不是列在你點的這個分支底下。分支的分支，則可能是更上層的對話。在分支裡重試或編輯也可能讓它換位置：裡面一則都不剩它所屬對話寫的訊息時，它會改列在更上層的對話底下（名稱若仍是建立時的名稱，也會改用那個對話的）。

### 分享對話

上方的 **⋯ → 分享** 會打開「**把這段對話分享出去**」，分享整段對話；agent 回覆下方的 **分享**（方框加箭頭）會分享從開頭到這則回覆為止的所有內容，也可以改選 **整段對話**。兩者都不含工具呼叫、思考過程、待辦清單、權限請求、變更的檔案與長期記憶卡片。對話框提供兩種方式：

- **複製成 Markdown**（在「只要文字？」旁邊）：複製文字，每則都標明是誰說的。
- **建立分享連結**：做出一個和畫面上聊天室一樣的頁面（標題、團隊、訊息與其中的程式碼、表格、數學式（由讀者的瀏覽器繪製）、圖表和圖片（影片與音檔不放進去，原處寫一句說明；從連結打開的播放器也不放，連結保留），以及首席成員的審閱卡片，回覆中它們引用的文字會標出來，每一點的成員名稱都是能帶你到那段文字的連結，但不含回覆的 **⚑** 標籤；不含模式、權限與自動任務的標籤；團隊設計裡即使在寬螢幕上也超過幾行的角色一樣折疊，按 **顯示更多** 一樣能展開，較短的角色則完整顯示；在聊天中收合成一行的團隊設計，在那裡也收合，按 **查看團隊** 就能展開），頁尾附上 Harness Relay 的名稱、logo 與分享時間（點 logo 或時間右邊的連結圖示會打開 Harness Relay 的網站），再用你的 GitHub CLI（`gh`）上傳成 *secret gist*：有連結的人都能在 Harness Relay 的網站上打開（網站直接從 GitHub 讀取原始檔，不經過每個瀏覽器每小時只能呼叫 60 次的 GitHub API，並在上方說明這是誰的 gist），但不會被列出，也搜尋不到。請到 **設定 → 工具 → 常用 App → GitHub** 安裝 2.66.0 以上的 `gh` 並登入一次（更舊的 `gh` 無法不經詢問就移除分享，這時 Harness Relay 會說出需要的版本與目前安裝的版本）；沒有安裝時，什麼也不會上傳，對話框會直接提供前往 **設定 → 工具 → 常用 App → GitHub** 安裝並登入 GitHub CLI 的按鈕與步驟，以及註冊 GitHub 帳號的連結。沒有登入時，按那裡的 **登入 GitHub**，會在執行 Harness Relay 的那台電腦上跑 gh 自己的登入，並顯示 GitHub 的一次性代碼和輸入代碼的頁面（github.com/login/device），不必開終端機（例如從手機操作時）；GitHub 收到代碼後，對話框會自動建立連結。這會像 `gh auth login` 一樣登入那台電腦上的 `gh`，那裡每個使用 gh 的程式都能用，包括 agent。那裡也有 `gh auth login` 指令與它的說明，供你在那台電腦的終端機使用。在設定頁移除分享時也會顯示同樣的說明（在那裡登入後，再移除一次）。頁面必須小於 10 MB（GitHub 能完整提供的最大 gist 檔案）：圖片會縮小，還是放不下時就不放；太長的對話可以改成分享到比較前面的某則回覆。頁面包含它顯示的所有內容，不會從任何地方載入東西。團隊還在寫其中的回覆時，請等回覆寫完再建立連結；正在編輯的訊息要先送出或取消。建立後，連結就顯示在對話框裡（*連結已建立。*），附上 **複製**、**開啟** 與 **在設定裡管理**；建立不了時會這樣說明，附上 **重試**，原因收在 **詳細資訊**。

**回覆連結的檔案**：要分享的回覆連到你電腦上的檔案時（`[報告](out/report.md)`），對話框會在連結下方列出這些檔案和大小，由你決定要附上哪些：勾選的檔案會上傳到它們自己的另一個 secret gist（和頁面分開，否則 GitHub 會把頁面截斷），頁面上的連結會從那裡取得它們（從 `gist.githubusercontent.com`：文字檔和圖片在瀏覽器裡打開，PDF、簡報等其他檔案會下載），所以**有連結的人都能下載這些檔案**。沒勾選的檔案，頁面上的連結會變成純文字：文字保留，但沒有下載箭頭，也不能下載。任何種類的檔案都能附上（文字檔、PDF、簡報、圖片、壓縮檔…），每個最多 50 MB，合計最多 100 MB、20 個；不能附上的檔案會說明原因：找不到、不在對話的資料夾裡（或在 `.git` 裡），或超過 50 MB。檔案除了 `gh` 也會用 `git` 上傳（由 gh 幫 git 登入，不必另外設定），所以也要裝好 `git`。檔名是 git 保留給自己的（像 `.gitignore`、`.gitmodules`）會在檔名前面加上 `_` 再上傳。只會讀取該回覆自己的下載連結能給你的檔案，也就是工作目錄、該 agent 的 worktree 或附件裡的檔案，絕不讀 `.git`。一開始會勾選上限內所有能附上的檔案，但檔名看起來可能含有機密的除外（像 `.env`、`.npmrc` 這類點開頭的檔案、`*.pem`、`*.key`、`id_rsa` 這類金鑰，以及檔名含 secret、credential、password、token 或 API key 的檔案）：這些會標示出來，要附上請自己勾選。回覆寫完或檔案有變動時會重新檢查清單，你勾選或取消的都會保留；只有新出現的檔案才套用預設。如果列出之後檔案有變動、已經不能附上，就什麼都不會上傳，並重新檢查清單。如果 Harness Relay 在檔案上傳期間停止，之後「設定」會列出放檔案的 gist 並標示為沒有完成，讓你可以移除它。放檔案的 gist 建立之後，如果檔案或頁面傳不上去，那個 gist 會再被刪除；連刪除也失敗的話會告訴你，並在「設定」列出那個 gist、標示為沒有完成，讓你可以移除它。

**連結與它的預覽**：連結以 `https://share.harnessrelay.app/` 開頭，指出那個 gist。貼到聊天 App 或社群網站時，會顯示預覽：對話的標題、哪些 agent 回答（Claude Code、Codex…），以及你第一則訊息怎麼開頭，再加上一張寫著標題與這些 agent 的卡片，由你的瀏覽器在分享時畫好（不論你用什麼主題，都是白色背景；圖片放滿頁面的對話不放卡片，預覽改用網站的卡片）。打開連結時，會把讀的人帶到 Harness Relay 網站上的頁面。為了顯示預覽，每次連結被打開或預覽時，Harness Relay 在 Cloudflare 上的連結服務會從 GitHub 讀取你的 gist 的開頭：它不保存任何東西，但 Cloudflare 會像對任何網站一樣看到這次請求。之前分享的連結（`https://harnessrelay.app/share/#…`）仍然能打開，**設定 → 進階 → 分享的對話** 會為每一個給出新的連結；貼到別處的舊連結，預覽只會顯示「分享的對話」，沒有標題。

**分享出去的頁面**：最上方是一條資訊列：對話標題、分享日期（*分享於 2026年11月29日*）與 *這是分享的副本*。和在 Harness Relay 裡一樣，每位成員較長的答案預設只顯示重點，讀者點**顯示完整回覆**即可展開細節，再點**只看重點**即可收合（等待回答、失敗與被審閱標記的回覆保持展開；點審閱備註的引用連結會自動展開該則回覆）。若分享範圍的最後一輪有**本輪重點**（首席成員的審閱摘要／備註，或兩位以上成員的重點回覆），也會一併分享出去，並以零腳本錨點直接跳到各成員回覆與完整審閱，同時移除「這一輪沒有首席成員審閱」的團隊設定提示、「需要你處理」以及右上角的**聽重點**與**語音簡報**按鈕。開啟「顯示成員卡通角色與動態著裝」時，在分享頁中點擊任何成員的頭像或角色名稱，也會開啟與 Harness Relay 相同內容的角色名片對話框（上方立繪與標籤固定，僅下方角色定位說明垂直捲動）。分享時還在等你決定的卡片（待送出匣裡等你確認的項目、權限請求），在副本裡是灰色而不是橘色，標題是 *當時等待決定*，按鈕還在但都停用，旁邊註明 *這是分享的副本*，讀的人才不會以為要由自己按；它只說是哪一種卡片（「@Claude 想執行指令」），不含卡片裡的內容（信件的收件人與內文、指令、路徑）。已經回覆過的卡片照舊不放進頁面。Harness Relay 的網站把頁面放在網站自己的頂列（標誌與 **免費下載** 都連回首頁）與說明是誰的 gist 的那一行下方；載入時顯示 *正在載入這份分享…*；分享已刪除或連結沒有完整複製時顯示 *這個分享已經不在了…* 與 **回到首頁**；GitHub 沒有回應時顯示 *現在無法載入這份分享。* 與 **重試**（GitHub 的回應收在 **詳細資訊**；網路恢復後會自動再試一次）；沒有網路時，有一行說明這頁的文字還在。

**設定 → 進階 → 分享的對話** 會列出你建立的所有連結，最新的在最上面，並標示內容範圍（以及附上了幾個檔案）與時間：可以打開頁面、它的對話、GitHub 上的 gist 或放附檔的 gist，也可以一次移除一個，或勾選多個一起移除。移除會刪除它在 GitHub 上的所有 gist（`gh gist delete`）：頁面的和放附檔的，連結和檔案的連結都會失效（GitHub 可能還會從快取提供已移除的檔案幾分鐘）；兩個都刪掉之後才會從列表移除，有一個刪不掉時會留在列表上並說明原因，可以再移除一次。已經在 GitHub 上刪掉的，只會從列表移除。`gh` 登入另一個 GitHub 帳號時建立的 gist，要切回那個帳號（`gh auth switch`）才能移除。

### 分享專案

按專案頁首的 **分享**（或側邊欄專案列 **⋯ → 分享專案**），可以把整個專案分享成公開連結（secret gist），或一鍵複製為 Markdown。對話框裡可以自由勾選要包含的專案區段——**目標、進度與需求規格**、**任務依賴地圖**（靜態 SVG）、**看板卡片**（四欄看板，含備註、驗證標記與來源回覆連結）、**跨任務訊息**、**專案工作狀態帳本**（僅含生效中的條目）——以及要附上的任務對話（正在回覆中或尚無訊息的任務無法納入）。

- **多頁單一 secret gist**：專案總覽（`index.html`）與每個勾選的任務對話（`task-1.html`…）透過 `gh` 與 `git` 一併上傳到同一個 secret gist，每個任務都各自保有 10 MB 容量與完整對話排版（程式碼、表格、MathML、圖表、審閱高亮、私下追問與成員角色名片）。在 `https://harnessrelay.app/share/` 上從總覽、依賴地圖或看板卡片點進任務時，會在同分頁順暢切換並支援瀏覽器上一頁與頂部返回列（**← 返回專案**、前後任務與 **↓ 跳至來源回覆**），同時頁面內完全不執行 JavaScript。
- **跨任務附檔與隱私**：所選任務回覆裡連結的本機檔案與一般檔案目標附件可選擇性一起放進第二個 secret gist（沿用單檔 50 MB、合計 100 MB、20 檔上限與疑似機密檔名警示）。本機資料夾路徑、工具呼叫、思考過程、待確認帳本草稿、暫扣的跨任務訊息與私下問首席成員的紀錄絕不會被帶出。
- **管理分享的專案**：分享出去的專案會和對話一起列在 **設定 → 進階 → 分享的對話**（附「專案」標籤與任務數），移除時一併刪除多頁 gist 與附檔 gist。

### 回報問題

遇到問題或有想法？側邊欄底部「設定」右邊的對話框圖示會開啟「告訴我們哪裡不順」。選擇類型（問題、建議或其他），寫下發生了什麼事（主旨可以不填，會用內容的第一行），按「寄出回報」：你的郵件程式會開啟，開發者的信箱、主旨與你的回報都已填好。把截圖拖進信裡，再按寄出。在你寄出之前，除了你選擇上傳的截圖（見下方），什麼都不會離開你的電腦。

- 「截圖（選填）」：貼上、拖進來或選擇圖片（最多 5 張 PNG、JPEG 或 WebP：不接受 GIF，也不接受存成 `.jfif` 的 JPEG），再按「上傳截圖」：截圖會用你的 GitHub CLI（`gh`，需要已登入：還沒登入時，視窗會像分享時一樣提供「**登入 GitHub**」，視窗開著時登入後會自動上傳）上傳成 secret gist，信裡附上連結。只會上傳顯示圖片必要的部分：拍攝位置等中繼資料（照片的 EXIF、XMP、註解、動態照片的影片）都會拿掉，照片只保留該怎麼轉正（縮圖也會拿掉：它可能是裁切前的畫面）。不完整的 JPEG 或 PNG 會照瀏覽器顯示的樣子上傳到中斷處；不完整的 WebP，以及任何讀不懂結構的圖片，都會被拒絕。連結裡看得到你的 GitHub 帳號名稱。有連結的人都看得到；寄出前可以按「刪除上傳」再刪除那個 gist。報告寄出後才上傳、沒有任何寄出的信連到的，對話框會提醒你（再寄出一次才會附上），關掉對話框時會被刪除。上傳了卻沒寄出就離開（重新整理頁面或結束 app）的，會留在你的 GitHub 帳號裡，說明是 *Harness Relay problem report · screenshots*：請到 gist.github.com 刪除。信寄出後就收不回來：之後在 GitHub 上刪除 gist，信裡的連結會失效，但開發者已經看過或存下的截圖收不回來。沒有 `gh` 的話，移除截圖，改成拖進信裡。
- 沒有郵件程式？「用 Gmail 寄」會在新分頁開啟一樣填好的 Gmail；或按「複製內容」，用任何郵件寄到內容第一行的收件人。複製成功就和「寄出回報」一樣算寄出了：截圖的 gist 會保留，關掉對話框時報告就會清空。
- 信裡一律會附上 Harness Relay 的版本、系統、瀏覽器、各 CLI 的版本與語言，比較容易找出問題（寄出前會等它們載入，最多 10 秒；伺服器沒有回應時，信裡會寫明）；展開「會一併附上版本與系統資訊」可以看到每一行。你的檔案、路徑與帳號都不會附上。
- 回報太長放不進郵件連結時，會改放進剪貼簿，信裡會請你貼上。剪貼簿寫入失敗時不算寄出：你打的內容會留著，直到你用「複製內容」複製為止。
- 關閉對話框時（「取消」、「關閉」、Esc 或點對話框外面），輸入的內容會保留，直到你寄出為止，所以關閉前不會先詢問。

### 在 GitHub 給 Harness Relay 一顆星星

如果你覺得 Harness Relay 好用，側邊欄底部回報問題圖示左邊的星星會開啟一個小對話框，請你到 GitHub 給這個專案一顆星星。對話框裡的示意圖說明在 repo 頁面要按哪裡（右上方的「Star」，需要登入 GitHub；按下後會變成「Starred」），「到 GitHub 按星星」會在新分頁打開那個頁面（桌面 app 裡會用你的瀏覽器開啟）。Harness Relay 不會送出任何東西：對話框只是打開連結。

### 語音輸入

按送出鍵旁的 🎙 開始說話，再按一次（錄音時會顯示紅色計時）就會把文字放到游標所在的位置；你可以先修改、加上 `@成員`，再自己送出。按 Esc 取消錄音，一次最多錄兩分鐘。

語音輸入是選用的，可以選擇在**本機執行**（透過 whisper.cpp），或改用**雲端模型**（重複使用 **設定 → 成員 → 模型連線** 裡已設定好的供應商）：

- **本機（whisper.cpp）**：錄音絕不上傳。第一次按 🎙 時，會先跳出說明，告訴你要下載什麼、放在哪裡：
  - **引擎**（whisper.cpp）：Apple Silicon Mac 會由 Harness Relay 直接下載獨立預編譯的 Metal GPU 版本（約 2 MB，不需 Homebrew），Intel Mac 則退回 Homebrew 安裝（`brew install whisper-cpp`）；Linux 與 Windows 由 Harness Relay 下載官方版本（約 5–10 MB），用 CPU 執行。電腦上已經有 whisper.cpp 的話會直接使用。
  - **模型**：選一個（每個模型都附上 Hugging Face 頁面連結供參考）；說明視窗會推薦最適合這台電腦的（Apple Silicon 是 Large v3 Turbo，其他電腦是 Small），並提供純英語的 **Distil-Whisper Large v3.5**（[distil-whisper/distil-large-v3.5-ggml](https://huggingface.co/distil-whisper/distil-large-v3.5-ggml)）。
- **雲端模型**：在 **設定 → 進階 → 語音輸入** 把**辨識引擎**切到 **雲端模型**（不用在本機下載引擎或模型）。挑選 **模型連線** 裡的供應商（還沒設定時，旁邊有按鈕可直接跳轉設定），填入模型 ID，**API 格式**保留**自動偵測**或手動指定：
  - **Whisper API（`/audio/transcriptions`）**：OpenAI（`whisper-1`、`gpt-4o-mini-transcribe`）、Groq（`whisper-large-v3-turbo`），或自架 Faster-Whisper / Speaches / vLLM 伺服器（例如掛載支援國語／台語／客語／英語的 CTranslate2 模型 [`adi-gov-tw/Taiwan-Tongues-ASR-CE-v1.0`](https://huggingface.co/adi-gov-tw/Taiwan-Tongues-ASR-CE-v1.0)）。
  - **多模態對話（`/chat/completions` `input_audio`）**：Google AI Studio Gemini OpenAI 相容端點（`gemini-2.5-flash`）、OpenRouter（`google/gemini-2.5-flash`）或 OpenAI（`gpt-4o-audio-preview`）。

使用本機模式時，按 **下載並安裝** 後就可以繼續使用：安裝會在背景進行（🎙 上會有一個小點），**設定 → 進階 → 語音輸入** 會顯示每個步驟、下載進度與安裝紀錄，也可以 **取消安裝**。每個檔案在使用前都會先比對它應有的內容（SHA-256）。連不到 Hugging Face 或 GitHub 時，可以用 `RELAY_VOICE_MODEL_BASE_URL` 與 `RELAY_VOICE_ENGINE_BASE_URL` 改從鏡像站或你自己的伺服器下載（檔案一樣會檢查）；`RELAY_VOICE_DIR` 則能把檔案放在資料資料夾以外的地方，例如容量較大的硬碟。

在 **設定 → 進階 → 語音輸入** 也可以從頭安裝本機引擎、下載與切換模型（**下載並使用**、**使用**、**移除**）、選擇辨識語言（跟隨介面語言、自動偵測、中文（繁體）或 English）、指定自己的 `whisper-server`，或按 **移除語音輸入** 刪除下載的檔案。本機引擎在第一次說話時啟動，閒置 10 分鐘後停止，釋放模型佔用的記憶體。

**隨安裝附帶的檔案。** [Docker 離線映像檔](docker.zh-TW.md#docker-hub-上的映像檔)附帶引擎、三個模型和語者分離（`RELAY_VOICE_PROVIDED`）：**設定 → 進階 → 語音輸入**把它們顯示為已附帶，可以選模型和語言，但沒有要下載、移除或解除安裝的東西；語音輸入和會議筆記在沒有網際網路時也能用。所選的模型不在其中，或引擎無法啟動時，麥克風和會議筆記會說明並帶你到設定頁，選一個已附帶的模型。

### 語音輸出

除了用眼睛讀回覆，你也可以直接用聽的掌握成員回覆、本輪重點與首席成員的回答。

- **朗讀任一則回覆或審閱**：按回覆動作列（或首席審閱卡片、私下側邊追問、專案追問、**快速問首席成員**回答）的喇叭圖示就能開始朗讀。系統會自動把 Markdown 改寫成自然口語：程式碼區塊、表格、數學公式、長檔案路徑與網址會改為簡短口語說明，不會逐字念符號；**只念重點**先讀結論與行動卡片，**完整回覆**會連同中間段落與簡短工具步驟摘要一起念，思考過程、原始工具輸出與密鑰卡片則絕不會朗讀。
- **跨畫面朗讀列**：播放時畫面上方會出現中性朗讀列（在 **快速問首席成員** 對話框內也會顯示內嵌朗讀列，不必關閉視窗就能操作；關閉視窗後聲音會在頂端朗讀列無縫接續）。你可以暫停／繼續、切換上下則、調整語速（`0.85×` 到 `2×`）、切換 **重點**／**全文**、跳到正在念的訊息或關閉。只要按下語音輸入或開始會議錄音，朗讀會自動暫停，避免麥克風收到喇叭聲音。
- **聽重點與語音簡報**：開啟重點閱讀時，本輪重點卡片提供 **聽重點**（依規則朗讀待處理事項與各成員重點）與 **語音簡報**（已設定模型連線時，將整輪結果整理成 30–60 秒口語播報並快取；未設定時自動退回規則重點）。
- **免動手自動朗讀與串流即時朗讀**：在對話右上角 **⋯** 選單（或 **設定 → 進階 → 語音輸出**）開啟 **自動朗讀新回覆**（回覆完成後自動朗讀）或 **串流即時朗讀**（成員與 **問首席成員** 邊串流回覆邊逐句朗讀，同時支援 **重點優先** 與 **完整回覆**，自動避開未閉合的程式碼區塊與表格），並依成員自動分配不同聲線與輕微換成員提示音。
- **三種語音引擎**：在 **設定 → 進階 → 語音輸出** 切換：
  - **系統語音**（預設）：直接使用瀏覽器與作業系統內建語音，零設定、免下載、免 API key。
  - **本機神經語音**：會自動偵測硬體與 GPU／系統記憶體是否足夠（安裝前顯示記憶體適配標章），並依平台與 GPU 提供差異化推論後端——Apple Silicon Mac 可選 **Apple Silicon GPU（MLX）**，具備 NVIDIA CUDA 驅動的 Linux（x64 與 arm64，包含 DGX Spark／GB10 與 Jetson 統一記憶體主機）／WSL2／Windows x64 電腦可選 **NVIDIA GPU（CUDA）**（x64 需 CUDA 12.1+、Linux arm64 需 CUDA 12.6+，CUDA 13.0+ 自動採用 `cu130` wheel），兩者皆於隔離虛擬環境全程離線且關閉遙測執行固定版 **`Qwen3-TTS-12Hz-0.6B-Base`**（支援中文、英文、日文、韓文等 10 種語言與跨語 3–10 秒零樣本音色複製；開箱即用內建台灣女聲，並可在設定頁試聽、錄音 3–10 秒或上傳自訂 WAV）；另有跨 macOS／Linux／Windows 通用的 **CPU（`sherpa-onnx` + Kokoro v1.1**；推薦完整精度版約 365 MB、另提供精簡量化版約 147 MB，下載前驗證 SHA-256），搭配漸進式預抓與常駐背景行程（隨 Harness Relay 重啟乾淨結束、閒置 10 分鐘自動釋放記憶體），完全離線快速開口朗讀。
  - **雲端模型**：沿用 **設定 → 成員 → 模型連線** 裡已設定的 OpenAI 相容供應商（`tts-1`、`tts-1-hd`、`gpt-4o-mini-tts` 或自架 OpenAI 相容 TTS 伺服器）；金鑰僅留在伺服器端，疑似含機密的文字絕不外送。

### 會議筆記

在會議對話旁邊開啟即時逐字稿，讓團隊直接根據剛剛講過的內容回答問題、追蹤待辦或整理重點。請從側邊欄 **新對話 ▾ → 新會議筆記** 建立會議對話（側邊欄與對話標題列都會顯示專屬會議圖示；一般對話右上角 **⋯ → 會議** 會停用並提示先建立新會議筆記），接著在右側面板選擇**僅麥克風**或**麥克風＋系統音訊**（在桌面 app 裡，電腦播放的聲音會隨你選的螢幕或視窗一起擷取，所以聽得到其他與會者；在瀏覽器裡請分享開啟音訊的分頁或畫面），即可開始錄音。macOS 15 以後，桌面 app 會打開 macOS 自己的選擇畫面；第一次使用時 macOS 會詢問 Harness Relay 能否錄製系統聲音，請選 **允許**。若選了其他，請到 **系統設定 → 隱私權與安全性 → 螢幕與系統錄音 → 僅限系統錄音** 允許它，再重新開始。macOS 的選擇畫面大約只給 10 秒選擇；來不及選而關掉時，請重新開始。Windows 不會詢問。在 Windows、Linux 與 macOS 15 之前，桌面 app 會自己列出你的螢幕與視窗（Linux 的 Wayland 則由系統自己的對話框詢問），而 Linux 上只錄麥克風。每次開始或繼續錄音都會再選一次：暫停時擷取就停止。語音引擎還沒安裝時，面板會提供 **安裝語音引擎**（在能執行語者分離的電腦上是 **安裝語音引擎與多人語者區分**，裝好後就會開啟）；在開始或繼續之前打開會議筆記，引擎就會先準備好，第一句話不會慢。若未手動調整標題，按**結束並整理**產出摘要後會自動改成更適合的會議標題（自動組隊時，由首席成員為這次整理設計的團隊採用並寫完摘要後才改）。

- **一次只錄一場會議與錄音上限**：在另一個對話開始錄音時會避免同時佔用裝置；頂端的全域錄音列讓你在切換對話後仍可隨時返回、暫停或停止。單場最長可連續錄音 **4 小時**（所有音軌連續靜音 **5 分鐘**會自動結束），單場最多儲存 **4,000 段**逐字稿；系統不保存影片檔（畫面擷取僅在手動點擊時以當下 JPEG 截圖送入對話）。
- **星號重點與擷取簡報畫面**：在逐字稿中替重要段落加星號，或直接擷取分享畫面的瞬間截圖，補充視覺上下文。
- **上傳或貼上既有逐字稿**：在會議面板（開始錄音前，或會議進行／結束後的 **⋯** 選單）點選**匯入逐字稿**，可直接選擇或拖放 Teams、Google Meet、Zoom 匯出的 `.vtt`、`.srt`、`.txt` 或 `.md` 檔案（上限 512 KB，支援 UTF-8 與 UTF-16），或直接貼上文字，檢視後匯入這場會議交給團隊討論與整理。
- **邊看影片邊學習**：會議筆記也能用在 YouTube、線上課程或研討會錄影。在**擷取來源**開啟**會議／影片聲音**與**同步擷取畫面**，關掉**我的麥克風**避免收到環境音，按**開始錄音**後選擇播放影片的分頁（勾選分享音訊）或視窗。逐字稿會隨影片即時出現；看到不懂的投影片、圖表或程式碼時，按**擷取畫面**把當下截圖附到提問框，或在那句逐字稿按**問團隊**把原話與截圖一起帶入再提問。看完按**結束並整理**，團隊會整理成附時間戳的學習筆記。Harness Relay 不下載也不保存影片，只留下逐字稿與你擷取的截圖。
- **直接問團隊或結束並摘要**：按**問團隊**就能把目前逐字稿帶進提問；按**結束並摘要**會停止錄音，讓團隊整理會議紀要與待辦事項。**摘要格式**預設是**自動偵測**：由成員依目前已知的內容決定用哪種格式，並說明選了哪種、為什麼；也可以改選一頁重點摘要、決策紀錄或客戶跟進，並在摘要格式下方選填**其他整理需求（選填）**（例如要求最後用簡報呈現）。選**首席成員快速整理**時只由首席成員整理；對話還沒有團隊時，不會先為這次整理設計團隊：首席成員成為這個對話唯一的成員（以它的 CLI 命名），之後的追問也由它回答；按**改問全隊**（或說要做新的事）時，首席 agent 才會再組團隊。對話名稱還是「會議筆記」時，摘要完成後會依摘要的標題改名，不論摘要怎麼送出（排進佇列、由首席 agent 設計的團隊整理、你回答了成員的問題，或按了**繼續**）。成員是透過限定在該對話內的 `meeting_transcript` 工具讀取逐字稿。
- **本機或雲端辨識**：會議錄音與語音輸入共用 **設定 → 進階 → 語音輸入** 的引擎設定：選用本機 whisper.cpp 時音訊全程留在電腦上；改用雲端模型時則會將錄音片段送往你選擇的供應商進行辨識。
- **選配本機多人語者分離**：在 **設定 → 進階 → 語音輸入** 安裝並啟用本機多人語者分離（`sherpa-onnx`，CPU），即可在雙軌模式自動將遠端與會者標成 **對方 1、對方 2…**，或在 **僅麥克風** 現場會議模式將多位與會者標成 **講者 1、講者 2…**，並於會議結束時做一次全域精排。目前限制：僅以 CPU 執行、錄音中最多即時追蹤 6 位講者、會後全域精排暫存上限為 **2 小時**（超過後仍可繼續錄音與即時分離），2–6 人輪流發言效果最佳，多人同時插話或環境吵雜時準確度會下降。瀏覽器錄音期間會自動申請 Screen Wake Lock（需 HTTPS）以減少自動鎖屏中斷。

### 對話列表

側邊欄頂端的 **新對話** 開始新對話，旁邊的 **▾**（**其他新增**）打開選單，有 **新專案**、**新自動任務** 與 **新群組**，每一項下面一行說明它用來做什麼；再下面是 **搜尋**。接著依段落列出對話，最新的在最上面：**已釘選**（[釘選的對話](#釘選的對話)），然後是 **專案**（[專案](#專案)）、**群組**（[群組](#群組)）與 **對話**（不屬於任何群組的對話），這四段一直都在、一直展開、依這個順序。空的那一段會用一行說明從哪裡開始：*還沒有釘選的對話。在對話的選單選「釘選」。*、*還沒有專案。在「新對話」旁的選單選「新專案」。*、*還沒有群組。在「新對話」旁的選單選「新群組」。*、*還沒有對話。按上方「新對話」開始。*（對話都放進專案或群組後是 *對話都在專案或群組裡。*）。每個對話會標示各自的狀態：

| 標籤 | 意義 |
| --- | --- |
| **需要你決定**（橘色） | 有成員在等你決定：核准，或待送出匣裡等你確認的東西。 |
| **等你確認團隊**（橘色） | 首席成員為你的問題設計好團隊了；確認後團隊就會回答（[自動組隊](#自動組隊)）。 |
| **目標卡住了**（橘色） | 最新的回覆說，自動任務追蹤的目標卡住了，需要你處理（[自動任務](#自動任務)）。 |
| **交還給你**（橘色） | Harness Relay 在它的某個上限停下團隊，把對話交還給你：接力的交棒次數用完了（[對話規則](#對話規則)）、背景工作連續叫醒團隊太多次（[背景工作](#背景工作)）、專案的其他任務連續叫醒太多次（[專案](#專案)），或團隊檢查自動修正後仍未通過（[團隊檢查](#團隊檢查)）。對話裡的說明會寫是哪一種。在你接著做之前，Harness Relay 自己送的東西都不會讓團隊開始：工作的結束、檢查的修正或其他任務的訊息都會等你。按 **讓團隊繼續** 或傳一則訊息，團隊就接著做。 |
| **回覆中**（藍色、跳動） | 團隊正在工作。 |
| **新回覆**（綠色、標題加粗） | 你在看其他畫面時，這個對話已經回覆完成。 |
| **出錯了**（紅色） | 最後一則回覆以錯誤結束，而你還沒看過。 |

時間前面的時鐘代表這個對話有[自動任務](#自動任務)（滑過可看下一次的時間）；上次沒有送出或上次檢查失敗時會變成琥珀色。切換到其他對話（或關閉分頁）時，對話會繼續執行；標籤會自動更新。點聊天畫面上方的標題可以重新命名。每一列都有一個 **⋯** 選單：對話的 ⋯ 有 **釘選**（或 **取消釘選**）、**從這裡另開一個對話**、**移到…**，最後是 **刪除對話**（在任何開啟中的對話右上角 **⋯** 選單底部，包括自動任務與會議筆記對話，也同樣提供 **刪除對話**）。用滑鼠時，指到那一列（或用鍵盤移到那一列）才會出現 **⋯**；手機與平板上一直顯示。對話標題會用滿側邊欄的寬度，放不下時才以 … 結尾。成員很多的對話會顯示前幾個成員圓點與 **+N**。

**標題。** 新對話一送出第一則訊息，就會先以它的第一行命名；接著[首席成員](#首席成員) 會在背景讀這則訊息，用它的語言替對話取一個簡短的標題（最多 60 個字元），取代第一行。你有[群組](#群組)時，這跟把它分進群組是同一次呼叫。新自動任務的對話也一樣，依它的訊息命名：兩個頁面都不用填標題。在首席成員回覆前你在標題列改的標題會保留；訊息太短、看不出對話在談什麼時，也會保留第一行。想一直用第一行，請到[設定 → 成員 → 首席成員](#首席成員)展開 **自動為新對話命名**，取消勾選。[分支](#分支對話)則以你在分支裡送出的第一則訊息的第一行命名。

以問題命名的對話會在標題列依畫面寬度顯示第一行，最多 200 個字元。在手機或平板上點標題，可以查看較長的文字或重新命名。

想要更大的畫面時，按 *Harness Relay* 旁的側邊欄按鈕即可收合側邊欄。左上角會留下一個按鈕，按下即可展開側邊欄，它的右邊是[鈴鐺](#通知收件匣)。這個選擇會記在瀏覽器中。（在手機上，側邊欄則是抽屜：按 ☰，或在頁面任何地方向右滑（快速輕滑也可以）就會打開，向左滑、輕滑或點旁邊就會收起。在已經左右捲動過的程式碼區塊或寬表格上向右滑，會先把它捲回去；在訊息框或影片上滑動不會打開側邊欄，有對話框開著或選取了文字時也不會。頁面也不會縮放：雙指或點兩下都不會放大，點訊息框時也不會自動放大。桌面、平板與手機都可以點標題列右上角的 **⋯**，再選 **釘選**、**分享**、**檔案**、**自動任務**、**團隊設定**、**預覽**、**會議**、**電腦** 或 **刪除對話**。自動任務啟用時，**⋯** 上會有藍點。手機與平板的標題列只有一行。團隊成員、模式與權限請到 **團隊設定** 查看，只有權限為 **完全存取** 時，標題旁會出現紅色標籤提醒。訊息框在輸入前只佔一行；按鈕讓輸入空間太窄時，會移到文字下方。）

### 通知與提示音

除了側邊欄的標記，Harness Relay 也能在團隊 **回覆完**（或回覆出錯；開啟[首席成員審閱](#首席成員審閱)時，則在首席成員審閱完回覆後）、以及 **需要你**（核准、確認團隊、回答問題、Harness Relay 在它的某個上限把對話交還給你，側邊欄顯示 **交還給你**，含軟預算上限、執行期間某個 CLI 帳號的登入失效，或專案有建議調整任務）的時候告訴你。在 **設定 → 通知** 開啟；每個瀏覽器、每支手機各自設定，設定只存在那個瀏覽器裡。不管這裡怎麼選，側邊欄的鈴鐺都會收著每一則，你所有的瀏覽器看到的都一樣（[通知收件匣](#通知收件匣)）。

- **登入失效主動提醒。** 在背景或多日執行期間，若某個 CLI 的登入過期且該 CLI 上沒有其他已登入帳號可接手，Harness Relay 會停止對該帳號盲目重試、在 **設定 → 成員** 將其標示為登入已失效，並送出單一去重的收件匣與推播提醒（每個帳號 6 小時冷卻期，避免定期排程重複洗版）。點擊通知會直接開啟 **設定 → 成員** 方便重新登入；重新登入或回合再次成功後，失效狀態會自動清除。

- **顯示系統通知**：第一次會請瀏覽器允許，之後會跳出系統通知，寫著對話標題或專案名稱、誰回覆了、回覆的開頭（核准則是它要執行的指令，提問則是問題，交還給你的對話則是「團隊到了上限，交還給你」與 Harness Relay 的說明，專案調整建議則是「首席成員建議調整任務」與建議項目名稱）。點一下就會打開那個對話，或專案的調整建議面板。
- **播放提示音**：回覆完是兩個音，需要你是三個音。打開時會先播一次，讓你聽聽看。瀏覽器只讓你在頁面載入後點過或打過字的頁面播放聲音，所以重新載入後，或從通知打開手機上的 App 後，要在你第一次點畫面之後才會有聲音。
- **通知我**：選擇要知道哪一種（回覆完成、需要你）。選了**回覆完成（或出錯）**，也會告訴你新的[主動提議探索](#主動提議探索)。
- **傳送測試通知**：試試看。

視窗在前景且有焦點時，你正在看的對話或專案不會通知。Harness Relay 在前景時只會播放提示音（其他的側邊欄會顯示）；分頁在背景、或視窗被別的視窗擋住時才會跳出通知。開了好幾個分頁時，只有其中一個會通知你。通知會顯示回覆的開頭，或核准要執行的指令，所以可能出現在鎖定的手機上：若要保密，可以在手機的通知設定裡，選擇在鎖定畫面隱藏通知預覽。

**在手機上，或 Harness Relay 沒開著時。** 在支援推播通知的瀏覽器上（電腦上的 Chrome、Edge、Firefox 與 Safari；Android 的 Chrome；iPhone 與 iPad 則要先把 Harness Relay [加入主畫面](remote-access.zh-TW.md#4-加到主畫面)，iOS 16.4 以上），開啟通知時也會讓那個瀏覽器訂閱推播：伺服器會透過瀏覽器的推播服務（Google、Apple、Mozilla 或 Microsoft 的）送出每則通知，內容加密，只有那個瀏覽器讀得到。所以手機鎖定時也會收到，並使用系統的通知音（關掉 **播放提示音** 時則不出聲）。瀏覽器的 Harness Relay 頁面在前景時，伺服器不會推播給它，因為頁面自己會告訴你。推播需要以 HTTPS 開啟頁面（在手機上就是 `tailscale serve` 給的網址，見[從手機使用](remote-access.zh-TW.md)），執行 Harness Relay 的電腦也要開著、能連上網路。登出一個瀏覽器（**設定 → 進階 → 已登入的瀏覽器**）也會停止它的通知。

**在桌面 app 裡**，視窗開著時會跳出通知（app 的視窗沒有推播服務）。想在關掉視窗後也收到通知，可以同時在瀏覽器裡打開 Harness Relay 並開啟通知；這樣在 app 的視窗位於前景時，那個瀏覽器也可能為同一則回覆通知你。

### 通知收件匣

側邊欄頂端、收合按鈕左邊的鈴鐺，收著團隊給你的每一則通知：回覆完成或出錯、等你核准（待送出匣裡等你的項目也是）、等你確認團隊、問你問題、自動任務的目標卡住了、Harness Relay 在它的某個上限把對話交還給你，以及專案裡首席成員建議調整任務。鈴鐺上的數字是三個分頁的精確加總——**需要你處理**＋未讀**通知**＋**探索建議**（超過 99 顯示 **99+**），顏色依目前最高優先級自動切換（有需要你處理項目為琥珀色、其餘未讀通知為紅色、未看過的新探索建議為藍色、僅剩已看過的待回覆探索建議則為低干擾中性膠囊），滑鼠移上去可一眼看到各分頁明細。通知由伺服器保存，所以每個登入的瀏覽器和你的手機看到的都是同一份，沒有開著 Harness Relay 頁面時發生的事也在裡面。不管你在[通知與提示音](#通知與提示音)怎麼選，它都會記下來：那裡只決定每個瀏覽器要跳出什麼、播放什麼。

- **按鈴鐺** 打開 **通知收件匣**，頂端以單列可左右滑動的分頁切換 **需要你處理**、**通知** 與 **探索建議** 三大分類，各分頁膠囊數字加總即等於鈴鐺數字。**需要你處理**排在第一頁，依優先序集中顯示所有待你處理的跨對話與專案項目，每項皆附繁體中文分類標籤（例如 **等你回答**、**專案訊息**、**待核准**、**調整建議**，以及成員本回合未自動重試的 **沒能完成** 回覆）；點擊任一筆 **專案訊息** 會直接跳轉至該專案頁的 **待我處理** 區段（必要時自動展開）並高亮顯示該筆項目。
- **通知**分頁膠囊只計算未讀則數（已讀紀錄會保留在清單裡直到按**清除全部**），並由新到舊列出每一則：寫著是哪個對話或專案（它現在的名稱）、多久以前、發生了什麼（「Claude 回覆完了」、「… 等你核准」、「首席成員設計好團隊了，等你確認」、「首席成員建議調整任務」…），以及一行摘要。圓點標示種類：團隊需要你時是琥珀色（包括專案調整建議），出錯是紅色，回覆完成是綠色，讀過後變成空心。未讀的以粗體顯示，標題旁也會寫著有幾則未讀。按一則就會打開那個對話，或專案的調整建議面板。
- **打開對話或專案就會把它的通知標為已讀**，但只在頁面位於前景、視窗有焦點時（回到這個視窗也算），所以你正在看的對話或專案裡的消息，頁面一看到就會標為已讀（數字可能會短暫出現一下）。
- **全部標為已讀** 與 **清除全部** 僅顯示於 **通知** 分頁底部（**需要你處理** 與 **探索建議** 分頁不顯示）；**清除全部** 會先詢問。
- **可以探索的主題。** 除非你關掉了[主動提議探索](#主動提議探索)，首席成員提議的主題會在 **探索建議** 分頁裡等你，每則都有 **探索** 與 **沒興趣**（已替你探索的則有 **開啟對話**）。這些待回覆建議會計入鈴鐺總數；只有切換檢視 **探索建議** 分頁才會將未看過的標為看過（在 **通知** 分頁按 **全部標為已讀** 不會影響探索建議），僅剩已看過的建議時徽章會從藍色轉為低干擾的中性膠囊，直到你探索或標為沒興趣。
- **側邊欄收合時**，鈴鐺在左上角、展開側邊欄按鈕的右邊。**在手機上** 它在側邊欄的第一列，☰（**開啟選單**）上會依優先級顯示小圓點：有對話等你決定或「需要你處理」有項目時是琥珀色、其餘未讀通知是紅色、未看過的探索建議是藍色（僅剩已看過的待回覆建議時保持安靜），名稱也會列出各類數量，抽屜收著也看得到。抽屜寬度是螢幕的 85%，最多 320px。

最多保留最新的 200 則，刪除對話或專案（以及專案改回一般群組）時，它的通知也會一起刪除。一兩秒內就回答的核准或問題可能不會記下來：那時它已經不需要你了。

### 釘選的對話

對話、一般群組與專案都可以釘選到側邊欄最上方。打開對話或進入專案頁時，可直接點標題左側的圖釘按鈕（對話也可點右上角的 **⋯ → 釘選**），或在側邊欄任何對話、群組、專案列的 **⋯** 選 **釘選**。用滑鼠時，也可以把游標移到該列，按左上角的圖釘；手機與平板上這個圖釘只在釘選之後才顯示。已釘選的項目會一起列在專案與群組上方的 **已釘選**，最後釘選的在最上面，同時也留在原本的區段裡。已釘選的群組與專案在 **已釘選** 內預設收合以保持精簡，點箭頭就能原地展開裡面的對話。原本斜放的圖釘會立起來並變成黃色，兩處都會一直顯示。在任一個 **⋯** 選 **取消釘選**，或點任一列的黃色圖釘，即可移出 **已釘選**。

- **順序與拖曳排序**：已釘選的項目在對話有新回覆時不會換位置：最後釘選的在最上面，你也可以直接拖曳已釘選的對話、群組與專案任意調整順序（觸控與鍵盤可用 **⋯** 裡的 **上移**／**下移**）。釘選分支對話時，它會單獨列在那裡，不帶上它前後的對話。
- **存在伺服器上**：每個瀏覽器與手機看到的釘選與自訂順序都一樣；釘選不會把對話移到別的群組，也不會改變它在其他對話之間的位置。
- **一直都在**：**已釘選** 和 **專案**、**群組**、**對話** 一樣是一段：沒有釘選項目時也在最上面，也不能收合。

### 群組

群組用來整理不在專案裡的對話，裡面的對話之間不分享任何東西（想把一個複雜任務拆成數個子任務（對話）一起做，用[專案](#專案)）。在 **新對話** 旁的 **▾** 選 **新群組**（側邊欄或首頁都有），群組名稱輸入框會覆蓋原本整個 **新對話** 按鈕（下方的 **搜尋** 留在原位），輸入名稱後按 Enter（按 Escape 或 × 可回到 **新對話**）。群組列在 **群組** 底下，依建立順序（或你拖曳調整後的自訂順序）排列，每個群組的對話列在它底下，名稱那一列寫出有幾個對話，沒有對話時寫 **還沒有對話**；最後是預設群組 **對話**（一定存在）：不屬於任何群組的對話都在這裡。

- **拖曳調整排序**：用滑鼠即可在五大範圍內拖曳改變位置——**已釘選** 之間、**專案** 之間、**群組** 之間、同一群組或專案內的對話之間（同專案內排序絕不彈出移進／移出專案確認框），以及 **對話** 區段內的獨立對話之間。拖曳時會顯示藍色插入線標示落點，自訂順序會保存於伺服器並同步至所有裝置；手機、平板與鍵盤使用者可在各列的 **⋯** 選 **上移** 或 **下移**。
- **移動對話**：把對話拖到其他群組、專案或 **對話** 上。拖曳時，每個可以放的地方都會加上外框，指標所在的那一個會寫 **放開就移到這裡**（專案寫 **放開後先確認**：見[專案](#專案)）。也可以在對話的 **⋯** 選 **移到…**：它會列出你的專案、群組與 **對話**，目前所在的那一個打勾（**返回** 回到上一層選單）。手機與平板無法拖曳，請用 **移到…**。
- **自動分類**：你有群組時，新對話送出第一則訊息後，首席成員（[設定 → 成員 → 首席成員](#首席成員)）會在團隊回覆的同時讀這則訊息，把對話放進最適合的群組，和[替它命名](#對話列表)是同一次呼叫；決定前對話會顯示 **分類中…**。都不適合就留在 **對話**。每個對話只會自動分類一次，你已經自己移動過的對話（不論是親手移動，還是用下面的建議）不會被移走。沒有任何群組時不會分類。
- **請首席成員整理**：**群組** 旁的 **⋯**（有對話之後才會出現）裡有 **請首席成員整理群組**，會打開 **整理群組**。想的話可以說說要怎麼分（例如「依客戶分組」；也可以留空），再按 **取得建議**（或按 ⌘/Ctrl+Enter）。首席成員會讀你的群組和對話的標題，不讀訊息內容：每一串[分支](#側邊欄裡的分支)只算一個（整串會一起移動），最多是最近用過的 300 個。它會建議要**新增群組**（只為好幾個對話共有的主題新增，名稱用多數標題的語言，不會跟現有的群組或 **對話** 重複，群組總數最多 50 個）、要**重新命名**的群組（你要求時，或名稱已經說不出裡面是什麼時），以及要**搬移對話**到它該在的群組或 **對話**；放得好的、或從標題看不出來的對話會留在原地。它的說明會講為什麼，並顯示花了多少時間與費用。每項建議都有一個勾選框，預設全部勾選：取消勾選你不要的（**全選**、**全不選**）。要搬到某個新群組、而那個新群組被取消勾選時，這項搬移就做不到，會註明要先新增它。**套用 N 項** 會一起套用勾選的建議；在那之前什麼都不會變，其他的也都不會變。這樣搬移的對話算是你自己移動的：首席成員不會再替它分類。**重新建議** 會再問一次；按 **停止** 或關閉對話框就會停下首席成員，它在自己的空資料夾裡以唯讀執行。
- **釘選、排序、重新命名或刪除群組**：在群組那一列的 **⋯** 選 **釘選**／**取消釘選**、**上移**／**下移**、**重新命名群組** 或 **刪除群組**（用滑鼠時，指到那一列才會出現；手機與平板上一直顯示）。刪除群組時會先確認：裡面的對話會移回 **對話**；勾選 **一併刪除裡面的 N 個對話** 時，對話會一起刪除（它們的紀錄與還沒套用的修改都無法復原；成員正在工作的會先停下；工作資料夾裡的檔案不會刪除）。群組名稱不能重複，不能叫 **對話**，也不能叫以前的 **其他**。
- **收合群組**：按群組名稱或它前面的箭頭。收合的群組會顯示其中最需要注意的對話狀態圓點（等你處理、回覆中、出錯、新回覆）。收合狀態會記在瀏覽器中。

#### 側邊欄裡的分支

[分支](#分支對話)出來的對話，會列在寫出你分支的那則回覆的對話底下、稍微往右縮，左側有一條線；它自己的分支再列在它底下，先建立的在上面。分支最多縮排三層：更深的不再往右縮，標題前改加 ↳。

- **一串分支在同一個群組**：一個對話、它的分支、分支的分支……會一起待在同一個群組（其中最早建立的那個對話所在的群組）。移動其中任何一個（拖曳或用 **移到…**，它下面會寫出這件事），整串都會一起移動；拖曳時整串會一起變淡。首席成員只會分類它們最源頭的那個對話。
- **順序**：整串分支在群組裡的位置，依其中任何一個對話最近的動態排列；同一個對話底下的分支則維持建立的順序。
- **展開或收合分支**：有分支的對話會有一個按鈕，顯示分支圖示和底下有幾個對話；按一下收合，再按一下展開。收合時按鈕會加上外框，並顯示其中最需要注意的狀態圓點。收合狀態會記在瀏覽器中。開啟被收合藏起來的對話（新的分支，或用搜尋找到的對話）時，會自動展開。
- **刪除**：刪除對話時，從它分支出去的對話都會保留（確認視窗會說有幾個）。它們會留在原本的位置，列在它原本的標題底下，標題後面加上 **（已刪除）**，不能點；等底下一個都不剩時，這個標題也會消失。刪除一串分支中間的對話時，其餘的對話也仍然待在同一串。
- **搜尋**結果會在分支圖示後面寫出它是從哪個對話分支出來的。

<a id="任務群組"></a>

### 專案

專案把一個複雜任務拆成數個子任務（對話）一起做。專案頁將每項分工列在「任務」。每個任務都有自己的團隊和對話紀錄；這些對話共用專案的目標、一個卡片看板、成員彼此傳的訊息，以及專案資料夾（每個對話的團隊改的是自己的副本，一個 git worktree），其他一概不共用。一個任務大到一個對話做不完，或它的幾個部分需要不同的團隊或資料夾時（一個對話整理會議筆記、一個寫摘要、一個寄出），就適合用專案。一般[群組](#群組)只用來整理不在專案裡的對話。

![新專案表單中，專案目標與專案資料夾的說明各在標題下方。目標已附上需求文件，資料夾欄位有建議路徑。](../site/assets/media/docs/conversations-project-goal-zh-TW.webp)

- **建立專案**：在 **新對話** 旁的 **▾** 選 **新專案**（側邊欄或首頁都有）：它和新對話、新自動任務一樣打開成一頁（說明後面有 **更換首席成員 →**），寫到一半去看別的頁面（設定也一樣，按 **返回新專案草稿** 回來；建立中離開的話，這一行會變成 **開啟已建立的專案**），回來時內容還在。寫下 **專案名稱** 和 **專案目標**（清楚說明想達成的成果、預期產出、對象或排程頻率，並可先在專案資料夾放好背景資料或於下方附上檔案供成員後續讀取、協助規劃任務；兩個都要寫），確認 **專案資料夾**（見下一點），並在 **更多設定** 中確認專案新任務預設的 **檔案權限**（預設為 **替我核准**，套用於專案規劃、調整建議新增與「新任務」建立的任務）以及其下方的 **團隊回答後，請首席成員審閱回覆** 勾選框（預設不勾選，勾選後專案之後開始的新任務預設啟用首席成員審閱），再按 **建立專案**：會打開需求釐清對話或專案頁。在 **怎麼開始** 選 **首席成員規劃任務，我先看過**（專案頁的「任務」上方會出現它的規劃：它打算怎麼做，以及一到多個對話，各自負責什麼和第一則訊息，可以展開來看；你可以先看過、勾選，或直接編輯調整任務規劃後再開始——取消勾選不要的，再按 **開始**；想自己改哪一個，按它右上角的鉛筆，在框裡直接改標題、負責什麼、第一則訊息和依賴的任務，再按 **儲存**（Esc 取消；改了標題，依賴它的任務會跟著改，其他任務的內容提到舊標題時，預設也一起換成新標題，但只換真的指這個任務的地方：不換別的任務標題裡的同樣文字，也不換英文等以空格分詞的長字裡的一部分；正在改時 **開始** 會先停用，因為開始的是儲存後的規劃；改的同時規劃有了變化（另一個頁面或你剛存的另一個任務），你沒動過的欄位會換成新內容，你改過的保留）；或寫下想怎麼調整、按 **重新規劃**，或按 **不用了**）、**首席成員規劃任務，直接開始**（規劃好就開始，每個對話的團隊由首席成員組），或 **我自己建立任務**。每次都預設 **先與首席成員對話釐清需求，再規劃任務**（也可在 **更多設定** 改選 **首席成員規劃任務，我先看過**、**首席成員規劃任務，直接開始** 或 **我自己建立任務**）。不論選哪一種，你都可以隨時在專案裡開新對話，或介入任何一個對話。也可以把現有的群組轉成專案：在群組的 **⋯** 選 **轉成專案**，寫下目標、選擇專案資料夾、預設檔案權限與是否勾選 **團隊回答後，請首席成員審閱回覆**（再次轉成專案時會帶入之前的目標、資料夾、預設權限與首席成員審閱設定），再選 **怎麼開始**，建立後會直接打開需求釐清對話或專案頁。若群組裡還沒有對話，提供與 **新專案** 相同的四種開始方式（預設 **先與首席成員對話釐清需求，再規劃任務**），首席成員會參考目標、附加檔案與專案資料夾目前的檔案內容規劃任務；若群組裡已有對話，則提供 **首席成員規劃與調整任務，我先看過**（預設）與 **我自己管理任務**——選先看過時，專案頁會直接展開 **專案調整建議**，由首席成員參考專案目標、專案資料夾與附加檔案內容以及既有對話紀錄，提出調整既有任務分工或新增任務的建議，由你勾選套用。**轉成專案** 會說明群組裡的對話會有什麼改變。專案裡的對話從下一回合起就是它的線。
- **先對話釐清需求與完整需求規格**：新專案與空白群組在 **怎麼開始** 預設選擇 **先與首席成員對話釐清需求，再規劃任務**。Harness Relay 會直接開啟一個一對一「需求釐清」對話，預設以 **替我核准** 在獨立隔離的專案 worktree 運作（常規檢視指令會依專案目標自動審查放行、不反覆打斷你，同時不超過專案權限上限，若資料夾拒絕編輯模式則自動退回**唯讀**；絕不將變更分享進專案資料夾，會自動跟隨設定中的首席成員切換，只有首席成員因此不顯示「改問全隊」切換列，也不會每回合跳出任務審核），由首席成員先檢視專案資料夾與附加檔案、透過問答對齊範圍、非目標、限制與驗收標準。須先回答首席成員提出的釐清問題後，才會開放整理目標與規劃任務；討論定案後，按輸入框上方的 **整理目標並規劃任務** 會直接於背景整理目標與規格、不跳出等待視窗——整理過程中你可以繼續工作或切換到其他畫面（只有明確在橫列按 **停止整理** 才會取消）。切換到其他畫面時，頂端狀態列會即時顯示整理進度；整理完成（或失敗）後不會突然彈窗干擾，只會在橫列切換為 **檢視並儲存** 並透過頂端橫幅、通知收件匣與系統／推播通知提醒，點任何一個入口都能直接打開檢視與儲存畫面（草稿會保留到你儲存或捨棄為止，重整頁面或跨分頁也不會遺失）。開啟後即可直接以排版好的 **預覽** 檢視純文字專案目標與完整需求規格（不需要懂 Markdown；需要微調時可切換至附友善排版工具列的 **編輯** 模式，或一鍵 **移除規格／復原**），確認儲存後即可回到專案頁規劃任務；回到專案頁後點選 **需求規格** 膠囊即可直接排版閱讀（頁尾提供下載檔案）。整理儲存且規劃等待確認時，需求釐清列會更新為 **前往確認規劃**（並保留次要的 **重新整理目標**）；一旦確認規劃並建立執行任務後，需求釐清列會切換為 **需求釐清已完成** 並直接提供 **前往調整任務**，點擊後會開啟專案頁並將 **調整任務** 畫面置中顯示於螢幕中央（適用所有尺寸裝置），且對話閒置時會收起下方輸入框與重試／編輯重送按鈕（仍保留複製、朗讀、側邊追問、分享與分支對話），讓後續需求與分工異動統一由專案頁的 **調整任務** 處理，不與需求釐清流程重複。若直接規劃時首席成員發現關鍵模糊處，規劃卡也會列出 **這次規劃的假設**、**建議先釐清的問題**，以及 **改與首席成員對話釐清** 按鈕，一鍵帶著這些假設與疑問轉進需求釐清對話（若專案原本已有需求釐清對話，會直接跳回原對話繼續，不會建立重複的第二個需求釐清對話）。
- **任務人工審核**：在 **怎麼開始** 下面，選專案在任務完成後怎麼往下進行。**每個任務完成就自動往下進行**（第一項且為預設）：不逐一審核，訊息立刻送出，依賴它的任務在它完成後開始（但若在專案資料夾裡工作的上游任務仍有未分享的修改且有下游任務在等，Relay 會先暫停交還給你，待分享到專案後自動啟動下游）；成員寫入的**專案工作狀態帳本**會直接生效，首席成員自動提出的任務調整建議（新增任務、重開卡片、傳訊推進任務與微調非使用者親寫的分工）也會自動套用，而**專案目標**、**需求規格**與**你親寫的任務分工**仍會先等你確認。**每個任務完成先通知我審核，確認後才往下進行**（第二項）：任務完成一回合、沒有要問你的事時，你會收到通知（*任務完成了，等你審核*），側邊欄上這個任務顯示 **等你審核**，專案頁的 **待我處理** 也會列出它。它傳給其他任務的訊息會先保留（看板與它回覆的專案卡片上寫 *等你審核後送出*），依賴它的任務也先不開始，成員寫入的**專案工作狀態帳本**與首席成員提出的任務調整建議也會先等你確認。如果從你上次確認以來，它寫給專案的內容有沒送出或沒套用的（例如訊息太長），或是 worktree 裡仍有尚未分享到專案資料夾的修改，那則說明以及 **待我處理** 和任務列裡 **確認，往下進行** 旁邊都會有一行提醒，因為直接確認會讓後續任務在沒有這些內容／檔案的情況下往下進行。看過結果後，在對話裡那則說明下方，或在 **待我處理** 按 **確認，往下進行**：訊息送出（被指名的任務會開始一回合），依賴它的任務也開始。要修改的話，直接在那個任務的對話裡說，它完成後會再問你一次。不論哪一種，等待中的任務在依賴完成後會自動開始（任務列寫 *等「…」完成後開始*、*等你審核「…」後開始*，若自動啟動失敗或上游卡關會在 **待我處理** 列出並提供 **重試啟動**；點進等待中的對話時，輸入框上方會顯示預定第一則訊息的預覽與 **現在依原規劃開始**／**捨棄原規劃**，直接發送自己的訊息前也會先確認）。在有這個選項之前建立的專案會自動往下進行。
- **任務之間的訊息**：一則專案訊息（以及分享的摘要，其他任務會把它當成一則訊息收到）最多 4,000 字，卡片標題 200 字、說明 2,000 字，任務負責什麼 300 字，一則回覆最多 10 個專案區塊（分享不算）；Harness Relay 不會截斷後送出或套用。專案訊息也可附上選填的結構化交接中繼資料（`owner`、`criteria`、`scope`、`open_questions`、`risks`、`artifact`/`version`），在**專案訊息**與接收任務的提示詞中以精簡標籤呈現；將成果分享到專案資料夾時，Relay 會自動附上已驗證的 git commit ref 與變更檔案數。成員寫得太長、寫的區塊無法取出（在清單、引用或句子裡、沒有結尾標籤、裡面有程式碼，在沒結尾的程式碼區塊之後，或聊天可能把它顯示成程式碼的地方），或分享沒能完成時，會在同一則回覆裡馬上請它重寫（只是提到、沒放在反引號裡的標籤，它回一句不用重寫就好，卡片上那一行會拿掉）：對話在專案資料夾工作時把細節寫成檔案分享到那裡，否則分成幾則訊息；訊息指名的任務會等重寫完才開始。回覆的專案卡片會列出沒送出或沒套用的內容和原因，太長的收在 **顯示它寫的內容** 底下；如果還是沒做到，或回覆在那之前停止或失敗，會有一則說明告訴你，成員也會在下一回合知道。
- **專案設定**：專案頁會顯示專案目標（超過 5 行時預設收合並顯示 **顯示完整目標**／**收合目標**，與對話中成員回覆一致），並在日期旁顯示檔案權限、首席成員審閱與任務人工審核。右上角 **檔案** 旁的 **專案設定** 會像對話的團隊設定一樣從側邊打開面板，可以一起修改專案名稱、專案目標、**專案資料夾**的額外資料夾（第一個主資料夾鎖定不變，額外資料夾可在所有任務閒置時隨時新增或移除；移除含未分享修改的資料夾會先請你確認）、預設檔案權限、**團隊回答後，請首席成員審閱回覆**、選用軟預算上限、怎麼開始與任務人工審核；每一欄下面都有一行說明修改對接下來的任務有什麼影響。新名稱從各任務成員的下一回合起生效；新增或移除額外資料夾會立刻同步到專案內每個任務、檔案面板與應用程式預覽；已有任務的專案改了目標，會請首席成員檢視一次分工（進行中的任務不會被打斷，下一回合起看到新目標）；新的檔案權限與首席成員審閱預設只套用在之後開始的任務；改了怎麼開始，首席成員會依目前的目標規劃任務（已有任務時改為提出調整建議讓你決定）；任務人工審核改成自動往下進行時，所有等你審核的任務會立刻視為確認，待確認的**專案工作狀態帳本**條目會直接生效，待審核的自動任務調整建議也會自動套用，改成審核則從下一個完成的任務開始。
- **專案目標範例**（先把背景文件放進專案資料夾或直接上傳附件，成員能更準確地規劃與分工）：
  - *搭配參考資料的專案交付*：「參考專案資料夾裡的新品需求簡報與訪談紀錄，拆解撰寫產品頁文案、檢視風險點，以及整理給產品團隊的上線檢查清單。」
  - *直接安排定時自動任務*：「每天早上 09:00 彙整專案資料夾裡最新的進度與待確認事項，整理成早報給我；並幫這個專案安排每日定時自動任務。」當專案目標需要定時執行時，任務成員可在回覆中直接提議自動任務；提議會列在專案頁的 **待我處理** 等你確認，建立後即顯示於專案首頁的 **自動任務** 區塊。
- **帶著技能開始**：在目標開頭打 `/` 挑技能，專案就會從一個用這些技能送出目標的任務開始，取代你選的開始方式（見[用 / 挑技能](#用--挑技能)）。
- **調整進行中的分工。** 成員傳出專案訊息或更新卡片時，可能觸發首席成員自動檢視。採用預設的**每個任務完成就自動往下進行**時，自動檢視產生的任務調整（新增任務、重開卡片、傳訊推進任務與微調非你親寫的任務分工）會自動套用，只有**調整專案目標**、**調整需求規格**或改動你親寫的分工會留在待確認清單等你核准；手動點開「調整任務」請求檢視，或選用「手動審核」的專案則一律先列出建議由你勾選套用。如果客戶在會議裡改了需求，或兩個任務正在互等，可在「任務」標題旁打開「調整任務」，寫下狀況後請首席成員調整任務；首席成員除了建議新增任務、調整分工、重開卡片或傳訊推進，也能一併提出**調整專案目標**與**調整需求規格**，讓目標、規格與任務保持一致不矛盾。如果是專案目標本身改變，也可在專案頁右上角的「專案設定」修改。專案已有任務時，儲存新目標也會觸發一次檢視。有待確認的調整建議時，也會同時出現在專案頁的 **待我處理**（按 **檢視建議** 展開面板）和[通知收件匣](#通知收件匣)（點通知會打開專案並展開調整建議）。讀完每項建議的原因後，可逐項勾選或按上方**全選／取消全選**一鍵勾選全部建議，再按套用。例如，首席成員可能建議新增結帳驗收任務、同步更新專案目標與需求規格，同時重開已完成的付款測試卡。各項建議可以分別採用；重開的卡片會移到「進行中」，完成比例也會更新。
- **繼續專案規劃**：開始勾選的任務時若中斷，可在專案頁按 **重試**。Relay 保留已建立的任務，只補送尚未送達的第一則訊息。規劃本身中斷，或舊版開始任務後未完成時，先看專案裡有哪些任務，再選 **重新規劃**。
- **專案資料夾**：專案可以設定一個主資料夾與零個或多個額外資料夾（合計最多 8 個），「新專案」和「轉成專案」都會在 **專案資料夾** 讓你選。你選之前，它會建議一個以專案命名的新主資料夾（在你預設的工作資料夾裡，或預設資料夾所在的 git repository 旁邊），建立專案時一起建立；也可以像新對話的 **資料夾** 那樣在同一欄輸入或加上多個額外資料夾，還不存在的會在你確認後建立。每個資料夾都必須是各自獨立的 git repository 頂層，且彼此不能重複或互相包含；多個專案可以共用相同的資料夾。主資料夾只能設定一次，額外資料夾則可在建立後隨時到 **專案設定** 新增或移除（須等所有任務閒置；移除含未分享修改的資料夾前會先請你確認）。專案裡每個對話都共用整組專案資料夾（團隊設定以唯讀鎖定標籤列出它們）：每個對話的團隊改在自己對各個專案資料夾的 git worktree 裡修改（對話檔案面板裡的 **這個對話的 worktree**），分享時一次原子性（all-or-nothing）檢查並寫回所有有變動的資料夾。成員讀得到所有專案資料夾（在 macOS 和 Linux 上不必問你），但只寫自己對話的 worktree，讀不到其他對話的 worktree，也讀不到各專案資料夾裡檔名表示存著密鑰的檔案（`.env`、金鑰與憑證、`credentials.json`…）。專案頁在目標下方列出所有專案資料夾，右上角 **檔案** 與應用程式預覽也能切換瀏覽全部專案資料夾。在資料夾功能之前建立的專案沒有資料夾也照常運作，專案頁上有 **設定專案資料夾**。
- **把成果分享到專案**：變更要等對話分享，才會進到專案資料夾。成員在它負責的部分可以讓其他對話接著做時分享，回覆的專案卡片會寫出分享了什麼（*分享到專案資料夾：2 個檔案*，附上檔案），或為什麼沒有；你也可以在專案頁「任務」裡那個對話的那一列（在 **列表** 裡，或在關聯圖點選它展開的任務詳情抽屜裡；它有尚未分享的修改時），或對話裡團隊最新一則回覆的修改卡上（其他對話在這裡是 **套用到資料夾**），按 **分享到專案** 自己分享，結果寫在按鈕旁邊。Harness Relay 每次分享、還沒寫入專案資料夾前都會先檢查：檔名表示存著密鑰的檔案，或某一行裡有金鑰、或有這個對話的 `.env` 檔、它的 CLI 拿到的設定、你為它的資料夾儲存的密鑰裡的值，就會擋下；專案在這段期間也改了同樣的幾行，或另一個（不在專案裡的）對話正在改專案資料夾時也會擋下；對話設有[團隊檢查](#團隊檢查)時，也會先在隔離的候選副本上檢查受保護路徑、應用程式預覽與檢查指令（絕不會先寫入未驗證的變更到專案資料夾），若檢查／測試設定檔變動而尚未經你確認，或任一阻擋檢查未通過，就會拒絕；被擋下時什麼都不套用。只有你能決定覆寫——成員永遠不行：專案頁與對話中的檢查卡片會列出發現的問題，讓你確認越過密鑰、在設定檔異動時按 **確認後執行指令，通過就分享**，或在檢查未通過時針對完全相符的已檢查版本按 **仍要分享**（worktree、專案資料夾或檢查規則一旦再變動，舊覆寫便失效）。分享了的變更會進到專案資料夾，並以一則專案訊息告訴其他對話。分享後對話的 worktree 保留下來，並和專案同步。每個對話下一回合開始時，專案的變更會先帶進它的 worktree；那個對話也改了同樣的幾行時，它的成員會被告知自己整合後再分享一次。
- **檔案**：專案頁右上角的 **檔案** 顯示專案資料夾，只能看。對話的 **⋯ → 檔案** 打開時在專案資料夾，團隊寫過之後，資料夾選單裡會有 **這個對話的 worktree**；你在專案資料夾裡做的修改，各對話下一回合就會拿到。
- **在側邊欄**：專案列在 **專案** 底下、群組上方，新的在最前面（建立新專案後清單會捲回頂端讓它看得到），名稱前有看板標記，它的對話列在它底下。按專案名稱打開專案頁；看板上有卡片後，那一列會寫出完成了幾張（*1/5*）。名稱前的箭頭展開或收合它的對話，它的 **⋯** 有 **新任務**、**重新命名專案**、**改回一般群組** 和 **刪除專案**。
- **在專案裡開新任務**：專案頁「任務」右邊的 **新任務**，或專案 **⋯** 裡的同一項，會打開任務表單，標題寫著專案的名稱（*專案「…」的新任務*），也不顯示範例問題。對話一開始就在專案裡，不必經過提醒（它還沒有任何內容），所以第一回合就知道專案的目標和看板；有資料夾的專案裡，它在那個資料夾裡工作，除非你另外選，否則套用專案預設的檔案權限（預設 **替我核准**），團隊在自己的 worktree 裡修改。
- **任務依賴的任務**：問題下方的 **依賴的任務（選填）** 列出專案裡的其他執行任務（不含需求釐清對話）：勾選這個任務要先等哪些任務的結果，並可勾選 **等所選依賴任務完成後再自動送出第一則訊息**（限純文字首則訊息）讓它等上游完成後自動開始。關聯圖馬上就會畫出來，雙方的成員也都會知道。之後可以從任務的 **⋯** 選 **編輯依賴的任務** 修改（列表或關聯圖的詳情裡都可以）。已經依賴這個任務（直接或經過其他任務）的任務不能選（*它依賴這個任務*）：任務不會互相等成一圈。最多 10 個。首席成員規劃專案的對話或建議新任務時，也會標出每個依賴哪些（對話下方的 *依賴：…*）；規劃裡只算你會開始的對話。首席成員規劃任務或檢視調整建議時，等待狀態橫幅會置頂固定在專案頁最上方（捲動時持續可見）方便確認進度或按 **停止**。任務移出專案時，它依賴的和依賴它的都會一起移除。
- **移進移出對話**：和一般群組一樣，把對話拖到專案上（會寫 **放開後先確認**），或在對話的 **⋯** 選 **移到…**。對話移進或移出專案前一定會先提醒你：移進時，它的成員會看到目標、看板，以及其他對話的標題和負責什麼，能傳訊息給它們、改看板，它的對話內容也可能被寫進其他對話讀得到的訊息或卡片，所以有不該分享內容的對話不要移進來；移出時，它的成員不再收到專案的內容，它負責的卡片變成尚未納入任務，負責什麼的說明會清掉，成員已經讀過的內容仍留在它的對話裡。按 **移進專案** 或 **移出專案** 繼續；同一串分支會一起移動，按 **取消** 就留在原處。有資料夾的專案裡，移進來的對話等它的成員做完後，就改在專案資料夾裡工作：舊資料夾中 git 不忽略的檔案會放進它團隊的 worktree，可以分享（`.env` 和 `node_modules/` 留在原處，舊資料夾也不會改動）；它其他的工作資料夾會拿掉。移出的對話繼續在專案資料夾裡工作，之後就是直接寫入那裡的一般對話。首席成員不會把對話移進或移出專案，不論是替新對話分類，還是建議怎麼整理群組。從專案裡的對話分支出去的對話也會加入專案（建立前分支的對話框會先說明）；從它開的 **新議題**，以及自動任務每次開的新對話則不會，會放在 **對話**，需要時再自己移進去。
- **成員會做什麼**：每位成員在下一回合得知專案：目標、這個對話和其他對話各自負責什麼，以及看板。它可以傳訊息給另一個對話（或全部）、新增卡片（可附一行說明）和移動卡片，你還沒寫時也能說明自己的對話負責什麼；它的回覆會列出做了什麼，並附上 **看板** 連結，打開專案頁的看板。你寫的卡片說明不會被成員蓋掉。傳給某一個對話的訊息，在那個對話的團隊沒在工作時，會在寄件的回覆做完後（它分享的內容已經進到收件的對話）讓它開始讀並接著做；Relay 會為此在那個對話送出一則訊息，對話裡有標籤標示。沒有你的訊息時，一個對話最多這樣連續自動觸發三次（之後為避免無限循環會先暫停並標為 **交還給你**，新訊息先保留，你可以直接在對話的說明下方或專案頁 **待我處理** 按 **立即處理待讀訊息**，或傳訊息讓團隊繼續），且檔案權限較低的任務傳訊息給權限較高的任務時絕不自動喚醒（例如唯讀任務傳給可編輯或完全存取任務，會改為暫停並標為 **交還給你**，讓你檢視訊息後再按 **立即處理待讀訊息** 或回覆），而且在等你回答、你停掉它最新的回覆之後，或 Harness Relay 在它的某個上限把它交還給你之後（**交還給你**），不會自己開始：訊息會等到下一回合。有問題在等你時，可在專案頁按 **前往回答**。傳給全部任務的訊息，等各對話下一回合才讀到。任務正在工作時，你仍可在專案頁指名傳給它，等這回合結束後讀取；就算它已連續自動啟動三次也適用。成員寫在這裡的密鑰會先遮掉（*[redacted]*），所以它從檔案讀到的金鑰只留在它自己的對話：各家格式的金鑰（`sk-…`、`ghp_…`、`AKIA…`）、私鑰與 Bearer 權杖，以及這個對話的 `.env` 檔（工作資料夾裡不論深度；不含 `.env.example`、`.env.test`，也不含安裝的套件裡的）、它的 CLI 拿到的設定、你為它的資料夾儲存的密鑰裡的值，照值比對。成員為測試自己編的密碼（`password: test123`）會照原樣傳。回覆的卡片會寫出遮了幾個，成員也會被告知：別的對話需要憑證時請你提供，你在看板上寫的照原樣保留。不在這些地方的密鑰（例如只在對話裡打過的）認不出來，所以處理密鑰的對話最好別放進專案。
- **專案裡的完全存取**：完全存取沒有沙箱，所以對話的成員會讀得到其他對話的 worktree、能直接改專案資料夾，分享時的檢查也擋不住。它的團隊設定（以及專案裡的新對話）在你選它之前會先問。
- **專案頁**可從側邊欄的專案名稱或任務上方的專案連結開啟；回覆裡的 **看板** 連結會直接打開到看板。新增卡片追蹤工作；**已完成**欄位的卡片會顯示信任標章，區分**自行回報**（由 agent 標記完成）、**系統已驗證**（由通過的團隊檢查或分享至專案的 commit ref 佐證）與**使用者已核准**（由你透過任務人工審核或直接在已完成卡片上點選**核准**確認）；接收端成員在提示詞中也會看到這些信任標記，避免將自行回報與系統驗證或使用者核准混淆。按卡片上的鉛筆可修改標題、說明、狀態與負責任務，再按 **儲存**。按垃圾桶會先詢問是否刪除。每張卡片以本地時間顯示建立與更新時間，在欄內捲動可查看更多卡片。**任務** 的 **列表** 每個任務一列，列出分工、負責卡片（含各狀態張數與每張卡片的狀態膠囊，點選卡片可跳到下方看板並高亮顯示）與待讀訊息（在關聯圖點選任務，也會在任務詳情抽屜裡顯示它那一列）；在任務右上角的 **⋯** 選 **編輯任務分工**，按 Enter 或 **儲存** 才會寫入。任務對話開頭的置中說明會同步顯示新分工。成員會在下一回合讀到新分工，目前進行中的工作會繼續，閒置任務也會保持閒置。點任務列外會取消這次編輯。任務閒置時可在該列的 **⋯** 選 **立即處理待讀訊息** 來開始一回合。任務在等你決定時，該列會提供前往任務的連結。有專案資料夾時可按 **檔案** 查看，任務有尚未分享的修改時會出現 **分享到專案**。
- **任務關聯圖**：**任務** 預設顯示 **關聯圖**（三種顯示方式 **關聯圖／辦公室／列表** 的第一個），看任務之間怎麼合作；**辦公室** 呈現專案的即時 2.5D 虛擬辦公室子空間；**列表** 一次列出每個任務的那一列。一個任務指名傳專案訊息給另一個、新增或最後修改了另一個負責的卡片、是另一個的分支（只有這層關係時畫成虛線），或依賴另一個（還沒有往來時畫成圓點線，一設定就畫），兩者之間就有一條線。箭頭指向收到或等待的任務，雙方都有時兩頭都有箭頭，往來越多線越粗。每個任務排在它依賴的、或先找上它的任務右邊，手機上和電腦上一樣分欄：圖比它的範圍大時（最高 560 像素），就在圖裡左右、上下捲動（用滑鼠左右捲動：按住 Shift 轉滾輪，或用觸控板），還有內容的那一邊會淡出，頁面本身不會左右捲動。任務方框上會寫出有幾則訊息在等它（指派給它的卡片都完成、它閒置、上一回合沒有失敗、沒有排隊的訊息也沒有等你決定的事時改成灰色，它那一列寫 *已完成 · 5 則新訊息留到它下一回合*：它是做完了，不是落後沒讀；**立即處理待讀訊息** 仍然會讓它開始那一回合）；團隊有尚未分享到專案的修改時，也會寫 *未分享的修改*；有指派卡片時，方框底部還會顯示分段狀態進度條、完成比例，詳細模式還會列出優先預覽的卡片狀態和標題。專案任務變多時，關聯圖上方工具列提供 **全部／未完成／需注意** 狀態快篩（已完成的需求釐清對話僅保留於 **全部**，不會出現在 **未完成** 與 **需注意**，也不會累積執行任務的廣播未讀數）、**精簡／詳細** 節點密度切換（7 個以上相連任務預設精簡）、縮放與一鍵 **全覽**、空白處拖曳平移（`Ctrl`/`⌘`＋滾輪可縮放），以及 **放大檢視** 滿版畫布（電腦與寬平板上，任務詳情並排在右側而不遮住關聯圖）。滑鼠移到或點選任務時會高亮整條上下游關聯鏈，在任務詳情裡按 **只看相關任務** 即可只重排該任務的上游與下游脈絡。點選任務會凸顯它的關聯鏈，在電腦與平板從右側展開任務詳情抽屜（手機上則比照使用導覽由下往上滑出），顯示它在列表裡的那一列（帶底線與右側箭頭的標題連結可直接開啟任務，**⋯** 裡有列表的動作，點擊帶底線與右側箭頭的負責卡片會收合抽屜並跳到下方看板）、它依賴的、依賴它的，以及它傳給誰、誰傳給它（每個關聯任務同樣附底線與右側箭頭），可從那裡原地切換到另一個任務，關聯圖會同步捲到它。還沒有任何線的任務另外列出。傳給全部任務的訊息和你的訊息不畫。每次開啟專案頁都一律預設顯示 **關聯圖**。
- **專案進度**顯示完成卡片占全部卡片的百分比，以及待辦、進行中、卡住、完成各有幾張。目標下方列出專案建立與最後更新的本地時間。若專案裡有任務已建立自動任務，**專案進度**下方會出現 **自動任務** 區塊，列出各自動任務的執行頻率、狀態與簡介；點選任何一項就會直接跳進對應任務。
- **手機導覽**固定在畫面底部，可直接前往總覽、待處理、任務、看板或訊息（頁面上的順序）。看板支援左右滑動切換狀態欄。點**新增卡片**才會展開表單，收合後會保留還沒送出的內容。
- **搜尋卡片**可輸入標題、說明、負責的任務或成員名稱。各欄可依看板順序、最近更新、最新建立或標題排列。搜尋時仍可看到整個專案的進度。
- **專案工作狀態帳本**位於看板上方的固定高度捲動卡片中（桌面最高 280px、手機最高 240px，超過即在卡片內捲動），支援中英文關鍵字搜尋（可搜內容、編號、成員與類型／狀態標籤）與一鍵類型篩選膠囊（**全部／約束／決策／待答／糾正**，附各類型筆數），且新增表單與搜尋篩選彼此獨立。在預設的**每個任務完成就自動往下進行**模式下，成員寫入的帳本條目會直接生效並零模型注入各子任務；在**手動審核**模式下則先進入「待確認」，於**待我處理**與帳本清單等你核准（或切換為自動往下進行時一次生效）。已生效的帳本條目可切換**對外共享**，讓已連結的關聯專案只讀到你公開的介面決策，而不暴露專案內部的私密任務或檔案。
- **關聯專案與首席成員跨專案溝通**：當工作橫跨多個彼此相關的專案時，可在專案頁的**關聯專案**（或側邊欄「專案」標題旁的**跨專案關聯圖**）明確建立 **依賴**（`depends-on`）、**平行合作**（`peer`）或 **參考（唯讀）**（`reference`，不允許自動發送 `request` 變更請求）連結（會自動拒絕形成循環的 `depends-on` 依賴）。只有已生效且標記**對外共享**的帳本條目會讓已連結專案看見。專案之間不共用對話與檔案，改由各專案的首席成員（沿用全域首席成員設定）以**半自動**方式轉達溝通：
  - **詢問**（`question`）：純唯讀——目標專案的首席成員會自動依據目標專案狀態與資料夾回答，絕不喚醒目標專案的任何執行任務、也不修改檔案。
  - **通知**（`notice`）：單向同步至目標專案的跨專案時間軸（對外共享帳本更新或上游專案完成所有卡片時亦會自動通知）。
  - **變更請求**（`request`）：請目標專案的首席成員檢視並提出專案調整建議——所產生的調整建議永遠只先列出供你審核確認，即使目標專案為自動往下進行也不會自動套用。
  跨專案溝通可由你手動從專案頁或跨專案關聯圖發送、在專案頁「**問首席成員**」面板中由首席成員給出建議的跨專案行動按鈕並由你單鍵送出、由首席成員在**專案調整建議**中提議、或由執行任務透過 `<task-relay>` 發起。專案看板與**跨專案關聯地圖**底下的往來紀錄皆採限定高度捲動卡片呈現，並支援關鍵字搜尋、意圖篩選膠囊、狀態過濾與排序（**最新優先／最舊優先／待處理優先**）。所有外送內容都會先遮罩密鑰，並受跳數與循環上限保護；在手動審核專案或較低權限專案向較高權限專案發起變更請求時，都會先暫留等你確認後才送出。**跨專案關聯地圖**以 SVG 連線與方向箭頭清楚呈現依賴、平行協作與參照關係，並提供懸停／點擊聚焦高亮、**精簡／詳細**密度切換、**放大／縮小／百分比重設**、**全覽**、拖曳平移與**全螢幕檢視**（桌面採右側並排詳情欄，手機頁面內採分層堆疊卡片加可點按關聯列，並可一鍵進入全螢幕互動關聯圖與底部詳情抽屜）。
- **檢視與調整分工**：成員更新卡片或傳出專案訊息時，或所有執行任務都已閒置、沒有等你決定或停止的項目，卻仍有卡住卡片、未回覆請求或跨任務互傳後尚未完成的進行中卡片時，首席成員會自動檢視專案進度並提出調整建議（若想主動說明需求變動或卡住之處，也可以在 **任務** 旁展開 **調整任務** 請首席成員檢視）。除了開啟新任務、調整任務分工、重開卡片與傳訊推進任務外，首席成員也能一併建議調整**專案目標**與**需求規格**，避免調整任務後留下前後矛盾。套用前，可逐項勾選或直接按 **全選／取消全選** 一鍵勾選全部建議，也可以按任一項建議（開啟新任務、調整任務分工、傳訊推進任務、調整專案目標或調整需求規格）右上角的鉛筆手動修改內容（需求規格編輯器提供「預覽／編輯」與友善排版工具列），儲存後保留已勾選狀態（為新任務改名時，依賴它的其他建議會跟著更新，也能選擇一併改掉其他建議裡提到的舊標題），確認後再按 **套用**。
- **待我處理**先列出尚未處理的**專案調整建議**（按**檢視建議**可展開並檢視，套用或略過後就會離開清單），再列出在等你決定的任務（要你核准、確認團隊、回答問題、目標卡住了，或 Harness Relay 在它的某個上限停下團隊、交還給你——會直接說明暫停原因，以及有幾則待讀專案訊息），各附前往該對話的連結（**前往決定**、**前往回答**、**前往接手**…）；交還給你且有待讀專案訊息、目前閒置的任務，旁邊也會直接提供 **立即處理待讀訊息** 按鈕（因其他任務連續自動觸發或較低權限任務傳訊給較高權限任務而暫停時，進到對話的說明下方同樣有這顆按鈕）。你在對話裡決定後就會離開清單，交還給你的任務則在團隊接著做時離開（**立即處理待讀訊息**、**讓團隊繼續**，或你傳的訊息）。任務交還給你的這段期間，其他任務指名傳給它的訊息會等你讓它接著做；你在看板上指名傳給它的訊息則會讓它開始。接著列出專案任務中尚未確認的**提議自動任務**（顯示頻率與簡介，按**檢視自動任務**可直接跳到該任務裡的提議卡片），以及成員寫入、尚未確認的**專案工作狀態帳本**條目（也會同步出現在通知收件匣的**需要你處理**分頁，標示為**帳本待確認**，點擊即可直達這裡並高亮該條目，直接按**核准啟用**或**刪除**）。最後列出成員指名傳給你的訊息，最早的在前。你可以開啟來源任務，處理完按**標記已處理**。
- **在專案頁首與捲動時隨時問首席成員**：頁首右上「檔案」與「專案設定」旁以醒目藍色按鈕提供 **問首席成員**，而且在電腦、平板與手機上往下捲動專案頁時，專案圖示與專案名稱會和同一列的 **問首席成員**、**檔案**、**專案設定** 一同置頂固定在頂端工具列，隨時一鍵開啟；背景回答中顯示旋轉標誌，跨重整保留未讀新回覆的綠點或失敗紅點，直到展開閱讀。點一下即可直接打開右側唯讀面板（優先進入進行中問答、其次最近一筆歷史問答，尚無紀錄時顯示空白新提問與 3 顆依專案階段與卡關狀態動態產生的情境範例），並可在面板內點 **＋ 新問題**、橫向切換歷史問答或點垃圾桶刪除不需要的問答串。出現卡住卡片、上游阻擋、啟動失敗或待處理事項時，**專案進度** 會顯示 **請首席成員診斷卡關**、**待我處理** 標題列右側會顯示 **請首席成員整理優先順序**。所有入口皆嚴格唯讀、絕不喚醒任務，送出提問後立即自動展開右側面板即時串流回答。
- **專案訊息**上方直接顯示搜尋欄，可依寄件者或收件者篩選（收件者可選 **全部任務**、**首席成員**、**我** 與各任務），並可透過 **排序** 切換 **最新優先**（預設）或 **最舊優先**。清空搜尋條件後回到日期紀錄。日期紀錄（最近 100 則）與搜尋結果皆依所選時間排序顯示；搜尋涵蓋最近 500 則一般或已處理訊息，以及所有待我處理的訊息。點選結果可讀前後文，再返回原來的搜尋結果。發訊框在所有收件對象（詢問整個專案、指定任務或全部任務）皆支援麥克風語音輸入，並預設選取 **詢問整個專案（首席成員）**：除了輸入或口述文字外，也能透過迴紋針、拖放或剪貼簿貼上附加檔案與資料夾（與側邊欄左上角的「問首席成員」相同，支援僅附檔提問；上傳的檔案只供該則首席問答串唯讀參考，絕不會上傳或影響其他對話、任務或專案）。送出後問題會直接記錄在專案訊息最上方（顯示為「你 → 首席成員」）並立即自動展開沿用追問介面的回答面板（桌面顯示於右側、窄螢幕為全螢幕），由首席成員於背景以唯讀方式綜覽專案目標、需求規格、各任務摘要、看板卡片、近期訊息、專案資料夾與你附上的檔案後回答，不會喚醒任何任務。回答遇到暫時性模型伺服器連線失敗時會自動退避重試或切換備援模型／帳號並顯示恢復提示，Harness Relay 重啟後亦會在**重新啟動自動接續**上限內自動接續回答，若失敗或被停止則於回覆下方提供一鍵 **重試** 按鈕（保留原問題與附件、絕不喚醒任務）。回答過程中你可以隨時關閉面板或離開此畫面，隨時從頂端置頂的 **問首席成員** 或點擊該則訊息連結在右側面板觀看串流回答、切換先前的問答串、停止回答（並保留已串流的內容）、在同串繼續追問與附檔、點任一先前問題下方的鉛筆圖示就地編輯重問（保留該則附檔）、點推薦任務下方的 **傳給「…」** 一鍵送出指名訊息，或在提問涉及新增／調整任務分工、重開卡片或修訂目標規格時，點 **請首席成員提出調整建議** 一鍵啟動既有的專案調整檢視供你勾選套用。你也可改選特定任務（閒置時會立即開始處理）或切到 **全部任務**（全閒置時發訊框會提醒廣播訊息只會留到各任務下一回合讀取、不會主動回覆）。
- **專案目標的輸入工具**：建立新專案時，可以選擇想用的 App、附加檔案或資料夾，或用麥克風口述目標。建立後，附件會列在專案頁的目標下方供下載。
- **改回一般群組**：側邊欄專案的 **⋯** 裡的 **改回一般群組**。成員不再看到專案，看板上的卡片和專案訊息都會刪除（會先確認）；群組會留著它的目標。刪除專案（在它的 **⋯** 選 **刪除專案**）會刪掉它的看板和訊息，裡面的對話移回 **對話**；在對話框勾選 **一併刪除裡面的 N 個對話** 時，對話連同還沒分享的修改會一起刪除。兩者都不刪任何資料夾：專案資料夾留在磁碟上，留下的對話以一般對話的身分繼續在那裡工作。

![「本週會議摘要」專案顯示 25% 進度、一則待我處理的訊息，以及看板上方任務的關聯圖。](../site/assets/media/docs/conversations-task-board-zh-TW.webp)

![「任務」以關聯圖顯示：整理會議筆記傳了訊息給撰寫摘要，寄給團隊依賴撰寫摘要，畫成圓點線。撰寫摘要已選取，圖下方是它那一列和它與其他任務的關係。](../site/assets/media/docs/conversations-task-map-zh-TW.webp)

![「本週會議摘要」看板有一張卡片正在編輯，可選擇狀態與負責的任務，再取消或儲存。](../site/assets/media/docs/conversations-project-card-edit-zh-TW.webp)

![專案訊息以「決議」搜尋，收件者選擇「我」，找到一則訊息並標示符合的文字。](../site/assets/media/docs/conversations-project-message-search-zh-TW.webp)

![任務對話頁首下方置中顯示「這個任務負責：收齊五場會議的筆記並整理」。](../site/assets/media/docs/conversations-project-task-purpose-zh-TW.webp)

![展開任務區的「調整任務」後，可說明哪裡卡住，再按右側的「請首席成員調整任務」。](../site/assets/media/docs/conversations-project-review-request-zh-TW.webp)

![「任務」區展開三項調整建議。使用者選擇新增任務與重開卡片，保留原來撰寫任務的分工。](../site/assets/media/docs/conversations-project-adjustments-zh-TW.webp)

![專案首頁顯示已建立的自動任務與待我處理中的自動任務提議。](media/project-overview-automations-zh-TW.png)

![新專案頁顯示專案目標撰寫指引與目標寫法範例文件連結。](media/project-goal-guidance-zh-TW.png)

### 搜尋

按 **新對話** 下方的 **搜尋**，會跳出 **搜尋對話** 對話框。還沒輸入關鍵字時，畫面會自動分三個區塊列出目前正在進行或需要留意的對話，方便你在多個對話之間快速切換：**正在進行中**（成員正在回覆）、**需要你回覆**（需要你決定、等你確認團隊、等你回答、目標卡住了、交還給你或等你審核），以及**新回覆**（尚未打開的新回覆或出錯結果）；空的區塊會自動隱藏，每個對話依狀態優先順序只會出現在一個區塊。輸入關鍵字後，會改列出標題或訊息（你和 agent 寫過的內容，以及首席成員審閱的摘要、說明、引用的文字與下一步）包含每個詞的對話，不分大小寫，標題符合的排在前面，其餘依最近時間排列；每個結果顯示符合的段落（並標出關鍵字）、所在群組、分支來源（如果是分支的話）與符合的訊息數。點任一列（或用上下方向鍵移動後按 Enter）即可切換並關閉對話框；按輸入框內的 × 可清空搜尋回到三個區塊，按 Escape 則關閉對話框。中文不必空格：詞的任何一部分都能找到。

### 快速問首席成員

當左側邊欄累積了大量對話、自動任務與專案，或你想快速了解 Harness Relay 任何功能怎麼用、目前所有任務的進度時，按 **新對話** 下方 **搜尋** 旁的 **問首席成員**（側邊欄收合時，點左上角通知鈴鐺旁的星芒圖示）即可開啟右側的 **快速問首席成員** 追問面板（桌機版可拖曳調整寬度，窄螢幕為全螢幕顯示）：

- **多則獨立問答與單串刪除：** 可以同時提出多個獨立問題——按面板標題列的 **＋ 新問題** 開啟全新問答串（先前問答串完整保留），透過標題下方的橫向歷史問答膠囊列在各串間快速切換（即時顯示回答中轉圈、問答輪數與各串未讀綠點）。不同問題在背景各自執行互不干擾，即使某一題正在串流回答，仍可切換到其他問答串繼續追問或開新問題。按標題列的垃圾桶**刪除**按鈕（回答中亦可直接刪除）並確認，即可只刪除目前這個問答串與它所屬的上傳附件，不影響其他問答串。
- **背景執行、重啟續答與連線失敗恢復：** 提問會在伺服器背景執行，你可以隨時關閉面板、切換其他對話或重新整理頁面而不中斷。若 Harness Relay 在回答途中停止並重啟，會自動接續完成回答（受**重新啟動自動接續**上限保護）並附上狀態提示；遇到暫時性模型伺服器連線失敗時也會比照主對話自動退避重試、切換備援模型／帳號並具備卡死心跳偵測，若仍失敗或被手動停止，回覆下方會直接顯示**重試**按鈕，不需重打問題或重新上傳附件即可一鍵重答。首席成員回答期間，「問首席成員」按鈕會顯示正在進行中的旋轉標誌；回答完成後，按鈕會亮起新回覆綠點並透過通知收件匣、系統通知、音效與推播通知提醒你（點擊通知可直接打開面板）。
- **保留預設提問，支援檔案／資料夾上傳、文字、編輯重問、語音輸入與語音輸出：** 開啟新問題時保留常用範例提問可直接點選，也可以直接打字、透過迴紋針選單／拖放／複製貼上附加檔案與資料夾（與私下追問畫面一致：圖片直接內嵌預覽，檔案與資料夾在訊息泡泡內顯示為下載／ZIP 標籤），或按輸入框旁的麥克風按鈕使用已設定的本機／雲端語音輸入提問；任何已送出的使用者問題下方也提供鉛筆圖示可就地編輯並重新提問（保留該題已附加的檔案，並取代該題回覆與其後輪次）。回答完成後，每則回答下方都提供喇叭按鈕可直接朗讀（開啟 **自動朗讀新回覆** 時新回答會自動播放），面板內會顯示內嵌朗讀列，關閉面板後聲音也會在頂端全域朗讀列無縫接續。
- **嚴格唯讀、不打擾任何任務：** 首席成員會即時綜覽所有對話、自動任務、專案進度、待處理事項與使用方式來回答，絕不修改檔案、不變更設定，也不會喚醒任何閒置中的對話或任務。
- **一鍵導向正確頁面：** 回答下方會附上最多 5 個經驗證的站內入口（指定對話、自動任務、專案看板或區段、設定卡片／工具列、通知收件匣或使用導覽），點一下就能直達查看細節；各則問答串會持久保存，直到你個別刪除。

### 模型政策限制時一鍵切換其他成員

當某位成員因自身模型的內容、安全、分類器或使用政策而無法完成你的請求（與 Harness Relay 的檔案權限、沙盒或缺少工具不同）時，Harness Relay 會自動偵測（無論來自模型 API 拒絕、政策分類器轉用、成員結構化宣告或口頭政策拒答），在該則回覆下方顯示**改由其他成員試試看？**卡片，並歸類為**需要你處理**通知（通知收件匣「需要你處理」分頁、側邊欄琥珀色標記與桌面／推播通知），直到你點擊切換、略過或發出新訊息。卡片會優先列出目前對話裡不同廠商／模型的既有隊友，其次列出本機已就緒、可一鍵加入的其他 CLI 成員。點選任一候選成員即可把原本的問題直接轉交給他繼續回答（加入新成員時也會保留原成員較嚴格的權限上限），或按**不用了**略過。Harness Relay 絕不會未經你點擊就自動切換到其他 CLI，無人值守的自動任務也不會顯示這張卡片。

### 方案與授權（Free / Pro）

前往 **設定 → 方案與授權**（`#/settings/plan`，位於 **進階** 下方）即可查看目前方案、Free 額度用量與已啟用裝置：

- **Free（免費）**：包含最多 **1 個專案**、每對話 **3 位成員**、**3 個自動化排程**與 **3 份會議筆記**。
- **Pro 月繳（US$9.99／月）**：解除上述所有數量上限（最多 **3 台裝置**），提供 **14 天離線寬限期**，並可隨時點選 **管理訂閱／取消** 前往 Paddle 客戶入口取消。
- **Pro 買斷（US$79.99 一次付費）**：透過 Ed25519 離線簽章，永久使用購買日起一年內（`updatesUntil`）發布的所有版本（最多 **3 台裝置**）。一年更新期滿後，桌面更新器會自動擋下超過期限的新版本，讓你安心留在永久 Pro 版本，未來有需要再選購續約更新。
- **優雅降級**：取消訂閱或停用裝置後，所有既有專案、對話、自動化與會議筆記都完全保留、可閱讀與可刪除。

## 5. 撰寫角色的小技巧

- 讓每個 agent 有明確且不重疊的職責，並寫清楚它**不**該做什麼（「不要自己改檔案」）。
- 接力模式中，明確寫出何時交棒給誰（「完成後列出改了哪些檔案，然後 `@Reviewer`」）。
- 讓一個 agent 負責最後的結論（「你最後發言，給使用者最終答案」）。
- 想比較多種實作時，用**平行**模式加「允許修改檔案」權限：每個 agent 都有自己的副本，再套用你喜歡的那份。若是規劃 → 實作 → 審查的流程，用**接力**模式，讓每個 agent 接著前一位的修改繼續做。
- 把首席成員設計得好的團隊存成範本，並為你的每個範本寫上說明：首席成員挑範本時會讀它。

## 6. 資料存在哪裡

所有對話、範本與設定都存在專案資料夾的 `data/relay.db`（SQLite），只有你的帳號能讀取。你分享的連結也記在那裡；頁面本身（連同附上的檔案）是 GitHub 上的 secret gist。API key 例外：它們放在系統的金鑰儲存區（見上方「API key（選用）」），模型來源的金鑰也一樣（端點本身則存在 `data/relay.db`）；在沒有金鑰儲存區的系統上，它們加密存在 `data/relay.db`，金鑰在 `data/secrets.key`。側邊欄鈴鐺列出的通知、[主動提議探索](#主動提議探索)的提議與 Harness Relay 的執行所建立的對話 id（保留一年，讓提議略過它們）、瀏覽器的推播訂閱與伺服器用來簽署推播通知的金鑰則存在 `data/relay.db`（瀏覽器登出時移除它的訂閱）。附加的檔案和資料夾存在 `data/attachments/<對話>/`（快速問首席成員的則隔離存於 `data/attachments/workspace-ask/`），只有你的帳號能讀取（自動任務自己的那份存在 `data/relay.db`，每次執行時複製一份），刪除對話時（或編輯較早的訊息而刪掉它們所屬的訊息、或在快速問首席成員刪除問答串時）會一併刪除。平行模式的 worktree 放在 `data/worktrees/`（對應你 repository 中的 `relay/…` 分支），刪除對話時會一併移除。各 CLI 也會在它們平常的位置（`~/.claude…`、`~/.codex`、`~/.grok`、`~/.gemini`、`~/.copilot`、`~/.local/share/muse`）保存自己的 session 紀錄；設定了[各 CLI 自己的資料夾](#成員的工作紀錄各-cli-自己的資料夾與-agentsview)時則放在那個資料夾；[其他帳號](#多個帳號)放在各自的資料夾，沒有設定各 CLI 自己的資料夾時位於 `data/accounts/`。開源 agent 把它們的紀錄放在那個資料夾裡它們的家目錄，或 `data/agent-homes/`，在每位對話成員自己的資料夾（`private/<key>`）裡；它們每次執行另有自己的暫存資料夾，執行結束就刪除（完全存取以外在 `data/relay-sandbox/`，完全存取時在 `data/run-tmp/`）；伺服器在執行中停止時，則在下次啟動時刪除。刪除對話時，會移除這些 agent 為它保存的東西。Muse Code 每一輪自己的設定資料夾（這次執行的設定）放在 `data/muse-runs/`，這一輪結束就刪除；伺服器在這一輪中停止時，則由之後的某一輪刪除。[從設定頁安裝](#從設定頁安裝-cli)的 CLI 放在 `data/clis/`，一個 CLI 一個資料夾；CLI 卡片上的 **移除** 會刪掉它的資料夾。語音輸入的模型（以及 Linux 與 Windows 上的引擎）放在 `data/voice/`；**設定 → 進階 → 語音輸入 → 移除語音輸入** 會把它們刪除。[工具庫](#工具庫mcp-伺服器skill-與記憶)也存在 `data/relay.db`，但 MCP 伺服器變數和標頭的值例外，它們跟 API key 一樣放在金鑰儲存區。[Harness Relay 的工具](#harness-relay-的工具瀏覽器郵件與行事曆)的資料也在這裡：郵件與行事曆帳號在 `data/relay.db`，密碼在金鑰儲存區（之後不會再顯示，一部分也不會）；待送出匣的卡片、要寄出的內容與結果在 `data/relay.db`；每個對話的瀏覽器設定檔（它的 cookie 與登入狀態）在 `data/browser/<對話>/`，在完全存取以下任何 agent 都碰不到，隨對話刪除；瀏覽器的截圖在 `data/attachments/<對話>/`，和附加檔案一樣只有你的帳號能讀取（分支會複製它的回覆中顯示的截圖）。[對話的電腦](#對話的電腦cua)：從設定安裝的 Cua 放在 `data/clis/cua/`；電腦本身（它們的磁碟、映像檔與權杖）放在 Cua 的家目錄 `~/.cua`（或 `CUA_HOME`），在完全存取以下任何 agent 都碰不到，每個工作目錄一台，直到你在設定中刪除為止；agent 對電腦的截圖放在 `data/attachments/<對話>/`。介面語言、外觀與看過的導覽主題則記在瀏覽器中。要備份時，先停止程式再複製 `data/`（連同 `secrets.key`：少了它，加密存在資料庫裡的金鑰就讀不回來）。[桌面 app](#桌面-app) 則把同樣的檔案存在它自己的資料夾，而不是 `data/`。

## 7. 疑難排解

| 狀況 | 處理方式 |
| --- | --- |
| agent 顯示「未登入」 | 到設定頁登入，或設定 API key，然後按 **重新檢查狀態**。 |
| CLI 卡片上的 **安裝** 失敗 | 打開卡片上的「安裝程式的輸出」：那裡是 npm、uv 或官方安裝腳本印出的內容（例如網路擋住了套件庫或官網，或磁碟滿了）。按 **再試一次**，或照它官網的說明自己安裝，再設定它的 **執行檔**。 |
| 開源 agent 顯示「尚未就緒」或「尚未設定模型連線」 | 在 **設定 → 成員 → 模型連線** 設定 API key 或端點，並確認它的 CLI 已安裝。 |
| 「…沒有指定模型」 | 在團隊設定裡給這位成員一個「模型來源/模型」，或在設定頁該 agent 的卡片設定預設模型。 |
| 「…還沒有設定 OpenAI / Anthropic / xAI 的 API key」、「沒有 id 為…的自訂端點」或「它的自訂端點…已在『設定 → 成員 → 模型連線』刪除」 | 在 **設定 → 成員 → 模型連線** 加上那把金鑰或那個端點，或改選你已有的模型來源的模型。如果那個模型是 CLI 自己的、只是開頭和已刪除的端點一樣，在 **已刪除的端點** 為那個端點按 **忘掉**。 |
| 「模型來源…在這台電腦上，卻沒有寫連接埠」 | 在端點的網址加上伺服器的埠號（例如 `http://localhost:11434/v1`）。 |
| 「Harness Relay 自己的沙箱無法啟動」或「需要…」 | 在 Linux 上安裝 `bubblewrap`、`socat` 與 `ripgrep`（`sudo apt-get install bubblewrap socat ripgrep`），Ubuntu 23.10 以上再加上[各平台的作業系統沙箱](sandboxing.zh-TW.md#在-linux-上)裡的 AppArmor 設定檔；在 Ubuntu 26.04 上，原因結尾是 *nested userns is capability-restricted* 時，還要關掉 Ubuntu 自己給 bwrap 的設定檔（同一節，或**設定 → 進階 → 沙箱**）。在 macOS 上，請從一般的終端機啟動 Harness Relay，而不是從另一個沙箱裡。或改用完全存取。 |
| 開源 agent 在 Windows 上無法執行 | 它的沙箱在原生 Windows 上無法使用：請在 WSL2 中執行 Harness Relay，或改用完全存取。 |
| 在 WSL2 裡，你裝在 Windows 上的 CLI 顯示「未安裝」 | WSL 裡的 Harness Relay 執行 Linux 版的 CLI，而且只在 PATH 的 Linux 資料夾裡找它們：請把它裝在 WSL 裡，從設定頁它的卡片安裝，或照上面的表格安裝。 |
| 在 Windows 上，CLI 說它是 Harness Relay 無法啟動的腳本 | Harness Relay 只啟動程式，從不經過 shell。它會讀 npm 的 `.cmd` 包裝檔（包括 Copilot 的 `copilot.cmd`，試過）與 Muse Code 的啟動檔，找出它們執行的程式；其他 `.cmd` 或 `.bat`，請在「設定」中把這個 CLI 的路徑改成它執行的程式（`.exe`）。 |
| 在 Windows 上，Pi 的指令失敗並顯示「No bash shell found」 | Pi 在 bash 中執行指令：請安裝 [Git for Windows](https://git-scm.com/download/win)（MinGit 沒有 bash），或把其他的 bash 放上 PATH（MSYS2、Cygwin），或在 Pi 的 `settings.json` 設定 `shellPath`。 |
| 開源 agent 詢問要連到 github.com 之類的主機 | 它的沙箱會詢問模型來源以外的主機。例如 OpenCode 在沒有安裝 `rg` 時，會從 GitHub 下載 ripgrep：請安裝 ripgrep，或允許它。 |
| 「找不到指令」 | 安裝該 CLI（從設定頁它的卡片，或照上方表格的方式），或在設定頁該 provider 卡片的 **執行檔** 區塊（在各帳號下方）指定路徑。 |
| 回覆最後出現錯誤框 | 閱讀訊息內容：那是 CLI 自己的錯誤（用量限制、登入、無效模型……）。遇到連線問題、服務過載或上限時，Harness Relay 已經重試過，能換的話也換過另一個模型或帳號：錯誤上方的提示會說它試了什麼。修正後按 **讓團隊繼續** 或重新送出。 |
| 回覆說這一輪改用另一個模型繼續 | 它的模型失敗了（提示會說原因），所以 Harness Relay 換掉了那一輪的模型。成員保留自己的模型：下一輪仍從它開始，除非它在最近十分鐘內失敗過。要永久換模型，請編輯成員。 |
| 回覆顯示 *（Harness Relay 停止時中斷）* | 那位成員回覆時 Harness Relay 停止了（更新、重新啟動、當掉）。Harness Relay 回來後對話會自己接著做；沒有接著做的話（已經連續自動接續兩次，或團隊的模式改了），請按 **讓團隊繼續**。 |
| 自動組隊總是沿用目前的團隊，或改用「一般問題智囊團」 | 卡片上會說明原因。確認首席成員的 CLI 已登入（設定 → 成員 → 首席成員），或改選其他首席成員。 |
| agent 好像忘了之前的對話 | 若 CLI session 無法接續，Harness Relay 會自動開新 session，和任何[長對話裡的新 session](#4-對話)一樣讀取對話（長對話裡較舊的部分是一段摘要：重要的細節請再說一次）；更換工作目錄或 agent 的 CLI 後、提高權限後（Muse Code 則是權限有任何改變後；有目標檔案的專案裡的 Grok 與 Muse Code，則是 Harness Relay 重新啟動後一次），以及更新到會記錄每個 session 權限的版本後，允許修改檔案或完全存取的對話第一次執行時，都屬於正常現象。 |
| 儲存自訂端點時，模型驗證失敗 | 查看表單顯示的原因。如果連線或驗證金鑰失敗，請檢查端點網址與金鑰。如果無法確認模型，請對照伺服器的清單或個別模型資料，確認 ID 完全相符後再儲存。 |
| 模型清單是空的或過時 | 如果是 CLI 自己的模型，請在設定頁按 **重新檢查狀態**。如果是自訂端點，請到 **設定 → 成員 → 模型連線 → 自訂端點** 修改該端點，按 **載入模型**，勾選需要的 ID 再儲存。 |
| 對話說另一個對話「正在修改」它的資料夾 | 兩個對話同時進行：這個對話的團隊在資料夾的副本裡工作（見[兩個對話同一個資料夾](#兩個對話同一個資料夾)）。等另一個對話結束後再套用它的結果；還不能套用時，**套用** 會說明。 |
| 套用時出現「衝突」 | agent 開始之後，你的工作目錄有了變動。沒有套用任何修改；送出新訊息讓 agent 從目前狀態重新開始，或自己從該 agent 的 worktree（`data/worktrees/<對話>/`，它的檔案在那裡）取出需要的部分。 |
| 平行模式的 agent 無法跑測試 | worktree 不包含被忽略的檔案（例如 `node_modules/`）；請 agent 先在自己的 worktree 安裝相依套件。 |
| agent 好像卡住了 | 看看有沒有 **需要你決定** 標籤或核准卡片：它可能正在等你回應。 |
| Antigravity 每個指令都要問，連測試和建置也是 | 在無法啟用其終端機沙箱的環境（原生 Windows、低於 1.6.2 的 `agy`，或受限的 Linux user namespaces）屬正常現象：Harness Relay 在這些環境以無沙箱執行，完全存取以外的權限不會不經詢問就執行非純讀檔指令。在 macOS 或支援 unprivileged user namespaces 的 Linux 上更新 `agy` 至 1.6.2 以上即可啟用沙箱；其餘情況可在對話中選 **本對話都允許** 涵蓋之後類似的指令，完全存取只在你信任的資料夾使用。 |
| 一拒絕某個請求，Antigravity 的這一輪就停了 | 正常現象：Antigravity 在任何拒絕之後都會結束這一輪，它的模型也看不到你的說明。請在下一則訊息裡說要它改做什麼，或允許那個請求。 |
| Antigravity 的回合以「Antigravity 尚未登入（…）」失敗 | 到設定頁的 Antigravity 登入（預設帳號），或設定 Gemini API key。 |
| Antigravity 的回合以「Harness Relay 只用 Google 自己的 Gemini 模型執行 Antigravity，「…」不是」失敗 | 這位成員或首席成員的模型是其他廠商的（之前存的團隊或範本可能指定了這類模型）：請替它選一個 Gemini 模型，在團隊設定，或在「設定」的**首席成員**。 |
| Antigravity 的回合以「Antigravity 這個 session 用的是「…」，又沒有提供 Google 自己的 Gemini 模型可以換」失敗 | agy 沒有替這個帳號提供任何 Gemini 模型：請到 Antigravity 檢查它的方案，或設定 Gemini API key。 |
| Antigravity 的這一輪沒有開始：「這一輪沒有開始：這個專案有 Antigravity 會在沙箱外自己執行的設定……」 | 工作目錄裡有給 Antigravity 的 MCP 伺服器、hook 或 plugin（在 `.agents` 或它的其他寫法裡），它一啟動就會在任何沙箱之外執行它們，而你拒絕了（或對話設為自動拒絕）。檢查訊息裡列出的檔案，然後移除它們、在詢問時允許它們，或改用完全存取。 |
| Antigravity agent 啟動的伺服器在這一輪結束時停了 | 正常現象：Antigravity 的這一輪結束後，Harness Relay 會結束它的指令留著執行的東西（在 Windows 上，它們會隨 Antigravity 一起結束）。想讓伺服器一直執行，請自己啟動它。 |
| 一拒絕某個操作，Copilot 的這一輪就停了 | 正常現象：Copilot 在任何拒絕之後都會結束它的這一輪，它的模型也看不到你的說明。請在下一則訊息裡說要它改做什麼，或允許這個請求。 |
| Copilot 的這一輪失敗，顯示 *Copilot 尚未登入（…）* | 到「設定」的 Copilot 登入 GitHub，或設定 GitHub token（有「Copilot Requests」權限的 fine-grained token）。 |
| 在 Linux 伺服器上 Copilot 啟動不了：*… GitHub credential authority error: GitHub CLI token lookup timed out after 5 seconds* | Copilot 1.0.117 起，啟動時會向 GitHub CLI（`gh`）要你的權杖；系統金鑰圈鎖著時（沒有桌面工作階段，例如透過 SSH），`gh` 會一直等它解鎖。用你自己的模型連線時，Copilot 是離線執行，不受影響。用它自己的模型時，請到「設定」替 Copilot 設定 GitHub token（有「Copilot Requests」權限的 fine-grained token），Copilot 會改用它；或登入一個會解鎖金鑰圈的桌面工作階段。 |
| 在 Linux 上，Copilot 登入失敗，顯示 *Login succeeded, but the token was not saved…* | Copilot 找不到可以存放 token 的金鑰儲存區（例如沒有桌面金鑰圈的伺服器）。在帳號的 Copilot `settings.json`（`~/.copilot/settings.json`，或帳號資料夾裡的那一個）設定 `"storeTokenPlaintext": true` 再登入一次，或把 fine-grained GitHub token（有「Copilot Requests」權限）存成帳號的 API key。 |
| Copilot 的這一輪沒有開始：*這一輪沒有開始：這個專案有 Copilot 會自己執行的 hook……* | 工作目錄裡有專案替 Copilot 準備的 hook（`.github/hooks/*.json` 檔案，或專案的 Copilot 或 Claude Code 設定裡的 hook），Copilot 會不經詢問執行它們，而你拒絕了（或對話設為自動拒絕）。檢查它列出的檔案，然後移除它們、在它詢問時允許，或改用完全存取。在帳號設定裡略過 hook 沒有用：Copilot 照樣會執行專案的 hook。首席成員不能詢問，所以在這種專案裡，Copilot 首席成員一定會遇到這個：請改選其他 CLI 當首席成員。 |
| Copilot 的這一輪沒有開始：*這一輪沒有開始：Copilot 的沙箱不是 Harness Relay 設定的樣子（…）* | Copilot 回報的政策不是 Harness Relay 給它的那一份：它的沙箱沒有開啟、可以被繞過、讓指令能用你的鑰匙圈或 git 與 gh 的憑證，或少了某個路徑。請更新 Copilot CLI，確認這台電腦能執行它的沙箱（Linux 見下一列），或改用完全存取。 |
| 在 Linux 上，Copilot agent 執行的每個指令都以 *Cannot start sandboxed command: …* 失敗 | 它的沙箱無法啟動：安裝 bubblewrap 0.5 以上、slirp4netns、iproute2 與 iptables（也需要 util-linux 2.35 以上與 `/dev/net/tun`），並允許 unprivileged user namespace 與 network namespace（在 Ubuntu 上，`kernel.apparmor_restrict_unprivileged_userns=1` 會擋住它們）；見[各平台的作業系統沙箱 → Linux](sandboxing.zh-TW.md#linux)。或改用完全存取。 |
| 在 Linux 上，Copilot 的指令連不到這台電腦上的伺服器（`127.0.0.1`：*Couldn't connect*） | 正常現象：在 Linux 上它的沙箱裡，指令有自己的網路（slirp4netns 的），連得到網際網路，但連不到這台電腦的 loopback。改用這台電腦的區域網路位址（伺服器也要在那個位址上接受連線，不能只聽 `127.0.0.1`），把這種測試交給另一個 agent，或改用完全存取。 |
| 允許修改檔案時，Copilot 沒有寫入工作目錄以外的檔案，也沒有詢問 | 正常現象：它的沙箱只讓它寫入各工作目錄與暫存資料夾，Copilot 會自己拒絕這種寫入。把那個資料夾加為工作目錄，或改用完全存取。 |
| Muse Code 的回合以「Muse Code 尚未登入（…）」失敗 | 到設定頁的 Muse Code 登入（預設帳號），或設定 Meta API key。額外的 Muse Code 帳號需要它自己的 Meta API key。 |
| Muse Code 的這一輪沒有開始：「受保護的路徑 … 含有 \*、? 或 [」 | Muse Code 會把規則裡的這些字元當成萬用字元樣式，所以無法照原樣拒絕那個路徑。請改名或移走它，或改用完全存取。 |
| 在 Windows 上，Muse Code 的每個指令都以「sandbox enforcement unavailable: windows_elevated setup_required…」失敗 | Muse Code 1.4.18 在 Windows 上的 Harness Relay 裡，完全存取以外的權限不執行任何指令：Harness Relay 驅動它的那個模式在那裡不用沙箱，所以指令會失敗，而不會在沙箱外執行。Muse 自己的沙箱設定（`muse sandbox windows setup`）改變不了這一點（試過）。它的檔案工具仍能讀寫；要執行指令，請用完全存取或其他 agent。 |
| Muse Code 的模型選單沒有列出你有的模型 | Muse Code 只在 session 裡列出它的模型。Harness Relay 會讀 Muse 登入並執行過後存下的目錄，在那之前提供一份固定的清單。選 **自訂…** 並輸入模型的 id，或先跑一輪。 |
| Muse Code 用掉的 Meta 額度或 API 費用比它的回覆看起來需要的多 | Muse 的提醒（skill、目標、檢查自己的工作、記憶、它的待辦清單與範圍）會在每一輪旁邊自己送出模型請求：簡短的回合裡，比回合本身還多。在 Muse 自己的設定 `~/.config/muse/settings.json` 裡關掉你不需要的，例如 `"runtime_capabilities": {"plugin:tbh-reminders:reminder:verify-reminder": {"enabled": false}}`（其他的是 `skill-reminder`、`goal-reminder`、`todo-reminder`、`scope-reminder`、`memory`）。Harness Relay 的執行會保留這些開關。 |
| Muse Code 說 workflow 已關閉 | Harness Relay 關掉了 Muse 的 workflow：一輪會在它們的 agent 完成前結束。請它自己做這件事，或在團隊裡多加幾位成員。 |
| 儲存 API key 失敗（「無法把 API key 存進系統的金鑰儲存區」） | 鑰匙圈 / 金鑰圈被鎖定或拒絕存取。解鎖（或在詢問時允許存取）後再儲存一次，或改用環境變數。 |
| 一直顯示「連不上這台電腦上的 Harness Relay」 | 伺服器停止或正在重新啟動；恢復後頁面會自動重新連線，草稿也還在。 |
| 用手機或其他裝置打開時出現 *Forbidden host* | 啟動 Harness Relay 時，把那個網址的名稱加進 `RELAY_ALLOWED_HOSTS`；詳見[用手機連線](remote-access.zh-TW.md#疑難排解)。 |
| 選工作目錄時出現「範圍太大」 | 這個資料夾位在以家目錄為根目錄的 git repository 裡（例如 dotfiles repository）。請改選專案資料夾，或在專案資料夾中執行 `git init`。 |
| 有些訊息是另一種語言 | 系統訊息與錯誤會以產生當下的介面語言寫成；切換語言不會翻譯它們。 |
| 🎙 顯示無法使用麥克風 | 允許這個網頁使用麥克風（網址列旁的網站權限），並確認系統的隱私權設定允許瀏覽器使用麥克風。 |
| 語音輸入安裝失敗 | 到 **設定 → 進階 → 語音輸入** 查看錯誤與安裝紀錄。Intel Mac 請安裝 [Homebrew](https://brew.sh) 或到 **進階** 設定 **whisper-server 路徑**；較舊的 Linux（glibc 早於 2.34）請自行安裝 whisper.cpp 並設定 **whisper-server 路徑**，或把 **辨識引擎** 改為 **雲端模型**。 |
| 語音轉文字很慢 | 在 **設定 → 進階 → 語音輸入** 改用較小的模型（Small 或 Base），或改用 **雲端模型**；沒有 GPU 時本機大模型要好幾秒。隔一段時間後的第一次本機辨識也要先載入模型。 |
| 辨識出簡體字或錯誤的語言 | 把 **辨識語言** 從自動偵測改成「中文（繁體）」或 English；較大的模型也會比較準。 |
| 設定各 CLI 自己的資料夾後，每個 agent 都顯示「未登入」 | 正常現象：新的家目錄一開始是空的。到設定頁重新登入各 CLI，或設定 API key。 |
| 設定頁顯示「上次更新 AgentsView 失敗」 | 啟動 AgentsView，或檢查 **設定 → 進階 → 成員的工作紀錄** 中的網址與 port。`ECONNREFUSED` 表示那裡沒有程式在接收。對話會在下一回合結束後再送一次。 |
| AgentsView 裡找不到某個對話 | AgentsView 會隱藏使用者只說了一則訊息的 session：在它的 session 篩選中開啟 **Include single-turn**。 |
| 桌面 app 說 port 已被佔用 | 結束用 `npm start` 啟動的 Harness Relay（或其他程式；`npm run dev` 用的是 8789 或下一個空的 port，絕不是 app 的），再按 **再試一次**。也可以先結束 app，在它的 `desktop.json` 設定其他 `"port"`（見[桌面 app](#桌面-app)）。 |
| 伺服器一啟動就停止：*Another Harness Relay server is using the data folder* | 兩個伺服器不能共用同一個資料夾（各自啟動時會停掉另一個的執行）。結束另一個（例如同一個資料夾的 `npm start`），或用 `RELAY_DATA_DIR` 給這一個自己的資料夾。 |
| 桌面 app 顯示某個 CLI「找不到指令」，但它在終端機裡能用 | App 在啟動伺服器時讀取登入 shell 的環境（在 Windows 上是系統的 PATH）：安裝 CLI 之後，在選單選 **重新啟動伺服器…**。如果還是找不到，在設定中把 **執行檔** 設為 CLI 的完整路徑（在終端機執行 `which claude` 查看；Windows 上用 `where claude`，npm 的 `.cmd` 也可以）。 |
| 桌面 app 的 AppImage 在 Linux 上一啟動就結束 | 加上 `--no-sandbox` 啟動（見[桌面 app](#桌面-app)）。 |
| 桌面 app 的視窗或瀏覽器顯示登入頁 | 登入連結沒有及時使用，或視窗已被登出：視窗請從 app 的選單選 **打開 Harness Relay**，瀏覽器請選 **在瀏覽器打開**。 |
| 桌面 app 說它的伺服器太久沒有啟動完成 | 更新之後，macOS 可能會詢問 Harness Relay 能否使用鑰匙圈裡它的金鑰，伺服器會等你回答，最多三分鐘。回答之後，從選單選 **啟動伺服器**。 |
| macOS 上 **登入時自動啟動** 沒有啟動 app | macOS 要你核准：在 **系統設定 → 一般 → 登入項目與延伸功能** 允許 Harness Relay。 |
| **更新到 …** 說 Harness Relay 無法自己更新，或更新失敗 | 對話框會說明原因，並提供該版本的頁面：照第一次的方式安裝新版。在 Mac 上，請先把 app 移到「應用程式」（從 `.dmg` 或不能寫入的資料夾執行的 app 無法取代自己）。下載或檢查失敗時不會改變任何東西：app 照常以目前的版本執行。 |
| **分享到手機** 說讀不到這台電腦分享了什麼 | `tailscale serve status` 沒有回應，所以 app 沒有分享任何東西（否則可能蓋掉其他服務或 Funnel）。確認 Tailscale 正在執行並已登入，再試一次，或手動分享（見[用手機連線](remote-access.zh-TW.md)）。 |
| port 被佔用 | 換一個 port 啟動：macOS 與 Linux 用 `PORT=8790 npm start`，Windows PowerShell 用 `$env:PORT=8790; npm start`。`npm run dev` 也一樣，介面的代理會跟著 `PORT`。 |
