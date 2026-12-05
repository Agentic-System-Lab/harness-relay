// The entry point of Harness Relay's share links (share-link/link.ts, which says what they do): a
// Cloudflare Worker at https://share.harnessrelay.app/, deployed by hand with wrangler
// (share-link/wrangler.toml). Only its handler is exported here: the Workers runtime takes each export of
// this module for an entry point.

import { handle } from './link';

export default {
  fetch(request: Request): Promise<Response> {
    return handle(request, (url, init) => fetch(url, init));
  },
};
