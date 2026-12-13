import type { Root } from 'hast';
import { markdownMsPerChar } from '../shared/mentions';
import type { CheckReply, CheckRequest } from './markdownGate';
import { forTransfer, readMarkdown } from './markdownPlugins';

/*
 * The page's reader of a long Markdown text (`markdownGate.ts`): reads it as `components/Markdown.tsx` does
 * (`readMarkdown()`) and sends back the HTML syntax tree, which the page draws, or says it could not. The page
 * stops this worker when a read takes too long. Once loaded, it says how fast this device reads dense ordinary
 * Markdown, measured as the server measures its own (`markdownMsPerChar()`), so that the page's limits are the
 * server's on this device.
 */

const scope = self as unknown as {
  postMessage(message: CheckReply): void;
  onmessage: ((event: { data: CheckRequest }) => void) | null;
};

scope.postMessage({ ready: true, rate: markdownMsPerChar() });

scope.onmessage = ({ data }) => {
  let tree: Root | undefined;
  try {
    tree = forTransfer(readMarkdown(data.text, data.options));
  } catch {
    // Out of stack, or any other failure: shown plain.
  }
  try {
    scope.postMessage(tree ? { id: data.id, tree } : { id: data.id, failed: true });
  } catch {
    // A tree that cannot be sent (too deep to copy): shown plain.
    scope.postMessage({ id: data.id, failed: true });
  }
};
