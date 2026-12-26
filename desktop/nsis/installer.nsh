; Refresh existing Start Menu and Desktop shortcuts on updates so a shortcut that Windows
; retargeted into %TEMP%\ns*.tmp\old-install during an update (electron-builder#10837) or
; cached with a missing/older icon always points at the installed executable, and notify
; Windows Shell so the Start Menu, Desktop, and Taskbar icon caches refresh immediately.
!macro customInstall
  ${if} $keepShortcuts == "true"
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      ${if} ${FileExists} "$newStartMenuLink"
        CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
      ${endIf}
    !endif
    !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
      ${if} ${FileExists} "$newDesktopLink"
        CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${endIf}
    !endif
  ${endIf}
  ; SHCNE_ASSOCCHANGED (0x08000000), SHCNF_IDLIST (0x0000): flush Shell icon cache on install and update.
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
