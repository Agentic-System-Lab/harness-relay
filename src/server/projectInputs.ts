import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { projectAskUploadsAllowed } from '../shared/projectAsk';
import { isFolderAttachment, isInlineImage } from '../shared/types';
import { safeFileName, stageProjectAskAttachments, writeAttachmentsIn, type AttachmentPart } from './attachments';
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
 * Its per-turn directories can be retired together when the next server takes the data lock.
 * A reader named by an owner (a member of a conversation) keeps its slot for the generation: what its
 * runs are denied stays the same from turn to turn, so a CLI that keeps the sandbox a session was made
 * with (Grok's profile, Muse Code's grant) resumes that session. A slot never has two owners. */
export class ProjectInputReaders {
  private readonly generation: ReturnType<typeof projectInputSlot>;
  private lastSlot = 0;
  private readonly owned = new Map<string, number>();

  constructor(
    readonly root: string,
    generation: number,
  ) {
    this.generation = projectInputSlot(root, generation);
  }

  next(owner?: string): ReturnType<typeof projectInputSlot> {
    let slot = owner === undefined ? undefined : this.owned.get(owner);
    if (slot === undefined) {
      slot = ++this.lastSlot;
      if (owner !== undefined) this.owned.set(owner, slot);
    }
    const reader = projectInputSlot(this.generation.files, slot);
    return { files: reader.files, denied: [...this.generation.denied, ...reader.denied] };
  }
}

const readersByStore = new WeakMap<Store, ProjectInputReaders>();

function readersFor(store: Store, root: string): ProjectInputReaders {
  let readers = readersByStore.get(store);
  if (readers?.root !== root) {
    readers = new ProjectInputReaders(root, store.nextProjectInputGeneration());
    readersByStore.set(store, readers);
  }
  return readers;
}

function writeGoalFilesIn(slotFiles: string, store: Store, group: string) {
  const own = questionDir(slotFiles);
  try {
    const parts = writeAttachmentsIn(own.cwd, store.storedFileData('project', group));
    const paths = parts.map((p) => ({ path: join(own.cwd, p.id, p.name), part: p }));
    const images = paths.filter(({ part }) => isInlineImage(part.mimeType)).map(({ path, part }) => ({ path, mimeType: part.mimeType }));
    // JSON strings keep a name with line breaks or quotes from creating another entry.
    const manifest = paths.map(({ path, part }) =>
      JSON.stringify({ name: part.name, kind: isFolderAttachment(part) ? 'folder' : 'file', path }),
    );
    const prompt = `\n\nThe user attached these files to the project's goal. Use them as source material. The paths are temporary for this turn. Refer to files by their names when communicating with other chats.\n${manifest.join('\n')}`;
    return { ...own, prompt, images };
  } catch (err) {
    own.remove();
    throw err;
  }
}

/** A run's own copies of the originals. Never start a CLI inside an uploaded folder or put an upload
 * in a working repository. Each upload has a generated parent, including two with the same name, and
 * each run its own folder of them, in its owner's slot (`ProjectInputReaders.next()`). */
export function projectInputs(store: Store, group: string | null, owner?: string, root = projectInputsRoot()) {
  if (!group || !store.hasProjectFiles(group)) return;
  const slot = readersFor(store, root).next(owner);
  const goal = writeGoalFilesIn(slot.files, store, group);
  return { ...goal, denied: slot.denied };
}

export interface ProjectAskUploadRequest {
  groupId: string;
  askId: string;
  /** All attachments referenced by this Ask-the-Project turn and its prior history (staged read-only). */
  allParts: readonly AttachmentPart[];
  /** Attachments on the current turn (inline images passed directly to vision-capable CLIs). */
  currentParts: readonly AttachmentPart[];
}

export interface StagedProjectRunInputs {
  goal?: { cwd: string; prompt: string; images: { path: string; mimeType: string }[] };
  askUploads?: {
    cwd: string;
    images: { path: string; mimeType: string }[];
    pathFor: (a: Pick<AttachmentPart, 'id' | 'name'>) => string;
  };
  denied: string[];
  remove: () => void;
}

/**
 * Stages a project draft run's optional goal files AND optional Ask-the-Project user uploads inside ONE
 * binary-tree `ProjectInputReaders` slot so a single `denied` list isolates both from every other
 * conversation, execution task, project, and sibling Ask-the-Project thread (including future runs).
 * Persisted originals under `projectAskAttachmentsRoot()` remain unconditionally denied to every sandbox.
 */
export async function stageProjectRunInputs(
  store: Store,
  group: string | null,
  askUploads?: ProjectAskUploadRequest,
  root = projectInputsRoot(),
): Promise<StagedProjectRunInputs | undefined> {
  const hasGoal = Boolean(group && store.hasProjectFiles(group));
  const hasUploads = Boolean(
    group &&
    askUploads &&
    projectAskUploadsAllowed(true, askUploads.groupId === group, Boolean(askUploads.askId), askUploads.allParts.length > 0),
  );
  if (!hasGoal && !hasUploads) return undefined;
  const slot = readersFor(store, root).next();
  let goalOwn: ReturnType<typeof writeGoalFilesIn> | undefined;
  let askOwn: ReturnType<typeof questionDir> | undefined;
  try {
    if (hasGoal) goalOwn = writeGoalFilesIn(slot.files, store, group!);
    let stagedAsk: StagedProjectRunInputs['askUploads'];
    if (hasUploads && askUploads) {
      askOwn = questionDir(slot.files);
      await stageProjectAskAttachments(group!, askUploads.askId, askOwn.cwd, askUploads.allParts);
      const askDir = askOwn.cwd;
      const pathFor = (a: Pick<AttachmentPart, 'id' | 'name'>) => join(askDir, a.id, safeFileName(a.name));
      const images = askUploads.currentParts
        .filter((p) => isInlineImage(p.mimeType))
        .map((p) => ({ path: pathFor(p), mimeType: p.mimeType }))
        .filter((img) => existsSync(img.path));
      stagedAsk = { cwd: askDir, images, pathFor };
    }
    return {
      ...(goalOwn ? { goal: { cwd: goalOwn.cwd, prompt: goalOwn.prompt, images: goalOwn.images } } : {}),
      ...(stagedAsk ? { askUploads: stagedAsk } : {}),
      denied: slot.denied,
      remove: () => {
        goalOwn?.remove();
        askOwn?.remove();
      },
    };
  } catch (err) {
    askOwn?.remove();
    goalOwn?.remove();
    throw err;
  }
}
