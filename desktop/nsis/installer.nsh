; Refresh existing Windows shortcuts on install and update so they always point at a fresh,
; per-install versioned `.ico` file inside `$INSTDIR\resources\` instead of `$appExe,0`.
;
; Why a per-install versioned `.ico`:
;   1. Windows Explorer's Shell icon cache (`iconcache_*.db` and in-memory `SysImageList`) is keyed
;      by `(IconLocationPath, IconIndex)`. During an update, `uninstaller.nsh` moves `$INSTDIR\*`
;      into `%TEMP%\ns*.tmp\old-install\` and fires `SHChangeNotify(SHCNE_ASSOCCHANGED)` while
;      `$INSTDIR\Harness Relay.exe` is missing, causing Explorer to cache a blank white document
;      icon for `($appExe, 0)` (cf. electron-builder#10837).
;   2. Overwriting a shortcut with `CreateShortCut ... "$appExe" 0` and calling `SHCNE_ASSOCCHANGED`
;      alone does not evict that cached `($appExe, 0)` entry on Windows 10/11 when the icon path and
;      index stay identical.
;   3. Copying `resources\icon.ico` to `resources\icon-${VERSION}-<tick>.ico` gives every install,
;      upgrade, and same-version reinstall a brand-new `IconLocation` path that has never been in
;      Explorer's cache. On the next update or uninstall, `uninstaller.nsh` wipes `$INSTDIR` cleanly
;      so old copies never accumulate.

!macro _relayWriteShortcut LINK_PATH ICON_PATH DELETE_FIRST
  !if "${DELETE_FIRST}" == "true"
    Delete "${LINK_PATH}"
    ClearErrors
  !endif
  CreateShortCut "${LINK_PATH}" "$appExe" "" "${ICON_PATH}" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "${LINK_PATH}" "${APP_ID}"
  System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x1005, w "${LINK_PATH}", p 0)'
!macroend

!macro customInstall
  SetOutPath "$INSTDIR"
  StrCpy $R8 "$appExe"
  ${if} ${FileExists} "$INSTDIR\resources\icon.ico"
    System::Call 'kernel32::GetTickCount()i.r0'
    IntFmt $R9 "%u" $0
    StrCpy $R7 "$INSTDIR\resources\icon-${VERSION}-$R9.ico"
    System::Call 'kernel32::CopyFileW(w "$INSTDIR\resources\icon.ico", w "$R7", i 0)i.r1'
    ${if} $1 != 0
    ${andIf} ${FileExists} "$R7"
      StrCpy $R8 "$R7"
    ${else}
      StrCpy $R8 "$INSTDIR\resources\icon.ico"
    ${endIf}
  ${endIf}

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${if} ${FileExists} "$newStartMenuLink"
      !insertmacro _relayWriteShortcut "$newStartMenuLink" "$R8" "true"
    ${endIf}
  !endif

  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${if} ${FileExists} "$newDesktopLink"
      !insertmacro _relayWriteShortcut "$newDesktopLink" "$R8" "true"
    ${endIf}
    ; When Desktop is redirected (e.g. OneDrive Known Folder Move), also refresh any separate
    ; shortcut sitting in the local profile Desktop folder, which Explorer merges onto the Desktop.
    StrCpy $R6 "$PROFILE\Desktop\${SHORTCUT_NAME}.lnk"
    ${if} $R6 != $newDesktopLink
    ${andIf} ${FileExists} "$R6"
      !insertmacro _relayWriteShortcut "$R6" "$R8" "true"
    ${endIf}
  !endif

  ; If the user pinned Harness Relay to the Taskbar, update its shortcut in-place (without deleting,
  ; so Windows Taskband keeps the pin) to point at the fresh versioned icon.
  StrCpy $R5 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
  ${if} ${FileExists} "$R5"
    !insertmacro _relayWriteShortcut "$R5" "$R8" "false"
  ${endIf}

  ; Keep Settings -> Apps & Features pointing at the fresh icon as well.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayIcon" "$R8"

  ; Notify Windows Shell of the updated executable, flush association/icon caches, and ask
  ; Windows 10/11's ie4uinit.exe to refresh the per-user icon cache (Sysnative reaches 64-bit
  ; System32 from the 32-bit NSIS process).
  System::Call 'shell32::SHChangeNotify(i 0x00002000, i 0x1005, w "$appExe", p 0)'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
  ${if} ${FileExists} "$WINDIR\Sysnative\ie4uinit.exe"
    nsExec::Exec /TIMEOUT=5000 '"$WINDIR\Sysnative\ie4uinit.exe" -show'
    Pop $0
  ${elseif} ${FileExists} "$SYSDIR\ie4uinit.exe"
    nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\ie4uinit.exe" -show'
    Pop $0
  ${endIf}
  ClearErrors
!macroend
