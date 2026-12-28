// Where each conversation's Files panel was last, so reopening it comes back there; apart from the panel,
// which loads when first opened, so that a reply's result card can open it on a file (placeFiles).

/** A conversation's place in its Files panel: the root, the folder, and the file previewed. */
export interface FilePanelPlace {
  root: string;
  dir: string;
  file?: string;
}

const MAX_PLACES = 100;

export const lastPlace = new Map<string, FilePanelPlace>();

/** Opens the conversation's Files panel next on this file of a root (a reply's result card's Open). */
export function placeFiles(convId: string, root: string, file: string): void {
  const slash = file.lastIndexOf('/');
  lastPlace.delete(convId);
  lastPlace.set(convId, { root, dir: slash < 0 ? '' : file.slice(0, slash), file });
  while (lastPlace.size > MAX_PLACES) {
    const oldest = lastPlace.keys().next().value;
    if (oldest === undefined) break;
    lastPlace.delete(oldest);
  }
}
