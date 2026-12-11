import { CODE_FRAGMENT } from '../shared/auth';
import { devWebPort } from './ports';

/**
 * The link that signs a browser in with a code: the built UI on the server's own address, or Vite's
 * (`npm run dev`, on the port it took: `devWebPort()`) when the UI is not built. A server listening on
 * every address is opened on this computer's.
 */
export function signInLink(code: string, at: { host: string; port: number; dev?: boolean }): string {
  if (at.dev) return `http://localhost:${devWebPort()}/#${CODE_FRAGMENT}${code}`;
  const host = ['0.0.0.0', '::', ''].includes(at.host) ? '127.0.0.1' : at.host.includes(':') ? `[${at.host}]` : at.host;
  return `http://${host}:${at.port}/#${CODE_FRAGMENT}${code}`;
}

/**
 * What `npm run login` prints (scripts/login.ts): the link to the built UI, or to Vite's when the UI is
 * not built; Vite's too when both could open it, which takes Vite installed (`devTools`): the Docker
 * image has no development tools, so `npm run dev` cannot run there; then the code alone.
 */
export function loginLines(code: string, at: { host: string; port: number; built: boolean; devTools: boolean }): string[] {
  const { host, port } = at;
  return [
    `Sign a browser in (once, within ten minutes): ${signInLink(code, { host, port, dev: !at.built })}`,
    ...(at.built && at.devTools ? [`With npm run dev: ${signInLink(code, { host, port, dev: true })}`] : []),
    `Or type the code on the sign-in page: ${code}`,
  ];
}
