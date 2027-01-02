/**
 * The desktop app's own words (its menus and dialogs), in the two languages of the web app. They are
 * in the language the chat in the app's window shows: the page tells the app (through the server,
 * `PUT /api/desktop/lang`) as it opens and when the user picks another language there, and the app
 * remembers it (desktop.json). Until the window has told it, the language follows the system's, the
 * way the web app follows the browser's: any Chinese is zh-TW.
 */
import { LANGS, type Lang } from '../../src/shared/types';
import type { ManualReason, UpdateFailure } from './update';
import type { WslProblem } from './wsl';

/** The chat's languages: a language added there needs the app's messages in it too (`DESKTOP_MESSAGES`). */
export type DesktopLang = Lang;

/** `value` when it is one of the app's languages (named as the chat names them), else undefined. */
export function asDesktopLang(value: unknown): DesktopLang | undefined {
  return (LANGS as unknown[]).includes(value) ? (value as DesktopLang) : undefined;
}

/** The app's language: the one the chat in its window last showed (`chosen`), else the system's (`preferred`). */
export function appLang(chosen: DesktopLang | undefined, preferred: readonly string[]): DesktopLang {
  return chosen ?? pickLang(preferred);
}

/** The system's preferred languages, in order, as ours: any Chinese → zh-TW, otherwise English. */
export function pickLang(preferred: readonly string[]): DesktopLang {
  for (const tag of preferred) {
    const t = tag.toLowerCase();
    if (t.startsWith('zh')) return 'zh-TW';
    if (t.startsWith('en')) return 'en';
  }
  return 'en';
}

const zhTW = {
  starting: '正在啟動…',
  running: (url: string) => `執行中：${url}`,
  stopping: '正在停止…',
  stopped: '已停止',
  open: '打開 Harness Relay',
  shareWithPhone: '分享到手機（Tailscale）…',
  copyPhoneAddress: (url: string) => `複製手機網址：${url}`,
  openAtLogin: '登入時自動啟動',
  keepAwake: '執行時不讓電腦睡著',
  openDataFolder: '打開資料夾',
  showLog: '查看記錄檔',
  start: '啟動伺服器',
  restart: '重新啟動伺服器…',
  quit: '結束 Harness Relay',

  runInWsl: '在 WSL2 中執行（建議）',
  runningInWsl: (url: string) => `在 WSL2 中執行：${url}`,
  wslPreparing: '正在準備 WSL2…',
  wslElevating: '正在等待系統管理員核准安裝／更新 WSL…',
  wslMigrating: '正在複製 Windows 資料到 WSL2…',
  wslRebootRequired: '等待重新開機以套用 WSL2',
  wslSettingUp: '正在為 Harness Relay 準備 WSL2',
  wslSettingUpDetail: '第一次要下載 Ubuntu 與 Node.js，需要幾分鐘。',
  wslUnavailable: 'Harness Relay 這次在 Windows 上執行',
  wslProblem: {
    'not-installed':
      '這台電腦沒有安裝 WSL：可以讓 Harness Relay 以系統管理員身分安裝 WSL，或在終端機執行 wsl --install --no-distribution，再重新開機。',
    old: '這台電腦的 WSL 太舊（需要 2.4.4 以上）：可以讓 Harness Relay 自動更新 WSL，或在終端機執行 wsl --update。',
    virtualization:
      '這台電腦無法啟動 WSL2 的虛擬機：韌體裡的虛擬化沒有打開，或這是沒有巢狀虛擬化的虛擬機。成員照常可以用，但在 Windows 上只有 Codex 與 Copilot 有沙箱。',
    'not-enabled':
      '「虛擬機器平台」功能沒有打開：可以讓 Harness Relay 以系統管理員身分啟用 WSL，或在終端機執行 wsl --install --no-distribution，再重新開機。',
    wsl1: 'app 的 WSL 發行版以 WSL1 執行，沒有沙箱需要的 user namespace：可以讓 Harness Relay 自動升級，或在終端機執行 wsl --set-version HarnessRelay 2。',
    failed: '準備 WSL2 沒有成功，原因寫在記錄檔裡。',
  } satisfies Record<WslProblem, string>,
  wslActionButton: {
    install: '安裝 WSL 並套用 WSL2',
    update: '更新 WSL 並套用 WSL2',
    'upgrade-version': '升級為 WSL2',
    switch: '在 WSL2 中執行',
  },
  wslRebootTitle: 'WSL 已安裝，請重新開機',
  wslRebootDetail: 'Windows 需要重新開機才能啟用「虛擬機器平台」與 WSL2。重新開機後打開 Harness Relay，就會自動準備並套用 WSL2。',
  wslRebootMigrateNote: '你原本在 Windows 上的對話、設定與金鑰也會在重新開機後自動複製過去（Windows 原本的資料會保留）。',
  wslMigrateFailed: (detail: string) =>
    `複製 Windows 資料到 WSL2 沒有成功，已保留 Windows 原本的資料，伺服器將以全新狀態在 WSL2 啟動：${detail}`,
  wslNext: {
    restart: '選單的「重新啟動伺服器」會再試一次 WSL2。',
    'next-start':
      'Harness Relay 下次啟動時會再試一次 WSL2（現在就試：選單的「重新啟動伺服器」）；在那之前開始的對話會留在 Windows 上的伺服器。',
    menu: '問題解決後，從選單打開「在 WSL2 中執行」或在「設定 → 進階 → 沙箱」啟用即可。',
  } satisfies Record<'restart' | 'next-start' | 'menu', string>,
  wslFolderUnreachable: 'WSL2 讀不到這個資料夾',
  wslFolderUnreachableDetail:
    '請選這台電腦磁碟上的資料夾（例如 C:\\…），或 Harness Relay 自己的 WSL2 裡的資料夾；其他電腦的共用資料夾與其他 WSL 發行版裡的資料夾，在那裡都讀不到。',
  wslOn: '要在 WSL2 中執行 Harness Relay 嗎？',
  wslOnDetail:
    '在 WSL2 裡，完全存取以外，成員的指令和在 Linux 上一樣在 Linux 的沙箱中執行（OpenCode 在 Linux 上只能用完全存取，Grok 的還沒在 WSL2 試過）；在 Windows 上只有 Codex 與 Copilot 有沙箱：Claude Code 與 Grok 的指令不在沙箱裡執行，Muse Code 的指令與開源成員只能在完全存取下執行。第一次會下載 Ubuntu 與 Node.js（約 500 MB），需要幾分鐘。成員的程式與登入需要到設定頁重新安裝與登入；Windows 上的資料夾仍然讀得到（C:\\ 是 /mnt/c）。伺服器會重新啟動，正在工作的成員會停下來。',
  wslOnCopyDetail:
    '你可以一併把目前在 Windows 上的對話、專案、長期記憶、排程、工具設定與金鑰複製過去（資料夾路徑會自動轉成 /mnt/…，Windows 原本的資料不會被刪改）。',
  wslOnWorktreeWarning: (count: number) =>
    `注意：目前在 Windows 上有 ${count} 個平行／專案工作樹（worktree），不會被複製過去；如果有尚未套用或分享的變更，請先在 Windows 上處理。`,
  wslOnButton: '在 WSL2 中執行',
  wslOnCopyButton: '複製資料並在 WSL2 中執行',
  wslOnWithoutCopyButton: '不複製，直接啟用 WSL2',
  wslOff: '要改在 Windows 上執行 Harness Relay 嗎？',
  wslOffDetail:
    '在 Windows 上只有 Codex 與 Copilot 有沙箱：Claude Code 與 Grok 的指令不在沙箱裡執行，Muse Code 的指令與開源成員只能在完全存取下執行。WSL2 裡的對話、成員的程式與它們的登入都留在那裡，切回去時還在。伺服器會重新啟動，正在工作的成員會停下來。',
  wslOffButton: '在 Windows 上執行',

  ok: '好',
  cancel: '取消',
  retry: '再試一次',
  later: '稍後',
  restartNow: '立即重新啟動',
  quitApp: '結束 Harness Relay',
  openInBrowser: '在瀏覽器打開',
  openDownloadPage: '打開下載頁',

  portInUse: (port: number) => `連接埠 ${port} 已經有其他程式在使用`,
  portInUseDetail:
    '可能是用 npm start 或 npm run dev 啟動的 Harness Relay 還在執行。先結束它，再按「再試一次」。要改用其他連接埠，請在 Harness Relay 結束時修改資料夾旁的 desktop.json 裡的 "port"。',
  startFailed: 'Harness Relay 的伺服器無法啟動',
  startTimedOut: 'Harness Relay 的伺服器太久沒有啟動完成，已經停止它',
  startTimedOutDetail: '如果 macOS 詢問是否允許使用鑰匙圈，請先回答，再從選單選「啟動伺服器」。',
  startFailedDetail: (log: string) => (log.trim() ? `最後的輸出：\n\n${log.trim()}` : '沒有任何輸出。詳細內容請看記錄檔。'),
  crashed: 'Harness Relay 的伺服器意外停止了',
  crashedDetail: '從選單列（或系統匣）的圖示選「啟動伺服器」重新啟動，詳細內容請看記錄檔。',
  restartConfirm: '要重新啟動伺服器嗎？',
  restartDetail: '正在回覆的對話會被中斷。',
  version: '版本',

  // The menu bar of the chat's window (macOS; on Windows and Linux, Alt shows it).
  mAbout: '關於 Harness Relay',
  mHide: '隱藏 Harness Relay',
  mHideOthers: '隱藏其他',
  mShowAll: '顯示全部',
  mEdit: '編輯',
  mUndo: '復原',
  mRedo: '重做',
  mCut: '剪下',
  mCopy: '拷貝',
  mPaste: '貼上',
  mSelectAll: '全選',
  mView: '顯示方式',
  mReload: '重新載入',
  mActualSize: '實際大小',
  mZoomIn: '放大',
  mZoomOut: '縮小',
  mFullScreen: '全螢幕',
  mWindow: '視窗',
  mMinimize: '縮到最小',
  mClose: '關閉視窗',

  tailscaleMissing: '找不到 Tailscale',
  tailscaleMissingDetail: '要從手機使用，請在這台電腦和手機都安裝 Tailscale，並登入同一個 tailnet。在 Mac 上，裝好 Tailscale app 即可。',
  tailscaleNotRunning: 'Tailscale 還沒有連線',
  checkConnection: '檢查連線',
  tailscaleNotRunningDetail: '開啟 Tailscale 並登入帳號，完成後回到這裡檢查連線。',
  tailscaleApproval: '要先為你的 tailnet 開啟 Serve 和 HTTPS',
  tailscaleApprovalDetail: '已經在瀏覽器打開 Tailscale 的頁面。在那裡允許之後，再選一次「分享到手機」。',
  tailscaleAccessDenied: 'Tailscale 不允許這個使用者變更設定',
  tailscaleAccessDeniedDetail: (output: string) =>
    `在終端機執行一次：\n\nsudo tailscale set --operator=$USER\n\n再選一次「分享到手機」。\n\nTailscale 的訊息：\n${output}`,
  tailscaleFailed: '無法分享到 tailnet',
  tailscaleFailedDetail: (output: string) => `Tailscale 的訊息：\n${output}`,
  tailscaleStatusUnknown:
    '讀不到這台電腦目前在 tailnet 分享了什麼（tailscale serve status 沒有回應），為了不蓋掉其他服務或 Funnel，這次沒有分享。請確認 Tailscale 正常執行，再選一次「分享到手機」。',
  tailscalePortsTaken:
    '這台電腦的 tailnet 網址上，HTTPS 的 443、8443 與 10000 都已經分享了其他服務。請照「用手機連線」的說明手動分享，或先用 tailscale serve --https=<port> off 停止其中一個。',
  needsRestart: '伺服器要重新啟動，才會接受從手機來的連線',
  needsRestartDetail: (url: string) => `重新啟動後，在手機打開：\n\n${url}\n\n正在回覆的對話會被中斷。`,
  loginItemApproval: '請在系統設定允許 Harness Relay 登入時啟動',
  loginItemApprovalDetail: '打開「系統設定 → 一般 → 登入項目與延伸功能」，允許 Harness Relay。',

  // Updates (update.ts)
  updateTo: (version: string) => `更新到 ${version}…`,
  updateDownloading: (percent: number) => `正在下載更新…（${percent}%）`,
  updateInstalling: '正在安裝更新…',
  updateWaiting: '更新已就緒，等回答結束後切換',
  updateSwitchNow: '立即切換到新版…',
  updateSwitchConfirm: '要立即切換到新版嗎？',
  updateSwitchDetail: (replying: number | undefined) =>
    replying ? `有 ${replying} 個對話正在回覆，切換時會被中斷。` : '正在回覆的對話會被中斷。',
  updateSwitch: '立即切換',
  updateConfirm: (version: string) => `要把 Harness Relay 更新到 ${version} 嗎？`,
  updateConfirmDetail:
    'Harness Relay 會下載新版並檢查它，然後結束、換成新版再打開。有對話正在回覆時，會等它們都回答完再切換；也可以從選單立即切換。',
  updateNow: '立即更新',
  whatChanged: '查看變更內容',
  updateManual: '這個 Harness Relay 無法自己更新',
  updateManualDetail: (why: ManualReason) =>
    ({
      'not-packaged': '它是從原始碼執行的（npm run desktop）。請到發布頁下載新版。',
      'no-installer': '新版沒有這個系統的安裝檔。請到發布頁看看。',
      'no-checksum': 'GitHub 沒有提供這個安裝檔的檢查碼，無法確認下載的內容。請到發布頁手動下載。',
      'read-only':
        'Harness Relay 不在可以替換的位置（例如直接從 .dmg 執行，或所在的資料夾不能寫入）。請到發布頁下載新版；在 Mac 上，請把它拖到「應用程式」資料夾。',
      'not-appimage': '在 Linux 上只有 AppImage 能自己更新。請到發布頁下載新版。',
    })[why],
  updateFailed: '無法更新 Harness Relay',
  updateFailedDetail: (failure: UpdateFailure) =>
    ({
      download: '下載失敗。請確認網路連線，再試一次。',
      checksum: '下載的檔案和 GitHub 公布的檢查碼不符，已經刪除，沒有安裝。',
      unpack: '無法打開下載的安裝檔。',
      verify: '下載的 app 簽章、識別碼或版本不符，沒有安裝。',
      replace: '無法把目前的 app 換成新版，目前的版本維持不變。',
      start: '無法啟動新版。Harness Relay 繼續執行目前的版本。',
    })[failure],
  updateOpenedInstaller: '已經打開新版的安裝檔：把 Harness Relay 拖到「應用程式」資料夾、取代舊版即可（macOS 可能要求允許「App 管理」）。',

  // Rollback (rollback.ts)
  rollbackTo: (version: string) => `退回前一版 ${version}…`,
  rollbackDownloading: (percent: number) => `正在下載前一版…（${percent}%）`,
  rollbackRestoring: '正在退回前一版…',
  rollbackWaiting: '前一版已就緒，等回答結束後切換',
  rollbackSwitchNow: '立即切換回前一版…',
  rollbackSwitchConfirm: '要立即切換回前一版嗎？',
  rollbackConfirm: (version: string) => `要把 Harness Relay 退回 ${version} 嗎？`,
  rollbackConfirmDetail:
    'Harness Relay 會驗證保留的前一版，然後結束、切回前一版再打開。你在這個版本建立的對話與設定都會保留。有對話正在回覆時，會等它們都回答完再切換。',
  rollbackConfirmOnlineDetail:
    'Harness Relay 會下載並驗證前一版的官方安裝檔，然後結束、切回前一版再打開。你在這個版本建立的對話與設定都會保留。',
  rollbackSchemaChangedDetail: (currentVer: string, prevVer: string) =>
    `${currentVer} 已升級資料庫結構，直接由 ${prevVer} 開啟可能發生相容性問題。\n\n選擇「退回並還原更新前資料庫」會先把目前的資料庫另存一份安全備份，再還原更新前的快照；選擇「只退回程式」會保留目前的資料庫。`,
  rollbackNow: '退回前一版',
  rollbackRestoreDb: '退回並還原更新前資料庫',
  rollbackKeepDb: '只退回程式',
  rollbackFailed: '無法退回前一版 Harness Relay',
  rollbackFailedDetail: (failure: UpdateFailure) =>
    ({
      download: '下載前一版安裝檔失敗。請確認網路連線，再試一次，或到發布頁手動下載。',
      checksum: '前一版的檔案檢查碼不符，為了安全沒有還原。請到發布頁手動下載。',
      unpack: '無法打開前一版的安裝檔。',
      verify: '前一版的簽章、識別碼或版本不符，為了安全沒有還原。',
      replace: '無法還原前一版的程式，目前的版本維持不變。',
      start: '無法啟動前一版。Harness Relay 繼續執行目前的版本。',
    })[failure],
  startFailedAfterUpdate: (newVer: string, prevVer: string) => `更新到 ${newVer} 後伺服器無法啟動，要退回 ${prevVer} 嗎？`,
  startFailedAfterUpdateDetail: (prevVer: string, log: string) =>
    `剛更新完成的版本在啟動時發生錯誤。你可以立即退回先前正常運作的 ${prevVer}（更新前的資料庫快照也會一併保護並還原）。${log.trim() ? `\n\n最後的輸出：\n\n${log.trim()}` : ''}`,
  rollbackToPrevious: (version: string) => `退回 ${version}`,

  // Display picker (displayPicker.ts)
  pickDisplayTitle: '選擇要擷取的畫面',
  pickDisplayScreens: '螢幕',
  pickDisplayWindows: '視窗',
  pickDisplayShare: '開始擷取',
  pickDisplayEmpty: '找不到可用的螢幕或視窗',
  pickDisplayAudioNote: '系統與會議聲音會一併錄製',

  // Labs Proactive assistant (proactiveCapture.ts / proactiveToast.ts)
  proactivePause: '暫停主動助理觀察',
  proactiveResume: '恢復主動助理觀察',
  proactiveCaptureNow: '觀察目前螢幕',
  proactiveToastCopy: '複製內容',
  proactiveToastDelegate: '交給團隊處理',
  proactiveToastDismiss: '關閉',
  proactiveToastNotHelpful: '沒幫助',
  proactiveToastBadge: '主動助理',
};

export type DesktopMessages = typeof zhTW;

const en: DesktopMessages = {
  starting: 'Starting…',
  running: (url) => `Running at ${url}`,
  stopping: 'Stopping…',
  stopped: 'Stopped',
  open: 'Open Harness Relay',
  shareWithPhone: 'Share with your phone (Tailscale)…',
  copyPhoneAddress: (url) => `Copy phone address: ${url}`,
  openAtLogin: 'Open at login',
  keepAwake: 'Keep this computer awake while running',
  openDataFolder: 'Open data folder',
  showLog: 'Show log',
  start: 'Start server',
  restart: 'Restart server…',
  quit: 'Quit Harness Relay',

  runInWsl: 'Run in WSL2 (recommended)',
  runningInWsl: (url) => `Running in WSL2: ${url}`,
  wslPreparing: 'Getting WSL2 ready…',
  wslElevating: 'Waiting for Windows administrator approval to install or update WSL…',
  wslMigrating: 'Copying Windows data to WSL2…',
  wslRebootRequired: 'Waiting for a restart to switch to WSL2',
  wslSettingUp: 'Getting WSL2 ready for Harness Relay',
  wslSettingUpDetail: 'The first time, it downloads Ubuntu and Node.js: this takes a few minutes.',
  wslUnavailable: 'Harness Relay runs on Windows this time',
  wslProblem: {
    'not-installed':
      'WSL is not installed on this computer: let Harness Relay install WSL as administrator, or run wsl --install --no-distribution in a terminal and restart.',
    old: "This computer's WSL is too old (2.4.4 or later is needed): let Harness Relay update WSL, or run wsl --update in a terminal.",
    virtualization:
      "WSL2's virtual machine cannot start on this computer: virtualization is off in its firmware, or this is a virtual machine without nested virtualization. The members work as before, but on Windows only Codex and Copilot have a sandbox.",
    'not-enabled':
      'The Virtual Machine Platform feature is off: let Harness Relay enable WSL as administrator, or run wsl --install --no-distribution and restart.',
    wsl1: "The app's WSL distribution runs as WSL1, which has none of the user namespaces the sandboxes need: let Harness Relay upgrade it, or run wsl --set-version HarnessRelay 2 in a terminal.",
    failed: 'Getting WSL2 ready did not work: the log says why.',
  },
  wslActionButton: {
    install: 'Install WSL and use WSL2',
    update: 'Update WSL and use WSL2',
    'upgrade-version': 'Upgrade to WSL2',
    switch: 'Run in WSL2',
  },
  wslRebootTitle: 'WSL is installed — restart Windows',
  wslRebootDetail:
    'Windows needs a restart to finish turning on Virtual Machine Platform and WSL2. Open Harness Relay after restarting and it will set up and switch to WSL2 automatically.',
  wslRebootMigrateNote:
    'Your existing Windows conversations, settings, and keys are also queued to be copied after the restart (your original Windows data stays untouched).',
  wslMigrateFailed: (detail) =>
    `Copying Windows data to WSL2 did not succeed. Your original Windows data is untouched, and the server will start fresh in WSL2: ${detail}`,
  wslNext: {
    restart: 'Restart server in the menu tries WSL2 again.',
    'next-start':
      'Harness Relay tries WSL2 again at its next start (or now: Restart server in the menu); the conversations started until then stay with its server on Windows.',
    menu: 'Once that is fixed, turn on Run in WSL2 in the menu or in Settings → Advanced → Sandboxes.',
  },
  wslFolderUnreachable: 'WSL2 cannot reach that folder',
  wslFolderUnreachableDetail:
    "Choose a folder on one of this computer's drives (such as C:\\…) or in Harness Relay's own WSL2: another computer's shared folders and other WSL distributions' folders are out of its reach.",
  wslOn: 'Run Harness Relay in WSL2?',
  wslOnDetail:
    "In WSL2, below full access, the members' commands run in Linux's sandboxes, as on Linux (OpenCode runs only with full access; Grok's was not tried in WSL2 yet); on Windows only Codex and Copilot have one: Claude Code's and Grok's commands run outside any, and Muse Code's commands and the open-source members run only with full access. The first time, it downloads Ubuntu and Node.js (about 500 MB): a few minutes. The members' programs and sign-ins need to be installed and signed in again in Settings; your folders on Windows stay reachable (C:\\ is /mnt/c). The server restarts, stopping the members at work.",
  wslOnCopyDetail:
    'You can also copy your current Windows conversations, projects, memories, schedules, tool settings, and keys into WSL2 (folder paths are converted to /mnt/… automatically, and your Windows data stays untouched).',
  wslOnWorktreeWarning: (count) =>
    `Note: ${count} active parallel or project worktree(s) on Windows will not be copied. Apply or share any uncommitted worktree changes on Windows first if needed.`,
  wslOnButton: 'Run in WSL2',
  wslOnCopyButton: 'Copy data and run in WSL2',
  wslOnWithoutCopyButton: 'Run in WSL2 without copying',
  wslOff: 'Run Harness Relay on Windows?',
  wslOffDetail:
    "On Windows only Codex and Copilot have a sandbox: Claude Code's and Grok's commands run outside any, and Muse Code's commands and the open-source members run only with full access. The conversations in WSL2, the members' programs and their sign-ins stay there, for when you come back. The server restarts, stopping the members at work.",
  wslOffButton: 'Run on Windows',

  ok: 'OK',
  cancel: 'Cancel',
  retry: 'Try again',
  later: 'Later',
  restartNow: 'Restart now',
  quitApp: 'Quit Harness Relay',
  openInBrowser: 'Open in browser',
  openDownloadPage: 'Open download page',

  portInUse: (port) => `Port ${port} is already in use by another program`,
  portInUseDetail:
    'It may be a Harness Relay started with npm start or npm run dev. Stop it, then choose Try again. To use another port, quit Harness Relay and change "port" in desktop.json, next to its data folder.',
  startFailed: "Harness Relay's server could not start",
  startTimedOut: "Harness Relay's server took too long to start and was stopped",
  startTimedOutDetail: 'If macOS asked whether Harness Relay may use the keychain, answer it, then choose Start server in the menu.',
  startFailedDetail: (log) => (log.trim() ? `Its last output:\n\n${log.trim()}` : 'It printed nothing. See the log for details.'),
  crashed: "Harness Relay's server stopped unexpectedly",
  crashedDetail: 'Choose Start server from the icon in the menu bar (or system tray) to start it again. See the log for details.',
  restartConfirm: 'Restart the server?',
  restartDetail: 'Conversations that are replying will be stopped.',
  version: 'Version',

  mAbout: 'About Harness Relay',
  mHide: 'Hide Harness Relay',
  mHideOthers: 'Hide Others',
  mShowAll: 'Show All',
  mEdit: 'Edit',
  mUndo: 'Undo',
  mRedo: 'Redo',
  mCut: 'Cut',
  mCopy: 'Copy',
  mPaste: 'Paste',
  mSelectAll: 'Select All',
  mView: 'View',
  mReload: 'Reload',
  mActualSize: 'Actual Size',
  mZoomIn: 'Zoom In',
  mZoomOut: 'Zoom Out',
  mFullScreen: 'Full Screen',
  mWindow: 'Window',
  mMinimize: 'Minimize',
  mClose: 'Close Window',

  tailscaleMissing: 'Tailscale was not found',
  tailscaleMissingDetail:
    'To use Harness Relay from your phone, install Tailscale on this computer and on the phone, signed in to the same tailnet. On a Mac, the Tailscale app is enough.',
  tailscaleNotRunning: 'Tailscale is not connected',
  checkConnection: 'Check connection',
  tailscaleNotRunningDetail: 'Open Tailscale and sign in. When setup finishes, return here to check the connection.',
  tailscaleApproval: 'Serve and HTTPS have to be turned on for your tailnet first',
  tailscaleApprovalDetail: "Tailscale's page is open in your browser. Allow it there, then choose Share with your phone again.",
  tailscaleAccessDenied: 'Tailscale does not let this user change its settings',
  tailscaleAccessDeniedDetail: (output) =>
    `Run this once in a terminal:\n\nsudo tailscale set --operator=$USER\n\nThen choose Share with your phone again.\n\nTailscale said:\n${output}`,
  tailscaleFailed: 'Could not share with your tailnet',
  tailscaleFailedDetail: (output) => `Tailscale said:\n${output}`,
  tailscaleStatusUnknown:
    'Could not read what this computer already shares with the tailnet (tailscale serve status did not answer), so nothing was shared: it could take over another service or Funnel. Check that Tailscale runs, then choose Share with your phone again.',
  tailscalePortsTaken:
    "HTTPS ports 443, 8443 and 10000 of this computer's tailnet address already share something else. Share Harness Relay by hand, as in Use it from your phone, or first stop one of them with tailscale serve --https=<port> off.",
  needsRestart: 'The server has to restart to accept connections from your phone',
  needsRestartDetail: (url) => `After the restart, open this on your phone:\n\n${url}\n\nConversations that are replying will be stopped.`,
  loginItemApproval: 'Allow Harness Relay to open at login in System Settings',
  loginItemApprovalDetail: 'Open System Settings → General → Login Items & Extensions and allow Harness Relay.',

  updateTo: (version) => `Update to ${version}…`,
  updateDownloading: (percent) => `Downloading the update… (${percent}%)`,
  updateInstalling: 'Installing the update…',
  updateWaiting: 'Update ready: switches once replies finish',
  updateSwitchNow: 'Switch to the new version now…',
  updateSwitchConfirm: 'Switch to the new version now?',
  updateSwitchDetail: (replying) =>
    replying === 1
      ? 'A conversation is replying: it will be stopped.'
      : replying
        ? `${replying} conversations are replying: they will be stopped.`
        : 'Conversations that are replying will be stopped.',
  updateSwitch: 'Switch now',
  updateConfirm: (version) => `Update Harness Relay to ${version}?`,
  updateConfirmDetail:
    'Harness Relay downloads the new version and checks it, then quits and opens again as the new version. If conversations are replying, it waits until they have finished; the menu can also switch at once.',
  updateNow: 'Update now',
  whatChanged: 'What’s changed',
  updateManual: 'This Harness Relay cannot update itself',
  updateManualDetail: (why) =>
    ({
      'not-packaged': 'It runs from the source code (npm run desktop). Download the new version from the releases page.',
      'no-installer': 'The new version has no installer for this system. See the releases page.',
      'no-checksum':
        'GitHub gives no checksum for its installer, so the download could not be checked. Download it from the releases page.',
      'read-only':
        'Harness Relay cannot be replaced where it is (it runs from the .dmg, say, or from a folder it may not write in). Download the new version from the releases page; on a Mac, drag it into Applications.',
      'not-appimage': 'On Linux, only the AppImage updates itself. Download the new version from the releases page.',
    })[why],
  updateFailed: 'Could not update Harness Relay',
  updateFailedDetail: (failure) =>
    ({
      download: 'The download failed. Check the connection and try again.',
      checksum: 'The download does not match the checksum GitHub published for it: it was deleted, not installed.',
      unpack: 'The downloaded installer could not be opened.',
      verify: "The downloaded app's signature, identifier or version is not the expected one: it was not installed.",
      replace: 'The app could not be replaced by the new version: this version stays as it is.',
      start: 'The new version could not be started. Harness Relay runs on as this version.',
    })[failure],
  updateOpenedInstaller:
    "The new version's installer is open: drag Harness Relay into Applications, replacing this one (macOS may ask you to allow App Management).",

  rollbackTo: (version) => `Roll back to ${version}…`,
  rollbackDownloading: (percent) => `Downloading previous version… (${percent}%)`,
  rollbackRestoring: 'Rolling back to previous version…',
  rollbackWaiting: 'Previous version ready: switches once replies finish',
  rollbackSwitchNow: 'Switch to the previous version now…',
  rollbackSwitchConfirm: 'Switch to the previous version now?',
  rollbackConfirm: (version) => `Roll back Harness Relay to ${version}?`,
  rollbackConfirmDetail:
    'Harness Relay verifies the kept previous version, then quits and opens again as that version. Your conversations and settings stay intact. If conversations are replying, it waits until they have finished.',
  rollbackConfirmOnlineDetail:
    'Harness Relay downloads and verifies the official installer for the previous version, then quits and opens again as that version. Your conversations and settings stay intact.',
  rollbackSchemaChangedDetail: (currentVer, prevVer) =>
    `${currentVer} upgraded the database schema, so opening it directly with ${prevVer} may cause compatibility issues.\n\nChoosing “Roll back & restore pre-update database” saves a safety copy of your current database first and then restores the pre-update snapshot; choosing “Roll back app only” keeps the current database as is.`,
  rollbackNow: 'Roll back now',
  rollbackRestoreDb: 'Roll back & restore pre-update database',
  rollbackKeepDb: 'Roll back app only',
  rollbackFailed: 'Could not roll back Harness Relay',
  rollbackFailedDetail: (failure) =>
    ({
      download:
        'Could not download the previous version installer. Check your connection and try again, or download it from the releases page.',
      checksum:
        'The previous version file did not match its expected checksum and was not restored. Download it from the releases page instead.',
      unpack: 'Could not open the previous version installer.',
      verify: "The previous version's signature, identifier or version did not match: it was not restored.",
      replace: 'The app could not be replaced by the previous version: this version stays as it is.',
      start: 'The previous version could not be started. Harness Relay runs on as this version.',
    })[failure],
  startFailedAfterUpdate: (newVer, prevVer) => `Server failed to start after updating to ${newVer}. Roll back to ${prevVer}?`,
  startFailedAfterUpdateDetail: (prevVer, log) =>
    `The newly updated version failed while starting up. You can roll back to ${prevVer} right away (your pre-update database snapshot will be restored safely after saving a copy of the current database).${log.trim() ? `\n\nLast output:\n\n${log.trim()}` : ''}`,
  rollbackToPrevious: (version) => `Roll back to ${version}`,

  pickDisplayTitle: 'Choose what to capture',
  pickDisplayScreens: 'Screens',
  pickDisplayWindows: 'Windows',
  pickDisplayShare: 'Start capture',
  pickDisplayEmpty: 'No screens or windows are available to capture.',
  pickDisplayAudioNote: 'System and meeting audio will be captured as well',

  // Labs Proactive assistant (proactiveCapture.ts / proactiveToast.ts)
  proactivePause: 'Pause proactive observer',
  proactiveResume: 'Resume proactive observer',
  proactiveCaptureNow: 'Observe current screen',
  proactiveToastCopy: 'Copy',
  proactiveToastDelegate: 'Run with team',
  proactiveToastDismiss: 'Dismiss',
  proactiveToastNotHelpful: 'Not helpful',
  proactiveToastBadge: 'Proactive',
};

export const DESKTOP_MESSAGES: Record<DesktopLang, DesktopMessages> = { 'zh-TW': zhTW, en };

export function messages(lang: DesktopLang): DesktopMessages {
  return DESKTOP_MESSAGES[lang];
}
