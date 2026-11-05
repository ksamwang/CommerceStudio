import { mkdtemp, mkdir, writeFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { expect, test, vi } from 'vitest';
import { prepareBrowserEvaluation } from '../apps/commerce/src/browser-skill-script.js';
import { browserActionSchema } from '../apps/commerce/src/browser-protocol.js';

test('Host loads the enabled skill function verbatim, isolates paths from IPC, and retains expression mode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'commerce-browser-script-'));
  const scripts = join(root, 'scripts');
  await mkdir(scripts);
  await writeFile(
    join(scripts, 'echo.js'),
    'async function echo(input) { return { verbatim: input }; }',
  );
  await writeFile(join(root, 'outside.js'), 'async function outside() { return 1; }');
  const get = vi.fn(async () => ({
    name: 'example',
    resourceBase: { kind: 'directory', path: root },
    invocation: { modelInvocable: true },
  })) as any;
  try {
    const args = await prepareBrowserEvaluation(
      { get },
      {
        tabId: 'visible-tab',
        skill: 'example',
        script: 'echo.js',
        inputJson: JSON.stringify({ text: "'` ${notCode}\n中文" }),
      },
      { cwd: root },
    );
    expect(get).toHaveBeenCalledWith('example', { cwd: root });
    const action = browserActionSchema.parse({ ...args, action: 'evaluate' });
    expect(action).not.toHaveProperty('skill');
    expect(action).not.toHaveProperty('script');
    expect(action.timeoutMs).toBe(15000);
    expect(await runInNewContext(`(${args.expression})`)).toEqual({
      verbatim: { text: "'` ${notCode}\n中文" },
    });
    await writeFile(
      join(scripts, 'echo.js'),
      'async function echo(input) { return { updated: input }; }',
    );
    const updated = await prepareBrowserEvaluation(
      { get },
      { tabId: 'visible-tab', skill: 'example', script: 'echo.js' },
      {},
    );
    expect(await runInNewContext(updated.expression)).toEqual({ updated: null });
    await expect(
      prepareBrowserEvaluation({ get }, { skill: 'example', script: '../outside.js' }, {}),
    ).rejects.toThrow('scripts');
    await expect(
      prepareBrowserEvaluation({ get }, { expression: '1', skill: 'example' }, {}),
    ).rejects.toThrow('二选一');
    const legacy = await prepareBrowserEvaluation(
      { get },
      { tabId: 'visible-tab', expression: '1+1', timeoutMs: 5000 },
      {},
    );
    expect(legacy).toEqual({ tabId: 'visible-tab', expression: '1+1', timeoutMs: 5000 });
  } finally {
    await unlink(join(scripts, 'echo.js'));
    await unlink(join(root, 'outside.js'));
    await rmdir(scripts);
    await rmdir(root);
  }
});

test('unavailable skills and malformed arguments fail before a browser request is produced', async () => {
  const disabled = { get: vi.fn(async () => ({ invocation: { modelInvocable: false } })) } as any;
  await expect(
    prepareBrowserEvaluation(disabled, { skill: 'disabled', script: 'query.js' }, {}),
  ).rejects.toThrow('未启用');
  await expect(prepareBrowserEvaluation(disabled, {}, {})).rejects.toThrow('expression');
});
