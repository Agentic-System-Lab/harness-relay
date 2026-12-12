import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isFolderAttachment, isInlineImage } from '../shared/types';
import { writeAttachmentsIn } from './attachments';
import { questionDir } from './cliSubModel';
import { projectInputsRoot } from './protect';
import type { Store } from './store';

/** Only the server writes this hierarchy. Refuse a replaced directory instead of following a link. */
function privateDirectory(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || !lstatSync(path).isDirectory()) throw err;
  }
}

/** A previous server may have stopped before removing its copies. Keep the boundaries between
 * server generations: a surviving process may have mounted one by its existing inode. The files
 * directory of each previous generation includes its whole per-turn tree, now safe to discard. */
export function prepareProjectInputs(root = projectInputsRoot()): void {
  privateDirectory(root);
  const runs = join(root, 'runs');
  privateDirectory(runs);
  const pending = [runs];
  while (pending.length) {
    const node = pending.pop()!;
    for (const entry of readdirSync(node, { withFileTypes: true })) {
      const path = join(node, entry.name);
      if (!entry.isDirectory()) throw new Error(`Invalid project input directory: ${path}`);
      if (entry.name === '0' || entry.name === '1') pending.push(path);
      if (entry.name === 'files') rmSync(join(path, 'runs'), { recursive: true, force: true });
    }
  }
}

/** Numbered nodes of a binary tree: node 1 is the root, nodes 2 and 3 its children. Each node's
 * files have their own directory. The other branch and the parent's files at every fork, then both
 * children of this node, cover EVERY other reader, including slots that have never been allocated.
 * Native sandbox profiles need existing paths, so make these boundaries before launching the CLI. */
function projectInputSlot(root: string, slot: number): { files: string; denied: string[] } {
  if (!Number.isSafeInteger(slot) || slot < 1) throw new Error('Invalid project input slot');
  privateDirectory(root);
  let node = join(root, 'runs');
  privateDirectory(node);
  const denied: string[] = [];
  for (const bit of slot.toString(2).slice(1)) {
    denied.push(join(node, 'files'), join(node, bit === '0' ? '1' : '0'));
    node = join(node, bit);
    privateDirectory(node);
  }
  denied.push(join(node, '0'), join(node, '1'));
  for (const dir of denied) privateDirectory(dir);
  const files = join(node, 'files');
  privateDirectory(files);
  return { files, denied };
}

/** A server generation needs just one persistent number, allocated on its first authorized read.
 * Its per-turn directories can be retired together when the next server takes the data lock. */
export class ProjectInputReaders {
  private readonly generation: ReturnType<typeof projectInputSlot>;
  private lastSlot = 0;

  constructor(
    readonly root: string,
    generation: number,
  ) {
    this.generation = projectInputSlot(root, generation);
  }

  next(): ReturnType<typeof projectInputSlot> {
    const reader = projectInputSlot(this.generation.files, ++this.lastSlot);
    return { files: reader.files, denied: [...this.generation.denied, ...reader.denied] };
  }
}

const readersByStore = new WeakMap<Store, ProjectInputReaders>();

/** A run's own copies of the originals. Never start a CLI inside an uploaded folder or put an upload
 * in a working repository. Each upload has a generated parent, including two with the same name. */
export function projectInputs(store: Store, group: string | null, root = projectInputsRoot()) {
  return turnInputs(store, group, {}, root);
}

/**
 * A turn's own folder of files to read (`ProjectInputReaders`), which no other turn can read and only the server
 * writes, removed when the turn ends: the copies of its project's files, when its group has any, and `earlier`, a
 * fresh session's earlier messages its summary stands for (`compactFreshHistory()`), as the chat has them now, in a
 * file of their own (`earlierPath`). None when there is neither.
 */
export function turnInputs(store: Store, group: string | null, o: { earlier?: string }, root = projectInputsRoot()) {
  const project = Boolean(group && store.hasProjectFiles(group));
  if (!project && o.earlier === undefined) return;
  let readers = readersByStore.get(store);
  if (readers?.root !== root) {
    readers = new ProjectInputReaders(root, store.nextProjectInputGeneration());
    readersByStore.set(store, readers);
  }
  const slot = readers.next();
  const own = questionDir(slot.files);
  try {
    const parts = project ? writeAttachmentsIn(own.cwd, store.storedFileData('project', group!)) : [];
    const paths = parts.map((p) => ({ path: join(own.cwd, p.id, p.name), part: p }));
    const images = paths.filter(({ part }) => isInlineImage(part.mimeType)).map(({ path, part }) => ({ path, mimeType: part.mimeType }));
    // JSON strings keep a name with line breaks or quotes from creating another entry.
    const manifest = paths.map(({ path, part }) =>
      JSON.stringify({ name: part.name, kind: isFolderAttachment(part) ? 'folder' : 'file', path }),
    );
    const prompt = project
      ? `\n\nThe user attached these files to the project's goal. Use them as source material. The paths are temporary for this turn. Refer to files by their names when communicating with other chats.\n${manifest.join('\n')}`
      : '';
    // Beside the uploads, whose folders are named by their ids: never one of theirs.
    const earlierPath = o.earlier === undefined ? undefined : join(own.cwd, 'earlier-messages.txt');
    if (earlierPath) writeFileSync(earlierPath, o.earlier!, { flag: 'wx', mode: 0o600 });
    return { ...own, prompt, images, denied: slot.denied, ...(earlierPath ? { earlierPath } : {}) };
  } catch (err) {
    own.remove();
    throw err;
  }
}
