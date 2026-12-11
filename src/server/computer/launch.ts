import { cuaEnv, cuaRunner, type CuaRunner } from './cua';
import { directAddress, directRef, withComputerToken, type DirectComputer } from './direct';
import { StdioMcp, type StdioMcpOptions } from './mcp';
import { COMPUTER_MCP_PERMISSIONS, type ComputerDeps, type ComputerMcp } from './session';

/**
 * How the server starts `cua`, for its commands and for its MCP server (`cua mcp`): each process with an
 * environment of its own (`cuaEnv()`), and beside Harness Relay (`RELAY_COMPUTER`) with the computer's token in
 * it (`CUA_ENV_TOKEN`), read from its file each time one starts, never put in the server's own environment,
 * which agents' commands inherit, nor on a command line.
 */
export function cuaProcesses(o: {
  /** The `cua` to start (undefined: none usable). */
  bin: () => string | undefined;
  /** The computer beside Harness Relay, if any. */
  direct?: DirectComputer;
  /** Where `cua mcp` starts without a Cua home of its own. */
  tmp: () => string;
  env?: () => NodeJS.ProcessEnv;
  runner?: (bin: () => string | undefined, env: () => NodeJS.ProcessEnv) => CuaRunner;
  startStdio?: (o: StdioMcpOptions) => Promise<ComputerMcp>;
}): Pick<ComputerDeps, 'run' | 'startMcp' | 'direct'> {
  const env = () => withComputerToken((o.env ?? cuaEnv)(), o.direct);
  return {
    run: (o.runner ?? cuaRunner)(o.bin, env),
    startMcp: async (ref, onExit) => {
      const bin = o.bin();
      if (!bin) throw new Error('Cua is not installed');
      const e = env();
      return (o.startStdio ?? StdioMcp.start)({
        bin,
        args: ['mcp', '--sandbox', ref, '--permissions', COMPUTER_MCP_PERMISSIONS],
        env: e,
        cwd: e.CUA_HOME ?? o.tmp(),
        onExit,
      });
    },
    ...(o.direct ? { direct: { ref: directRef(o.direct), address: directAddress(o.direct) } } : {}),
  };
}
