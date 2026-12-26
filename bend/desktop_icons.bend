import Base

# Formal model of Harness Relay's cross-platform desktop icon invariants:
#   - Windows ICO frame encoding: sizes < 256 MUST use uncompressed 32-bit BGRA DIB (BMP),
#     while 256 uses PNG compression (per Microsoft's Windows ICO guidelines).
#   - Runtime BrowserWindow icon selection: macOS uses bundle icon.icns (no per-window override),
#     Windows prefers native icon.ico outside app.asar (falling back to app.png), Linux uses app.png.
#   - Tray icon selection: macOS uses monochrome template image, Windows/Linux use coloured mark.
#   - Packaged icon completeness gate across macOS, Windows, and Linux.
#   - Windows shortcut icon cache-busting source selection (`resources/icon-<version>-<token>.ico`
#     preferred over `resources/icon.ico`, falling back to `Harness Relay.exe` only when absent).
#   - Windows runtime shortcut self-heal gate (never creates deleted shortcuts, never hijacks
#     unowned shortcuts, repairs stale/retargeted/exe-icon/mismatched-AUMI shortcuts, idempotent).
# Mirrors:
#   - `desktop/src/icons.ts` (`icoEncodingForSize`, `packagedIconsValid`)
#   - `desktop/src/lifecycle.ts` (`windowIconPath`, `trayIconPath`, `shortcutIconSource`, `shortcutRepairAction`)

type DesktopPlatform is Data:
  PlatDarwin{}
  PlatWin32{}
  PlatLinux{}

type IcoEncoding is Data:
  EncDib{}
  EncPng{}

type WindowIconKind is Data:
  WinIconNone{}
  WinIconIco{}
  WinIconPng{}

type TrayIconKind is Data:
  TrayTemplate{}
  TrayColor{}

type ShortcutIconSource is Data:
  IconVersionedIco{}
  IconStaticIco{}
  IconAppExe{}

type ShortcutRepairAction is Data:
  ShortcutSkip{}
  ShortcutOk{}
  ShortcutRepair{}

# Sizes below 256 px MUST be encoded as uncompressed 32-bit BGRA DIB (BMP) so Windows Explorer,
# Start Menu, Taskbar, and NSIS never fail to decode them; 256 px uses PNG compression.
def ico_entry_encoding(is_256: Bool) -> IcoEncoding:
  match is_256:
    case False{}:
      EncDib{}
    case True{}:
      EncPng{}

# Runtime BrowserWindow icon resolution by platform and whether `icon.ico` exists outside app.asar.
def window_icon_kind(platform: DesktopPlatform, ico_on_disk: Bool) -> WindowIconKind:
  match platform ico_on_disk:
    case PlatDarwin{} _:
      WinIconNone{}
    case PlatWin32{} True{}:
      WinIconIco{}
    case PlatWin32{} False{}:
      WinIconPng{}
    case PlatLinux{} _:
      WinIconPng{}

# Tray / menu-bar icon style by platform.
def tray_icon_kind(platform: DesktopPlatform) -> TrayIconKind:
  match platform:
    case PlatDarwin{}:
      TrayTemplate{}
    case PlatWin32{}:
      TrayColor{}
    case PlatLinux{}:
      TrayColor{}

# Packaged app icon completeness gate (`desktop/scripts/check-package.ts`).
def packaged_icons_valid(
  platform: DesktopPlatform,
  has_runtime_pngs: Bool,
  has_platform_icon: Bool,
  has_desktop_name: Bool
) -> Bool:
  match platform has_runtime_pngs has_platform_icon has_desktop_name:
    case _ False{} _ _:
      False{}
    case _ True{} False{} _:
      False{}
    case PlatLinux{} True{} True{} False{}:
      False{}
    case PlatLinux{} True{} True{} True{}:
      True{}
    case PlatDarwin{} True{} True{} _:
      True{}
    case PlatWin32{} True{} True{} _:
      True{}

# Windows shortcut icon source selection (`desktop/nsis/installer.nsh` & `desktop/src/lifecycle.ts`).
def shortcut_icon_source(has_resources_ico: Bool, versioned_copy_ok: Bool) -> ShortcutIconSource:
  match has_resources_ico versioned_copy_ok:
    case False{} _:
      IconAppExe{}
    case True{} True{}:
      IconVersionedIco{}
    case True{} False{}:
      IconStaticIco{}

# Runtime Windows shortcut self-heal gate (`desktop/src/lifecycle.ts`).
def shortcut_repair_action(
  exists: Bool,
  owned: Bool,
  target_matches: Bool,
  icon_is_fresh_ico: Bool,
  aumi_matches: Bool
) -> ShortcutRepairAction:
  match exists owned target_matches icon_is_fresh_ico aumi_matches:
    case False{} _ _ _ _:
      ShortcutSkip{}
    case True{} False{} _ _ _:
      ShortcutSkip{}
    case True{} True{} True{} True{} True{}:
      ShortcutOk{}
    case True{} True{} _ _ _:
      ShortcutRepair{}
