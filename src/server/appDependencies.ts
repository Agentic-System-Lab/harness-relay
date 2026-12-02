import type { AppDependency, AppDependencyView, PreviewDockerView } from '../shared/types';
import { browserInstallPlan } from './browser/install';
import { canInstallCua, cuaAvailable, cuaOutdated, findCua, installCua } from './computer/install';
import { InstallError, InstallJob, type CliInstaller } from './cliInstall';
import { HttpError } from './errors';
import { canInstallGithubCli, githubCliAvailable, installGithubCli } from './githubInstall';
import { t } from './i18n';
import { hasDockerCli, probePreviewDocker, type DockerStatus } from './previewDocker';
import { previewDockerInstallPlan } from './previewDockerInstall';
import type { LinuxPackages } from './sandboxSetup';

type Install = (job: InstallJob) => Promise<unknown>;

interface Dependency {
  available(): boolean;
  /** Harness Relay's own copy is older than the version it installs now: an install updates it (Settings' Update). */
  outdated?(): boolean;
  plan(): { install?: Install; command?: string; detail?: string };
}

/**
 * What an update holds, an install over Harness Relay's own copy while it may be in use (Cua's: its
 * computers, `ComputerService.installGuard()`): it may refuse to start, stops what runs the program before
 * the install, and lets it go once that ended. A first install, with no copy of its own there, has none.
 */
export interface InstallGuard {
  /** Why the update cannot start now (409), or undefined. */
  refuse(): string | undefined;
  /** Before the install, from its start on (synchronously until its first wait): what runs the program stops. */
  begin(job: InstallJob): Promise<void>;
  /** Once the install ended, however it did (`succeeded`), before what follows a success (`onInstalled()`). */
  end(succeeded: boolean): void;
}

/** One job per prerequisite, shared by all signed-in browsers. Viewing a row never starts an install. */
export class AppDependencies {
  private jobs = new Map<AppDependency | 'docker', InstallJob>();
  private stopping = false;
  /** What follows a prerequisite's install once it succeeded (Cua's: its desktop image downloaded). */
  private next = new Map<AppDependency, () => void>();
  /** What a prerequisite's update holds while it runs (`InstallGuard`). */
  private guards = new Map<AppDependency, InstallGuard>();

  constructor(
    private deps: Record<AppDependency, Dependency>,
    private docker?: Dependency & { probe(): Promise<DockerStatus> },
  ) {}

  async dockerView(): Promise<PreviewDockerView> {
    if (!this.docker) throw new HttpError(503, t().appInstallManual);
    const running = () => this.jobs.get('docker')?.state === 'running';
    const status = running() ? { state: 'missing' as const } : await this.docker.probe();
    const plan = status.state === 'missing' && !running() ? this.docker.plan() : {};
    return {
      ...status,
      detail: plan.detail ?? status.detail,
      available: status.state === 'ready',
      canInstall: Boolean(plan.install),
      command: plan.command,
      job: this.jobs.get('docker')?.view(),
    };
  }

  async installDocker(): Promise<PreviewDockerView> {
    if (this.stopping) throw new HttpError(503, t().shuttingDown);
    const dep = this.docker;
    if (!dep) throw new HttpError(503, t().appInstallManual);
    // Installation covers a missing CLI. A stopped engine, an inaccessible socket or a remote
    // context calls for host setup instead. Reserve the job synchronously before any async work.
    if (this.jobs.get('docker')?.state !== 'running' && !dep.available()) {
      const plan = dep.plan();
      if (!plan.install) throw new HttpError(400, plan.detail ?? t().appInstallManual);
      this.start('docker', dep, plan.install);
    }
    return this.dockerView();
  }

  /** Runs `then` each time `name`'s install succeeds (one for each prerequisite: the last one given). */
  onInstalled(name: AppDependency, then: () => void): void {
    this.next.set(name, then);
  }

  /** What `name`'s updates hold while they run (one for each prerequisite: the last one given). */
  guard(name: AppDependency, guard: InstallGuard): void {
    this.guards.set(name, guard);
  }

  view(name: AppDependency): AppDependencyView {
    const job = this.jobs.get(name);
    const running = job?.state === 'running';
    const available = !running && this.deps[name].available();
    const outdated = !running && Boolean(this.deps[name].outdated?.());
    const plan = running || (available && !outdated) ? {} : this.deps[name].plan();
    return { available, ...(outdated ? { outdated } : {}), canInstall: Boolean(plan.install), command: plan.command, job: job?.view() };
  }

  /** Installs it in the background, or over Harness Relay's own copy when that is outdated (Update). */
  install(name: AppDependency): AppDependencyView {
    if (this.stopping) throw new HttpError(503, t().shuttingDown);
    const dep = this.deps[name];
    if (this.jobs.get(name)?.state === 'running' || (dep.available() && !dep.outdated?.())) return this.view(name);
    const { install } = dep.plan();
    if (!install) throw new HttpError(400, t().appInstallManual);
    // Over Harness Relay's own copy: an update, which its guard holds.
    const guard = dep.outdated?.() ? this.guards.get(name) : undefined;
    const refused = guard?.refuse();
    if (refused) throw new HttpError(409, refused);
    this.start(name, dep, install, guard);
    return this.view(name);
  }

  private start(name: AppDependency | 'docker', dep: Dependency, install: Install, guard?: InstallGuard) {
    const job = new InstallJob();
    this.jobs.set(name, job);
    job.ended = this.run(job, dep, install, name === 'docker' ? undefined : name, guard);
  }

  private async run(job: InstallJob, dep: Dependency, install: Install, name?: AppDependency, guard?: InstallGuard) {
    try {
      let installed = false;
      try {
        // Without a guard the install starts at once, as the request that asked for it returns.
        if (guard) {
          await guard.begin(job);
          job.abort.signal.throwIfAborted();
        }
        await install(job);
        job.abort.signal.throwIfAborted();
        installed = dep.available() && !dep.outdated?.();
      } finally {
        guard?.end(installed);
      }
      if (!installed) throw new InstallError(() => t().appInstallMissing);
      job.finish('success');
      const then = name ? this.next.get(name) : undefined;
      if (then && !this.stopping)
        try {
          then();
        } catch (err) {
          // The install stands: what follows says its own failure where it is shown.
          console.error('[apps] after installing ' + name + ':', (err as Error).message);
        }
    } catch (err) {
      if (job.abort.signal.aborted) job.finish('cancelled', () => t().cliInstallCancelled);
      else job.finish('failed', err instanceof InstallError ? err.render : () => (err as Error).message);
    }
  }

  running() {
    return [...this.jobs.values()].filter((job) => job.state === 'running').length;
  }

  async shutdown() {
    this.stopping = true;
    for (const job of this.jobs.values()) if (job.state === 'running') job.abort.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.ended));
  }
}

export function commonAppDependencies(
  linux: LinuxPackages,
  browserAvailable: () => boolean,
  clis: Pick<CliInstaller, 'withWindowsUserPath'>,
) {
  return new AppDependencies(
    {
      github: { available: githubCliAvailable, plan: () => (canInstallGithubCli() ? { install: installGithubCli } : {}) },
      browser: { available: browserAvailable, plan: () => browserInstallPlan(linux) },
      // Cua, for the computer tools: its own release, into Harness Relay's folder, on its own; and over
      // Harness Relay's own copy when an older Harness Relay installed it (Settings' Update).
      cua: {
        available: cuaAvailable,
        outdated: () => cuaOutdated(findCua()),
        plan: () => (canInstallCua() ? { install: installCua } : {}),
      },
    },
    { available: hasDockerCli, probe: probePreviewDocker, plan: () => previewDockerInstallPlan(linux, {}, clis) },
  );
}
