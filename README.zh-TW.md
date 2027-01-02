[English](README.md) | **繁體中文**

# Harness Relay

**網站：** https://harnessrelay.app/zh-TW/

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/Agentic-System-Lab/harness-relay/tree/latest-release?quickstart=1)

**不安裝任何東西就能免費體驗：** 在你自己的 GitHub codespace 打開最新的正式版，六個非開源的 agent CLI 都已裝好、app 也已啟動，網址只有你的 GitHub 帳號打得開。詳見[在 GitHub Codespaces 試用](docs/codespaces.zh-TW.md#步驟)。

---

[![Harness Relay 83 秒介紹：專為 AI-native user 打造的本機 AI 團隊工作區，成員是你手上的 AI CLI。首席 agent 為問題設計 Claude Code、Codex 與 Grok 的團隊並回答，從回覆開分支，首席 agent 把對話分進群組，群組轉成專案、任務之間互傳訊息，你傳訊息給任務調整方向，最後是免費的 macOS、Windows、Linux 桌面版，手機也能打開](docs/media/intro-zh-TW.webp)](docs/media/intro-zh-TW.mp4)

**專為 AI-native user 打造。** 在自己電腦上執行的 AI 團隊工作區，讓真正的 **Anthropic Claude Code、OpenAI Codex、xAI Grok、Google Antigravity、GitHub Copilot 和 Meta Muse Code** CLI，以及五個用你選的模型來源執行的開源 coding agent（**OpenCode、Goose、Cline、OpenHands 與 Pi**）在同一個地方合作。不管你做的是寫程式、寫規格、行銷文案、研究、教材還是日常營運，幫每位成員定好角色和分工，讓團隊在你的電腦上把事做完；超出你允許的範圍，都會先問你。

每個任務或問題都由首席 agent 從你的範本挑選團隊（或依範本調整、重新設計），團隊可以直接開始，也可以等你確認。Harness Relay 會用你自己的登入與工具執行這些 CLI，把每個 agent 還沒看過的訊息交給它，並把所有內容即時串流到同一個聊天畫面。

## 目錄

- [使用情境](#使用情境)
- [功能](#功能)
- [需求](#需求)
- [快速開始](#快速開始)
  - [用 Docker](#用-docker)
  - [模型連線](#模型連線)
- [桌面 app](#桌面-app)
- [安全性](#安全性)
- [指令](#指令)
- [文件](#文件)
- [討論區](#討論區)
- [參與開發](#參與開發)
- [貢獻者](#貢獻者)
- [授權](#授權)

## 使用情境

和 AI 一起打造作品不只限於寫程式。這十二個實際執行的範例涵蓋十二種推薦情境工具包中的十一種——軟體開發與發佈、產品規格與原型設計、資料工程分析與 AI、投資與市場研究、財務對帳與法務審閱、客戶溝通與營運、行銷文案與影音、深度研究與學習、招募與人資、遊戲開發與 3D、硬體設計與嵌入式系統。每個範例都有實際執行的錄影，可到[官網](https://harnessrelay.app/zh-TW/use-cases/)依章節觀看。

- **[把一次發佈拆成多任務專案](https://harnessrelay.app/zh-TW/use-cases/#ship-a-project)**：從新專案草稿入口一鍵按需套用「軟體開發與發佈」工具包，由首席成員規劃具相依關係的關聯圖；平行任務在各自 worktree 執行、互傳訊息交棒並把成品分享回專案資料夾。
- **[做出可互動原型，點畫面就能改](https://harnessrelay.app/zh-TW/use-cases/#prototype-a-screen)**：附上三張註冊畫面截圖，預覽並按需套用自動推薦的「產品規格與原型設計」技能；接力完成無障礙審查與單檔互動原型，點「圈選提問」標註成員修改後預覽自動重整。
- **[診斷轉換率下滑並稽核 SQL 查詢](https://harnessrelay.app/zh-TW/use-cases/#diagnose-metrics)**：在「設定 → 工具」一鍵按需套用「資料工程、分析與 AI 建模」工具包，由自動組隊掛載資料健檢、SQL 稽核與指標診斷技能；團隊拆開 SQL 扇出錯誤與 iOS 4.2 結帳退步、回傳互動卡片、檢視 SQL 差異並展開問題用量明細。
- **[拆解季度財報並多空辯論投資備忘錄](https://harnessrelay.app/zh-TW/use-cases/#investment-memo)**：附上財報新聞稿、六季數據 CSV 與法說會摘錄；即使開啟自動確認，系統仍會以獨立推薦工具決策卡暫停讓你預覽並套用「投資與市場研究」技能，完成多空辯論與 `MEMO.md`，再於側欄私下追問關鍵風險。
- **[月結對帳：互動報表與首席審閱](https://harnessrelay.app/zh-TW/use-cases/#reconcile-accounts)**：附上銀行對帳單和現金帳，確認套用自動推薦的 `ledger-reconciliation` 技能；平行模式下三位成員各自獨立對帳並回傳互動摘要卡片，最後由首席成員審閱比對每筆數字。
- **[追逾期帳款，追到收齊為止](https://harnessrelay.app/zh-TW/use-cases/#collect-payments)**：一鍵按需套用「客戶溝通與營運」工具包，建立每個工作日 09:00 追蹤目標的自動任務；自動掛載 `payment-followup` 並透過郵件工具讀信寫提醒，在待送出匣等你確認寄出，收齊即自動停下。
- **[讀完競品，再寫上市文案](https://harnessrelay.app/zh-TW/use-cases/#launch-copy)**：按需套用自動推薦的「行銷、文案與影音內容」技能，讓成員用 Harness Relay 內建瀏覽器讀三家競品價格頁並輪流寫標語和上市貼文，再分支對話試另一種語氣。
- **[研究怎麼說，每個來源都附上](https://harnessrelay.app/zh-TW/use-cases/#literature-review)**：按需套用自動推薦的「深度研究與學習」技能，三位成員各自找研究並跨輪辯論、附上來源連結；透過首席審閱直跳引用原文，選取段落就能在側欄私下追問。
- **[建立結構化面試評分表並校準候選人](https://harnessrelay.app/zh-TW/use-cases/#hiring-rubric)**：附上三份匿名候選人面試紀錄，預覽並按需套用自動推薦的「招募與人資」`interview-rubric` 技能；評分前團隊先向你確認季度優先目標，完成無偏誤校準並於「檔案」檢視 `DECISION-PACKET.md`。
- **[三種方案實作並調校可玩的小遊戲](https://harnessrelay.app/zh-TW/use-cases/#tune-a-game)**：按需套用自動推薦的遊戲效能分析技能，三位成員在平行 git worktree 同時修正物理、粒子掉幀與判定框；比對差異套用最精簡的一版、檢視問題用量明細，再於應用程式預覽直接試玩。
- **[審查 PCB 線路、BOM 清單與韌體點亮計畫](https://harnessrelay.app/zh-TW/use-cases/#review-pcb-bom)**：在「設定 → 工具」選取「硬體設計與嵌入式系統」，將離線沙盒腳本 `check-bom-gerber` 鎖定為 SHA-256 固定指令並按需套用工具包；接力團隊一次抓出 USB-C CC、上拉電阻、BOM 缺陷與缺少鑽孔層並寫入 `REV2-REVIEW.md`。
- **[用自己的模型伺服器修訂合約](https://harnessrelay.app/zh-TW/use-cases/#contract-review)**：將 Anthropic Claude Code、OpenAI Codex、xAI Grok 與首席成員全數指向自架 vLLM 上的 Qwen4 35B-A3B，按需套用「財務對帳與法務審閱」（`contract-redline`），在接力模式下逐條修訂合約草稿並輸出差異與 `REDLINE-MEMO.md`。

## 功能

- **十一個 coding agent 與你自己的 ACP harness，同一個本機工作區**：直接使用你已安裝的 CLI，保有它們各自的工具、session 與登入；開源 agent 用你的 API key 或你自己的 OpenAI 相容伺服器執行（並可在卡片直接執行隔離唯讀的模型連線乾跑測試確認連線成功）；任何支援 ACP 的 stdio CLI 也能在設定頁通過自動化相容性與安全性檢查後接入（缺少必備能力時阻擋並列出原因、修改建議與一鍵寄信回報；符合 ACP 但偏離設計處則以警告說明且仍可新增）；已加入的成員可隨時暫停或恢復，不必登出或刪除即可停止它參與討論與被派進新隊伍，並在同一個客製化團隊裡任意混搭。（[登入](docs/user-guide.zh-TW.md#2-分別登入各個-agent設定)、[暫停與恢復成員](docs/user-guide.zh-TW.md#暫停與恢復成員)、[模型來源](docs/user-guide.zh-TW.md#模型連線)、[自訂 ACP harness](docs/user-guide.zh-TW.md#自訂-acp-harness)）
- **成員卡通角色圖案與角色名片**：每位 CLI 成員都有符合代表色的原創卡通角色，並依當下對話的角色名稱與職責自動換上合身著裝（架構、實作、審查、資安、設計、研究、整合或首席）；點頭像或角色名稱即可開啟帶小動畫的角色名片檢視身份說明，內建範本與自動組隊的角色名稱也會與外觀語言（繁體中文或英文）一致。預設開啟，可在「設定 → 成員 → 可用的成員」最上方關閉。（[成員卡通角色圖案](docs/user-guide.zh-TW.md#成員卡通角色圖案)）
- **每個問題都有自己的團隊**：首席 agent 從你的範本挑選或設計團隊（角色、模型、推理強度、發言順序），團隊會直接開始回答，你也可以要求先等你確認；開啟審閱時，團隊回答完它會審閱回覆，標出需要你注意的地方。（[自動組隊](docs/user-guide.zh-TW.md#自動組隊)、[範本](docs/user-guide.zh-TW.md#範本)、[首席 agent 審閱](docs/user-guide.zh-TW.md#首席成員審閱)）
- **先看結果**：重點閱讀把每則完成的回覆收合到結論，並在一輪結束後整理出需要你處理的事、首席審閱的摘要（審閱卡片就在它下面）與每位成員的第一句話；回到對話時也會告訴你離開後新增了什麼。（[重點閱讀](docs/user-guide.zh-TW.md#重點閱讀)）
- **不懂技術也能上手**：全域或針對單一對話／專案調整**技術說明程度**（白話優先／平衡／完整工程細節），反白文字可一鍵在側邊**白話解釋**，提問卡、選擇卡與需求釐清支援一鍵**交給團隊決定**，專案規劃草案也會折疊可略過的技術預設並提供逐題**白話解讀**。（[技術說明程度與白話輔助](docs/user-guide.zh-TW.md#技術說明程度與白話輔助)）
- **AI 協作引導與思維養成**：內建四階段實戰里程碑（從發問到交辦 → 分工與審閱拍板 → 安心授權與迭代 → 把好習慣複利化）、新對話團隊工作法起手式、模糊需求自動對齊引導、閒置情境升級小提示、**快速問首席成員**個人協作健檢，以及白話安全護欄定心丸。（[AI 協作引導](docs/user-guide.zh-TW.md#ai-協作引導)）
- **agent 之間互相溝通**：圓桌、平行或接力三種模式，也能用 `@` 指定成員。（[對話規則](docs/user-guide.zh-TW.md#對話規則)）
- **回覆不中途斷掉**：模型失敗的回合會自動重試，再換到同一個 CLI 的另一個模型或帳號，並說明原因；Harness Relay 停止（更新、重新啟動、當掉）時中斷的對話，在它再次啟動後會自己接著做；方案額度用完的成員，會在額度重置後自己再回覆一次，CLI 卡住的成員會被停下並重試。（[模型失敗時](docs/user-guide.zh-TW.md#4-對話)、[持久執行](docs/proposals/durable-runs.zh-TW.md)）
- **追問一位成員（以及側邊私下追問）。** 如果上一題只有一位成員提到某個錯誤碼，在主輸入框直接問起就會由該成員接手回答；若想在不進主對話、不讓其他隊友看到的情況下追問，可按回覆下方的追問按鈕，或直接選取回覆中的一段文字，在右側面板向該成員私下追問。追問過後，按鈕會變色顯示次數、被選取的文字會加上色底，方便直接點開歷史紀錄，在分享頁面上也看得到。[追問操作說明](docs/user-guide.zh-TW.md#追問一位成員)
- **用 `/` 挑技能。** 打 `/` 列出成員的技能，選一個就直接交給該成員、不經首席成員組隊，選多個則由首席成員組隊、分配給成員（新對話、新自動任務與新專案也可以）；內建的 `harness-relay-doctor` 會帶你拿掉各 CLI 不必要載入的設定，讓每回合用更少 token。[用 / 挑技能](docs/user-guide.zh-TW.md#用--挑技能)
- **問題用量明細。** 在提問下方展開明細，即可比較組隊規劃、模型檢查、成員回合與首席審閱各自回報的輸入 token、輸出 token 和費用。[查看問題用量明細](docs/user-guide.zh-TW.md#問題用量明細)
- **用 git 安全地改檔**：每個工作目錄（一個對話最多八個）都會成為 git repository，每則回覆都列出它改了哪些檔案並附上 diff，平行模式中每個 agent 在自己的 worktree 工作，另一個對話正在修改同一個資料夾時開始的對話也在自己的 worktree 裡工作。（[檢視與套用修改](docs/user-guide.zh-TW.md#檢視與套用修改)、[兩個對話同一個資料夾](docs/user-guide.zh-TW.md#兩個對話同一個資料夾)）
- **由你掌控**：每個對話有自己的權限（唯讀、可編輯、替我核准、完全存取），超出範圍的動作在對話中請你核准（替我核准時，首席 agent 先放行它認為安全的，其餘才問你）；agent 不確定時先問你而不亂猜，或給你一張可以逐項勾選的步驟清單；要密鑰時用卡片，值不進聊天也不交給 agent，只交給 Harness Relay 在自己的沙箱裡執行的腳本；需要登入的指令由你從卡片上執行；要你親自登入網站時，對話的瀏覽器會交給你；團隊回覆時你也能插話。（[核准](docs/user-guide.zh-TW.md#核准)、[密鑰與固定指令](docs/user-guide.zh-TW.md#密鑰與固定指令)、[對話](docs/user-guide.zh-TW.md#4-對話)）
- **團隊檢查**：在可編輯與完全存取的對話中，為整個團隊設定受保護路徑、commit 格式、`npm test` 這類指令，以及應用程式要能在預覽中開啟。Harness Relay 會自行檢查成果，可以把沒通過的自動交回團隊，也會在支援的工具呼叫前後執行 hook。（[團隊檢查](docs/user-guide.zh-TW.md#團隊檢查)）
- **首席 agent 替你撰寫**：用一句話說想要什麼，它就寫好範本、團隊檢查（會先查看專案）或自動任務，讓你看過再儲存；它也會替新對話命名、建議群組怎麼整理；你請團隊之後再做或定期做某件事時，agent 會用卡片提議一個自動任務。（[首席助理](docs/user-guide.zh-TW.md#首席成員)、[提議的自動任務](docs/user-guide.zh-TW.md#自動任務)）
- **首席 agent 會記住、會提議**：長期記憶把成員在一個對話學到的事留給之後的對話，每則記憶你都能修改、釘選或擱置，由首席 agent 整理；首席 agent 也會從你的對話（以及你在 Harness Relay 以外自己使用寫程式 agent CLI 的對話，除非你取消勾選）主動提議值得探索的主題，先問過你，也記得你說沒興趣的。兩者預設開啟，在「設定 → 成員 → 首席成員」可以調整或關閉，也能替首席成員自訂一份和團隊成員分開的代理設定（它的 CLI 載入的 MCP 伺服器、skill、hook、工具、指示與記憶）。（[長期記憶](docs/user-guide.zh-TW.md#長期記憶)、[主動提議探索](docs/user-guide.zh-TW.md#主動提議探索)、[首席成員](docs/user-guide.zh-TW.md#首席成員)）
- **一切即時呈現**：回覆、推理、計畫與工具動作即時串流；Mermaid 圖表、LaTeX 數學式、圖片與 agent 做出的檔案直接顯示在對話中，影片與音檔也在對話裡播放；可複製、編輯或重試回覆，也可從側欄或指定回覆帶入紀錄開新議題或子分支。（[複製、編輯與重試](docs/user-guide.zh-TW.md#複製編輯與重試)、[分支對話](docs/user-guide.zh-TW.md#分支對話)）
- **Harness Relay 自己的工具**：給每個 CLI 的 agent（Grok、Muse Code 與 OpenCode 以外的開源 agent 只在完全存取時）一個它自己的瀏覽器、郵件與行事曆，透過同一個 MCP server；網頁需要你本人時（登入、CAPTCHA），瀏覽器會交給你，用視窗或在對話中操作；會送到別人那裡的東西在待送出匣等你送出。Microsoft 365、Outlook.com 與 Google 的行事曆與郵件在瀏覽器中登入（OAuth），權杖不會交給 agent。（[Harness Relay 的工具](docs/user-guide.zh-TW.md#harness-relay-的工具瀏覽器郵件與行事曆)）
- **每個工作目錄一台電腦**：同一個資料夾的對話共用的 Linux 桌面（[Cua](https://github.com/trycua/cua)，可在設定中單獨安裝），agent 用截圖、點擊、打字與指令操作它，你在對話旁邊觀看，隨時可以接手，agent 也會在需要你時（登入、CAPTCHA）請你接手。（[對話的電腦](docs/user-guide.zh-TW.md#對話的電腦cua)）
- **自動任務**：在你執行它、到了設定的時間（例如每個平日 9:00 審查昨天的 commit）、某件事發生時（新郵件、即將開始的行程、pull request 或失敗的 CI、檔案；由 Harness Relay 自己檢查），或這台電腦上的程式呼叫它的 webhook 時，把訊息傳給團隊；自動任務可以跨天追蹤一個目標，直到 agent 回報已達成，失敗的執行也會重試。（[自動任務](docs/user-guide.zh-TW.md#自動任務)）
- **應用程式預覽**：從回覆或「檔案」按一下就能試用應用程式，團隊做出應用程式時也會自動打開。Relay 直接開啟靜態 HTML、依 npm 指令建置前端或執行後端，或在 Docker 中執行任何語言的 `Dockerfile` 或 compose 檔，顯示它的網頁，終端機程式則顯示它的終端機。遇到錯誤時，可以把錯誤文字加入聊天草稿。[預覽應用程式](docs/user-guide.zh-TW.md#預覽應用程式)
- **發布到雲端**：預覽沒問題後，一鍵發布到你自己的 Render（網站與後端）和 Neon（PostgreSQL）免費帳號，經由你 GitHub 帳號裡的私人儲存庫。[發布應用程式](docs/user-guide.zh-TW.md#發布應用程式)
- **會議與影片筆記**：對話旁的即時逐字稿，不必把任何 bot 加進通話：錄下會議聲音與你的麥克風，或邊看 YouTube、線上課程邊留下逐字稿，隨時截圖問團隊剛才聽到或看到的內容，結束後整理成附可點擊時間戳的摘要；在你的電腦上或用雲端語音模型轉寫，不保存影片檔。（[會議筆記](docs/user-guide.zh-TW.md#會議筆記)、[操作步驟](https://harnessrelay.app/zh-TW/docs/meetings/)）
- **檔案、語音與分享**：附加檔案、資料夾與截圖、瀏覽工作目錄並在其中編輯、上傳或刪除檔案（用手機也行）、用只在你電腦上執行的語音輸入說話、用語音輸出聆聽成員回覆、本輪語音簡報與快速問首席成員的回答（系統、雲端或選配本機 Kokoro 語音），並把對話分享成 Markdown 或連結。（[瀏覽檔案](docs/user-guide.zh-TW.md#瀏覽檔案)、[語音輸入](docs/user-guide.zh-TW.md#語音輸入)、[語音輸出](docs/user-guide.zh-TW.md#語音輸出)、[分享對話](docs/user-guide.zh-TW.md#分享對話)）
- **專案**：用專案把一個複雜任務拆成數個子任務（對話）一起做（**新專案**，或把群組轉成專案），也可先和首席成員進行唯讀一對一需求釐清對話，整理成精煉目標與排版好的需求規格（任務進行中亦可隨時回去補充需求並檢視調整現有任務）；它們共用目標、看板和資料夾，成員能互傳訊息，每個對話仍保有自己的團隊、脈絡和 worktree，成果經 Relay 檢查過密鑰與衝突才進到專案。多個相關專案可明確建立關聯（`depends-on`、`peer`、`reference`），唯讀共享對外工作狀態帳本、透過首席成員進行半自動跨專案溝通，並在跨專案關聯地圖（`#/projects/map`）總覽全局。每個任務完成都可以先等你審核，再往下進行。對話移進移出前都會先提醒你。（[專案](docs/user-guide.zh-TW.md#專案)）
- **井然有序**：群組、釘選在最上面的對話、搜尋、唯讀「快速問首席成員」（支援文字、檔案／資料夾與語音，跨所有對話、自動任務、專案與用法直接問答並一鍵導向對應頁面）、側邊欄上每個對話的狀態、通知與提示音（手機上是推播通知），以及收著每一則通知的鈴鐺（每個瀏覽器都一樣）。（[群組](docs/user-guide.zh-TW.md#群組)、[釘選](docs/user-guide.zh-TW.md#釘選的對話)、[搜尋](docs/user-guide.zh-TW.md#搜尋)、[快速問首席成員](docs/user-guide.zh-TW.md#快速問首席成員)、[通知與提示音](docs/user-guide.zh-TW.md#通知與提示音)、[通知收件匣](docs/user-guide.zh-TW.md#通知收件匣)）
- **設定 → 工具（推薦情境工具包、常用 App 與工具庫）**：從十二種工作情境一鍵套用 59 個離線純 Markdown 技能（含可選的零相依已鎖定沙盒驗證腳本）、68 個官方第一方 HTTPS MCP（含 Expo、BrowserStack、Figma、PostHog、Dagster+、Neon、Supabase、Greenhouse、Ramp、Mercury、Klaviyo、Mux、Microchip、Espressif、Nordic、Socket、Cloudflare Radar 與稽核日誌、Chainguard、Linear、Sentry、Notion、Meshy 3D 等）、27 個官方 CLI（含 `manim`、`hyperframes`、`dbt`、`mb`（Metabase）、`uv`、`kicad-cli`、`pio`、`verilator`、`semgrep`、`trivy`、`gitleaks`、`osv-scanner`、`syft`、`promptfoo`、`garak`，其中 `gh`、`duckdb`、`pandoc`、`uv`、`metabase`、`eas`、`firebase` 支援於專用 `clis/` 資料夾一鍵安裝與移除，不改動系統 PATH）與常用 App，預設按需自動掛載省 token、支援預覽與線上編輯格式檢查且不做自動升版，並可在同頁下方直接管理自訂工具庫；自動組隊也能依問題在確認卡上動態推薦工具。[推薦情境工具包與常用 App](docs/user-guide.zh-TW.md#常用-app)
- **agent 自己的功能**：每個帳號開關各 CLI 自己的 subagent 與 Claude Code 的 workflow；subagent 的步驟收在啟動它的那一步底下；訊息直接送進正在發言的成員進行中的回合；你自己模型的上下文長度；成員自己的上限。（[Subagent 與 workflow](docs/user-guide.zh-TW.md#subagent-與-workflow)）
- **背景工作**：成員把要跑很久的指令（訓練、很長的測試）交給 Harness Relay，在成員的回合結束後繼續執行，低於完全存取時在 Harness Relay 自己的沙箱裡，跑完叫醒成員；預設開啟，設定在工具庫。（[背景工作](docs/user-guide.zh-TW.md#背景工作)）
- **互動式回覆**：十一個 CLI 的成員（含唯讀對話）都能回傳互動卡片（指標卡、原生圖表、可排序表格、方案比較、時間軸、即時試算器與決策卡）與無網路沙盒互動畫布，也能展開到對話旁的面板；預設開啟，設定在工具庫。（[互動式回覆](docs/user-guide.zh-TW.md#互動式回覆)）
- **實驗室**：還在試驗中的功能，每一項都要你開啟才會使用，也都寫了代價。Harness Relay 工具的用法，一次只能開一種：在 Harness Relay 自己的沙箱裡寫程式來用工具（CodeAct），或用你選的模型分段閱讀長文字（RLM）。還有決策模型：在首席成員之前加一個開源的 System 1 模型（Laya、Winnow 或 Von，一鍵安裝，或用你自己的端點），幾十毫秒內完成分流與預判，省下 token 與等待；沒把握時就交回首席成員決定。（[實驗室](docs/user-guide.zh-TW.md#實驗室)）
- **設定一次，每個 CLI 都適用**：找不到的 CLI 在它的卡片上一鍵安裝（也能再移除），MCP 伺服器（用 OAuth 登入的也在這裡登入）、skill 與記憶的工具庫，每個 CLI 多個帳號、每個帳號的方案用量、各 CLI 自己載入的內容，以及在 [AgentsView](https://www.agentsview.io) 中檢視 agent 的 session。（[安裝 CLI](docs/user-guide.zh-TW.md#從設定頁安裝-cli)、[工具庫](docs/user-guide.zh-TW.md#工具庫mcp-伺服器skill-與記憶)、[多個帳號](docs/user-guide.zh-TW.md#多個帳號)、[方案用量](docs/user-guide.zh-TW.md#方案用量)、[AgentsView](docs/user-guide.zh-TW.md#成員的工作紀錄各-cli-自己的資料夾與-agentsview)）
- **外部 Bot（選用 Remote MCP + OAuth 2.1）**：在「**設定 → 進階 → 外部 Bot**」（預設關閉，關閉時端點一律回傳 404）透過 Streamable HTTP MCP 與 OAuth 2.1（PKCE S256 與動態客戶端註冊）或範圍限制的個人權杖串接 Claude Duet、Grok Bot、OpenAI Dot 與 Meta Muse；可自訂權限上限（預設「**替我核准**」，可改唯讀／允許修改檔案並選配自動拒絕，或經風險確認開放完全存取）、對話自動歸入獨立的 **External Bots** 群組、設有獨立並行上限，並可選配 HMAC 簽章的 HTTPS webhook（會合併重複核准推播，瀏覽器在前景時自動靜默不重複打擾）。（[外部 Bot](docs/remote-access.zh-TW.md#外部-botclaude-duetgrok-botopenai-dotmeta-muse)）
- **完全在本機，你的裝置都能用**：所有資料存在單一 SQLite 檔案，伺服器只監聽 `127.0.0.1`；透過 Tailscale 用手機連線；選用的桌面 app；English 與繁體中文。（[用手機連線](docs/remote-access.zh-TW.md#1-把伺服器分享到-tailnet)、[桌面 app](#桌面-app)）

每個功能的詳細步驟都在[使用者說明](docs/user-guide.zh-TW.md)。

## 需求

- Node.js **24.11 以上**（Node 24 LTS；使用內建的 `node:sqlite`），或改用 Docker（[用 Docker](#用-docker)）。
- 任何一個 agent CLI，已安裝且在 `PATH` 中，或在設定頁[一鍵安裝](docs/user-guide.zh-TW.md#從設定頁安裝-cli)；不需要全部都裝。[安裝 agent 的 CLI](docs/user-guide.zh-TW.md#安裝-agent-的-cli) 列出每一個、怎麼安裝、驗證過的版本，以及沙箱需要的套件（在 Linux 上，開源 agent 需要 `bubblewrap`、`socat` 與 `ripgrep`），這些可以[由設定頁安裝](docs/user-guide.zh-TW.md#安裝沙箱需要的元件)。
- [Git](https://git-scm.com/downloads)，編輯與平行模式需要。

## 快速開始

```bash
git clone https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
npm install
npm run build
npm start
```

打開 `npm start` 在終端機印出的登入連結（`http://127.0.0.1:8787/#code=…`；Harness Relay 只接受登入過的瀏覽器，見[安全性](#安全性)），到「**設定**」找一位已可用的助理，或連接一位助理。點「**開始新對話**」，寫下問題，確認工作目錄與權限後就能送出。你可以先確認團隊，也可以讓團隊直接回答。

- `git pull` 之後，請重新執行 `npm install` 和 `npm run build`，再執行 `npm start`。
- 要用手機使用，把它分享到你的 tailnet：詳見[用手機連線（Tailscale）](docs/remote-access.zh-TW.md#1-把伺服器分享到-tailnet)。
- 要開發 Harness Relay 本身？改用 `npm run dev`（網址是 <http://localhost:5173>；那個 port 被佔用時是下一個空的）：詳見開發者說明的[執行](docs/developer-guide.zh-TW.md#執行)。

### 用 Docker

在伺服器、雲端機器或你自己的電腦上，不必裝 Node.js：Docker Compose 會建置映像檔並啟動它，沙箱需要的套件已在裡面，資料存在 Docker volume 裡。

```bash
git clone --branch latest-release https://github.com/Agentic-System-Lab/harness-relay
cd harness-relay
mkdir -p workspace
docker compose up -d --build
docker compose logs relay
```

在同一台機器上打開它顯示的登入連結（連接埠只開在 `127.0.0.1`；從另一台電腦要透過 SSH tunnel、Tailscale 或 HTTPS），再從「**設定**」安裝成員。正式版也會把映像檔放在 Docker Hub 上（[`agenticsystemlab/harness-relay`](https://hub.docker.com/r/agenticsystemlab/harness-relay)，x86_64 與 arm64；它的 tag 列表會列出有哪些），可以省掉建置；旁邊還有附帶語音輸入模型與 Cua 程式的離線映像檔。以你自己的使用者執行、它工作的資料夾、瀏覽器工具、旁邊的電腦、雲端機器、沒有網際網路的機器（附帶成員的映像檔，用你自己的模型伺服器），以及有哪些不同：[用 Docker 執行](docs/docker.zh-TW.md)。

<a id="開源-agent-與模型來源"></a>
<a id="開源-agent-與自定義模型"></a>
<a id="開源-agent-的-api-key-與端點"></a>

### 模型連線

在 **設定 → 成員 → 模型連線** 中，**開源助理的 API Key** 可為 OpenCode、Goose、Cline、OpenHands 與 Pi 設定 OpenAI、Anthropic 或 xAI 的金鑰。這五個助理，加上 Anthropic Claude Code、OpenAI Codex、xAI Grok 與 GitHub Copilot，也能使用 **自訂端點**。展開後即可連接自己的 OpenAI 相容伺服器（vLLM、Ollama、LM Studio 或 llama.cpp）。輸入端點網址與金鑰（選填），按 **載入模型**，勾選需要的模型，再按 **儲存**。Relay 會檢查每個勾選或手動輸入的模型 ID。伺服器未提供任何模型資料時，會詢問是否仍要儲存未驗證的 ID。成員的模型寫成「模型來源/模型」，例如 `openai/gpt-5.4-nano` 或 `homelab/muse-glimmer-30b-nvfp4`。這五個開源助理需要 API key 或自訂端點，不能使用 Claude 訂閱帳號或 Grok 的登入。

怎麼設定，以及每個 agent 要注意的地方：使用者說明的[模型連線](docs/user-guide.zh-TW.md#模型連線)。每個 agent 怎麼運作，見「開源 agent」文件的 [OpenCode](docs/open-agents.zh-TW.md#opencode)、[Goose](docs/open-agents.zh-TW.md#goose)、[Cline](docs/open-agents.zh-TW.md#cline)、[OpenHands](docs/open-agents.zh-TW.md#openhands) 與 [Pi](docs/open-agents.zh-TW.md#pi)。

## 桌面 app

不想一直開著終端機？macOS（Apple Silicon）、Windows 與 Linux 的桌面 app 會在背景執行同一個伺服器，並在它自己的視窗裡顯示對話。關掉視窗後，伺服器會留在選單列或系統匣的圖示後面繼續執行，所以手機照常能用。它可以登入時自動啟動、不讓電腦睡著、一鍵分享到手機，也會自己更新。可以在設定頁安裝 agent 的 CLI，也會在[需要 Git 時詢問是否安裝](docs/user-guide.zh-TW.md#對話規則)。開源 agent 的沙箱可能需要 Node.js。

從[網站](https://harnessrelay.app/zh-TW/)或 [Releases](https://github.com/Agentic-System-Lab/harness-relay/releases) 下載。安裝檔還沒有簽署，所以第一次打開時系統會警告：使用者說明的[桌面 app](docs/user-guide.zh-TW.md#桌面-app) 說明該怎麼做、怎麼更新，以及怎麼自己建置。

## 安全性

agent 會修改你的檔案、執行指令，所以 Harness Relay 讓它們只在你設定的範圍內做事：

- **每個對話有自己的權限**：唯讀、可編輯、替我核准或完全存取。完全存取讓 agent 不必詢問就能執行任何指令，只在你信任的目錄中使用；其他權限下，超出範圍的動作會在對話中詢問你（替我核准時，先由首席 agent 審查：它認為安全的直接執行，推送與發佈一律不會）。
- **完全存取以外的作業系統沙箱**：Anthropic Claude Code、OpenAI Codex、xAI Grok、Google Antigravity（macOS 及支援 unprivileged user namespaces 的 Linux 上為 `agy` ≥ 1.6.2）、GitHub Copilot 與 Meta Muse Code 用它們自己的，五個開源 agent 則在 [Harness Relay 自己的沙箱](docs/sandboxing.zh-TW.md#harness-relay-自己的沙箱)中執行。在 Antigravity 無法啟用終端機沙箱的環境（原生 Windows、較舊版本 `agy` 或受限的 Linux user namespaces），它想執行的每個指令都會先問你。各沙箱擋的東西不同，網路尤其如此（可編輯模式下，Grok 或 Copilot 執行的專案程式碼仍連得上網路），原生 Windows 上能用的沙箱也比較少，所以不信任的程式碼或指示請用唯讀。逐個平台的說明：[各平台的作業系統沙箱](docs/sandboxing.zh-TW.md#各平台)；逐個 CLI 的說明：[架構 → 權限對應](docs/architecture.zh-TW.md#權限對應)。
- **agent 碰不到的地方**：完全存取以外，碰不到你瀏覽器的資料夾與 Harness Relay 的資料庫；在含有 Harness Relay 本身、你的家目錄或某個 CLI 自己資料夾的目錄中，不能使用可編輯模式。（[agent 不能讀寫的地方](docs/sandboxing.zh-TW.md#agent-不能讀寫的地方)）
- **只接受你的瀏覽器**：伺服器只綁定 `127.0.0.1`、拒絕跨站請求，並且只接受你登入過的瀏覽器。只透過 `tailscale serve` 分享到你的 tailnet。（[架構 → 安全性](docs/architecture.zh-TW.md#安全性)、[用手機連線 → 安全性](docs/remote-access.zh-TW.md#安全性)）
- **金鑰存在系統的金鑰儲存區**：API key 與 MCP 伺服器的機密值存在 macOS 鑰匙圈、Windows 認證管理員或 Linux 的 Secret Service；沒有這類儲存區的系統，才加密後存在資料庫。（[API key](docs/user-guide.zh-TW.md#api-key選用)）
- **每個 CLI 只拿到自己的模型金鑰**：啟動 Harness Relay 的環境裡模型供應商的金鑰，只會傳給那家的 CLI，除非你在「設定 → 進階 → 環境變數」把它傳過去。（[環境變數](docs/user-guide.zh-TW.md#環境變數)）

## 指令

| 指令 | 用途 |
| --- | --- |
| `npm start` | 由同一個程序在 <http://127.0.0.1:8787> 提供建置好的介面與 API |
| `npm run login` | 印出另一個一次性的登入連結，用在 `npm start` 印出的那個已經用過或太舊時 |
| `npm run dev` | 開發用：API 伺服器（port 8789，自動重啟）與 Vite（port 5173），各自的 port 被佔用時改用下一個空的 |
| `npm run format:check`、`npm run typecheck`、`npm test`、`npm run build` | CI 對每個 pull request 執行的檢查（`npm run format` 用 Prettier 排版程式碼） |

其他指令（端對端測試、桌面 app、網站、示範影片、[檢查 agent CLI 的新版本](docs/developer-guide.zh-TW.md#檢查-cli-的新版本)）都在[開發者說明](docs/developer-guide.zh-TW.md#執行)，也說明了 [CI](docs/developer-guide.zh-TW.md#持續整合ci) 會執行什麼。

## 文件

想學會使用 Harness Relay，從[網站上的文件](https://harnessrelay.app/zh-TW/docs/)開始，每項工作一頁。下面的文件則說明每個細節，以及它怎麼運作。

| | English | 繁體中文 |
| --- | --- | --- |
| 使用者說明 | [docs/user-guide.md](docs/user-guide.md) | [docs/user-guide.zh-TW.md](docs/user-guide.zh-TW.md) |
| 架構 | [docs/architecture.md](docs/architecture.md) | [docs/architecture.zh-TW.md](docs/architecture.zh-TW.md) |
| 開發者說明 | [docs/developer-guide.md](docs/developer-guide.md) | [docs/developer-guide.zh-TW.md](docs/developer-guide.zh-TW.md) |
| 用手機連線（Tailscale） | [docs/remote-access.md](docs/remote-access.md) | [docs/remote-access.zh-TW.md](docs/remote-access.zh-TW.md) |
| 在 GitHub Codespaces 試用 | [docs/codespaces.md](docs/codespaces.md) | [docs/codespaces.zh-TW.md](docs/codespaces.zh-TW.md) |
| 用 Docker 執行 | [docs/docker.md](docs/docker.md) | [docs/docker.zh-TW.md](docs/docker.zh-TW.md) |
| 開源 agent（OpenCode、Goose、Cline、OpenHands、Pi） | [docs/open-agents.md](docs/open-agents.md) | [docs/open-agents.zh-TW.md](docs/open-agents.zh-TW.md) |
| 各平台的作業系統沙箱 | [docs/sandboxing.md](docs/sandboxing.md) | [docs/sandboxing.zh-TW.md](docs/sandboxing.zh-TW.md) |
| 新增 coding agent 的流程 | [docs/adding-a-coding-agent.md](docs/adding-a-coding-agent.md) | [docs/adding-a-coding-agent.zh-TW.md](docs/adding-a-coding-agent.zh-TW.md) |
| 端對端測試的情境 | [e2e/README.md](e2e/README.md) | [e2e/README.zh-TW.md](e2e/README.zh-TW.md) |
| 桌面 app（給開發者） | [desktop/README.md](desktop/README.md) | [desktop/README.zh-TW.md](desktop/README.zh-TW.md) |
| 提案（尚未實作） | [docs/proposals/README.md](docs/proposals/README.md) | [docs/proposals/README.zh-TW.md](docs/proposals/README.zh-TW.md) |

## 討論區

有問題、有想法，或想分享你用 Harness Relay 做出的東西，歡迎到 [GitHub Discussions](https://github.com/Agentic-System-Lab/harness-relay/discussions)。要回報 bug，請改開 [issue](https://github.com/Agentic-System-Lab/harness-relay/issues/new/choose)。

- [Q&A（問答）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/q-a)：問怎麼做某件事，或它為什麼這樣運作
- [Ideas（想法）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/ideas)：提出新功能或修改的想法，和大家討論
- [Show and tell（作品分享）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/show-and-tell)：分享你做的團隊、範本或工作方式
- [Announcements（公告）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/announcements)：維護者發布的新版本與消息
- [Polls（投票）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/polls)：參與大家的投票
- [General（一般）](https://github.com/Agentic-System-Lab/harness-relay/discussions/categories/general)：其他任何話題

## 參與開發

歡迎回報問題、提出想法或送出 pull request。[CONTRIBUTING.zh-TW.md](CONTRIBUTING.zh-TW.md) 說明怎麼回報問題、建立開發環境與準備修改；所有給使用者看的文字與文件都要同時有 English 與繁體中文。也可以直接在 app 裡[回報問題](docs/user-guide.zh-TW.md#回報問題)。參與的每個人都要遵守[行為準則](CODE_OF_CONDUCT.zh-TW.md)。發現安全性問題？請依 [SECURITY.zh-TW.md](SECURITY.zh-TW.md#回報漏洞) 的說明私下回報。

## 貢獻者

謝謝每一位幫忙打造 Harness Relay 的人。這份名單由 workflow 依儲存庫的 commit 自動更新；以其他方式幫忙的人（測試、想法、審查）則加在 [`.github/contributors.json`](.github/contributors.json)。

<!-- contributors:start -->
<table>
  <tr>
    <td align="center" valign="top" width="120"><a href="https://github.com/sergiobuilds"><img src="https://avatars.githubusercontent.com/u/252875119?v=4&amp;s=128" width="64" height="64" alt=""><br><sub><b>Jeongseung Lee</b></sub></a></td>
    <td align="center" valign="top" width="120"><a href="https://github.com/davidho27941"><img src="https://avatars.githubusercontent.com/u/49113240?v=4&amp;s=128" width="64" height="64" alt=""><br><sub><b>Ta Wei (David) Ho</b></sub></a></td>
  </tr>
</table>
<!-- contributors:end -->

## 授權

Harness Relay 的程式碼以 [Sustainable Use License](LICENSE)（1.0 版，由 n8n 撰寫；SPDX 代號 [`SUL-1.0`](https://spdx.org/licenses/SUL-1.0.html)）授權，屬於 [fair-code](https://faircode.io/) 授權。你可以為了自己公司內部的業務（包括在工作上）、個人或非商業用途使用與修改它，也可以免費、為非商業目的分享給別人，修改過的也可以，但要附上它的條款（改過的話，還要註明你改了它）。你不能販售它：不能收費散布它，也不能收費提供給別人使用，例如代管服務。它是原始碼公開（source-available）的軟體，不是開放原始碼促進會（OSI）所定義的開源軟體。它包含的第三方套件與字型沿用各自的授權。以上只是摘要，條款以 [LICENSE](LICENSE) 為準。
