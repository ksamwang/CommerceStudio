import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService, type RemoteStream } from '@deepseek-ai/dsh-typert-protocol';
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem';
import { isSkillName } from '@deepseek-ai/dsh-skill';
import { WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import type { SkillFile, SkillIcon } from '@commerce/contracts';
import type {} from '@commerce/harness-integration/framework';
import {
  skillMutationSchema,
  type SkillView,
  type SkillItem,
  type SkillCatalog,
  type SkillDetail,
  type SkillMutation,
} from './skill-remote.js';

const normalized = (path: string) =>
  resolve(path)
    .replace(/^\\\\\?\\/, '')
    .toLowerCase();
const identity = (path: string) => createHash('sha256').update(normalized(path)).digest('hex');
const iconValue = (icon: SkillIcon | null | undefined) =>
  icon ? { ...icon, error: icon.error ?? null } : null;
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
declare module '@deepseek-ai/cordis' {
  interface Context {
    commerceSkills: SkillController;
  }
}

export class SkillController extends TypertRemoteService {
  private readonly home = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'));
  private readonly appRoot = join(this.home, 'skills');
  private invalidate = () => {};
  private revision = 0;
  constructor(ctx: Context) {
    super(ctx, 'commerceSkills');
    ctx.on('skills/change', () => {
      this.revision++;
    });
    // A first-party filesystem contribution gives mutations synchronous public
    // registry invalidation while retaining upstream discovery and invocation.
    let provider: FileSystemSkillProvider;
    ctx.skills.registerProvider((control) => {
      this.invalidate = control.invalidate;
      provider = new FileSystemSkillProvider(ctx, control, {
        providerName: 'commerce-managed-skills',
        includeDefaultRoots: true,
        dshHome: this.home,
        agentsHome: process.env.DSH_AGENTS_HOME ?? join(homedir(), '.agents'),
      });
      return provider;
    });
    ctx.effect(() => () => provider.dispose());
  }
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): RemoteStream<number> {
    let previous = -1;
    while (!signal.aborted) {
      const pending = Promise.withResolvers<void>();
      const wake = () => pending.resolve();
      const dispose = this.ctx.on('skills/change', wake);
      signal.addEventListener('abort', wake, { once: true });
      try {
        if (previous === this.revision) await pending.promise;
        if (signal.aborted) return;
        previous = this.revision;
        yield previous;
      } finally {
        dispose();
        signal.removeEventListener('abort', wake);
      }
    }
  }
  private roots(view: SkillView) {
    const roots: { path: string; source: string; scope: 'application' | 'workspace' }[] = [
      { path: this.appRoot, source: '应用技能', scope: 'application' },
      {
        path: join(process.env.DSH_AGENTS_HOME ?? join(homedir(), '.agents'), 'skills'),
        source: '用户技能',
        scope: 'application' as const,
      },
    ];
    let cwd: string | undefined;
    if (view.workspaceId) {
      const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(view.workspaceId));
      if (!workspace) throw new Error('工作区不存在，请重新选择。');
      cwd = workspace.path;
      let project = cwd;
      for (let current = cwd; ; current = dirname(current)) {
        if (existsSync(join(current, '.git'))) {
          project = current;
          break;
        }
        if (dirname(current) === current) break;
      }
      roots.unshift(
        { path: join(project, '.dsh', 'skills'), source: '工作区技能', scope: 'workspace' },
        { path: join(project, '.agents', 'skills'), source: '工作区共享技能', scope: 'workspace' },
      );
    }
    return { roots, cwd };
  }
  private async collect(view: SkillView) {
    const { roots, cwd } = this.roots(view);
    const [files, snapshot] = await Promise.all([
      this.ctx.commerceCore.request('skill.scan', { roots: roots.map((r) => r.path) }),
      this.ctx.skills.snapshot({ cwd }),
    ]);
    const items = new Map<string, SkillItem>();
    const winners = new Map(snapshot.skills.map((skill) => [skill.name, skill]));
    const fromFile = (file: SkillFile): SkillItem => {
      const root = roots.find((root) => inside(root.path, file.path));
      const winner = winners.get(file.name);
      return {
        id: identity(file.path),
        name: file.name,
        description: file.description,
        revision: file.revision,
        source: root?.source ?? '本地技能',
        scope: root?.scope ?? 'external',
        provider: winner?.provider ?? 'filesystem',
        path: file.path,
        editable: Boolean(root),
        effective: Boolean(winner?.path && normalized(winner.path) === normalized(file.path)),
        modelInvocable: file.modelInvocable,
        userInvocable: file.userInvocable,
        error: file.error ?? null,
        icon: iconValue(file.icon),
      };
    };
    for (const file of files) {
      const item = fromFile(file);
      items.set(item.id, item);
    }
    for (const skill of snapshot.skills) {
      const id = identity(skill.path ?? `${skill.provider}:${skill.name}`);
      if (items.has(id)) continue;
      items.set(id, {
        id,
        name: skill.name,
        description: skill.description,
        revision: '',
        source: skill.source,
        scope: 'external',
        provider: skill.provider,
        path: skill.path ?? null,
        editable: false,
        effective: true,
        modelInvocable: skill.invocation.modelInvocable,
        userInvocable: skill.invocation.userInvocable,
        error: null,
        icon: iconValue(
          skill.path
            ? await this.ctx.commerceCore.request('skill.iconInfo', { path: skill.path })
            : null,
        ),
      });
    }
    return {
      items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)),
      incomplete: !snapshot.complete,
      workspaces: this.ctx.workspaceRegistry.list().map((w) => ({ id: w.id, title: w.title })),
    };
  }
  @Remote
  async catalog(request: SkillView): Promise<SkillCatalog> {
    return this.collect(request);
  }
  private async target(view: SkillView & { id: string }, writable = false) {
    const item = (await this.collect(view)).items.find((item) => item.id === view.id);
    if (!item) throw new Error('技能不存在或已变更，请刷新列表。');
    if (writable && (!item.editable || !item.path))
      throw new Error('此技能由插件或其它来源管理，请进入插件管理。');
    return item;
  }
  @Remote
  async icon(request: SkillView & { id: string }) {
    const item = await this.target(request);
    const image = item.path
      ? await this.ctx.commerceCore.request('skill.iconRead', { path: item.path })
      : null;
    return { dataUrl: image?.dataUrl ?? null, error: image?.error ?? null };
  }
  @Remote
  async detail(request: SkillView & { id: string }): Promise<SkillDetail> {
    const view = request;
    const item = await this.target(view);
    if (item.path) {
      try {
        const doc = await this.ctx.commerceCore.request('skill.read', { path: item.path });
        return {
          item: {
            ...item,
            revision: doc.entry.revision,
            error: doc.entry.error ?? null,
            icon: iconValue(doc.entry.icon),
          },
          raw: doc.raw,
          resources: doc.resources,
        };
      } catch (error) {
        if (item.editable) throw error;
        // Some plugin providers expose virtual paths; load those through Harness.
      }
    }
    const skill = await this.ctx.skills.get(item.name, { cwd: this.roots(view).cwd });
    if (!skill) throw new Error('技能暂时不可读取，请刷新后重试。');
    return { item, raw: skill.content, resources: [] };
  }
  @Remote
  async mutate(request: SkillMutation): Promise<{ id: string | null }> {
    request = skillMutationSchema.parse(request);
    let path: string;
    if (request.action === 'create') {
      if (!isSkillName(request.name)) throw new Error('技能名称须使用小写英文字母、数字和连字符。');
      path = join(this.destination(request), request.name, 'SKILL.md');
      await this.ctx.commerceCore.request('skill.write', {
        path,
        raw: request.raw,
        revision: null,
      });
    } else {
      const item = await this.target(request, true);
      path = item.path!;
      if (request.action === 'save')
        await this.ctx.commerceCore.request('skill.write', {
          path,
          raw: request.raw,
          revision: request.revision,
        });
      else if (request.action === 'toggle')
        await this.ctx.commerceCore.request('skill.toggle', {
          path,
          revision: request.revision,
          enabled: request.enabled,
        });
      else if (request.action === 'icon-reset')
        await this.ctx.commerceCore.request('skill.iconSet', {
          path,
          source: null,
          revision: request.revision,
          iconRevision: request.iconRevision,
        });
      else
        await this.ctx.commerceCore.request('skill.remove', {
          path,
          revision: request.revision,
          enabled: null,
        });
    }
    this.invalidate();
    return { id: request.action === 'remove' ? null : identity(path) };
  }
  private destination(view: SkillView) {
    return view.workspaceId ? this.roots(view).roots[0]!.path : this.appRoot;
  }
  // Called only over the parent Electron IPC after a native picker, never with
  // a renderer-supplied source path. Public remotes accept opaque skill IDs.
  async importSelected(view: SkillView, source: string) {
    const doc = await this.ctx.commerceCore.request('skill.import', {
      source,
      root: this.destination(view),
    });
    this.invalidate();
    return { id: identity(doc.entry.path) };
  }
  async selectIcon(
    view: SkillView & { id: string; revision: string; iconRevision: string | null },
    source: string,
  ) {
    const item = await this.target(view, true);
    await this.ctx.commerceCore.request('skill.iconSet', {
      path: item.path!,
      source,
      revision: view.revision,
      iconRevision: view.iconRevision,
    });
    this.invalidate();
    return { id: item.id };
  }
  async directory(view: SkillView & { id: string }) {
    const item = await this.target(view);
    if (!item.path || !item.editable) throw new Error('此技能没有可管理的本地目录。');
    return dirname(item.path);
  }
}
