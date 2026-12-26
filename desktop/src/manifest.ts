/** The package.json of the app folder Electron runs (written by scripts/build.ts). */
export function appManifest(root: { version: string; description?: string; license?: string }) {
  return {
    name: 'harness-relay',
    // Electron names the user-data folder after it: ~/Library/Application Support/Harness Relay on macOS.
    productName: 'Harness Relay',
    // Linux Wayland/X11 window association: matches the AppImage .desktop entry (`linux.syncDesktopName: true`).
    desktopName: 'harness-relay.desktop',
    version: root.version,
    description: root.description ?? 'Harness Relay',
    license: root.license,
    author: 'ChihYu Yeh',
    private: true,
    main: 'main.cjs',
  };
}
