// Used only in a temporary copy of the built app; no test hooks ship in the product.
import assert from 'node:assert/strict';
import { app, dialog } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

app.setPath('appData', process.env.COMMERCE_PACKAGE_TEST_APPDATA);
dialog.showErrorBox = (title, message) => console.error(`${title}: ${message}`);
app.on('browser-window-created', (_event, window) => {
  window.webContents.on('did-finish-load', () => console.log('[package-check] Renderer loaded.'));
  window.webContents.on('console-message', (_event, details) => {
    if (details.level === 'error') console.error('[renderer]', details.message);
  });
});
let runtime;
let failure;
app.on('quit', () => {
  if (failure) {
    console.error(failure);
    process.exitCode = 1;
    return;
  }
  try {
    assert(runtime);
    assert.throws(() => process.kill(runtime.hostPid, 0));
    assert.throws(() => process.kill(runtime.corePid, 0));
    console.log(
      'PACKAGE_SMOKE_RESULT=' +
        JSON.stringify({
          packaged: true,
          renderer: true,
          rust: true,
          skills: true,
          modelSettings: true,
          cleanShutdown: true,
        }),
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});
void (async () => {
  const home = join(app.getPath('appData'), 'CommerceStudio');
  const skill = join(home, 'skills/package-smoke');
  await mkdir(join(skill, 'assets'), { recursive: true });
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: package-smoke\ndescription: Packaged skill resource verification\n---\n\nUse local resources.\n',
  );
  await writeFile(
    join(skill, 'assets/icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#3567ba"/></svg>',
  );
  runtime = await (
    await import(pathToFileURL(join(process.resourcesPath, 'application/dist/main.js')).href)
  ).desktopReady;
  assert(runtime);
  assert(app.isPackaged, 'Exercise the installed code path');
  assert.equal(app.getPath('userData'), join(home, 'electron'));
  const { window } = runtime;
  const web = window.webContents;
  const evaluate = (source) => web.executeJavaScript(source);
  const waitFor = async (source) => {
    const end = Date.now() + 25000;
    while (!(await evaluate(source))) {
      if (Date.now() >= end) {
        await writeFile(
          join(process.env.COMMERCE_PACKAGE_TEST_RESULTS, 'windows-package-failure.png'),
          (await web.capturePage()).toPNG(),
        );
        assert.fail(source + '\n' + (await evaluate('document.body.innerText')));
      }
      await delay(100);
    }
  };
  await waitFor('Boolean(document.querySelector(".commerce-dot.ready"))');
  await waitFor('Boolean(document.querySelector(".commerce-brand-name"))');
  assert.equal(
    await evaluate('document.querySelector(".commerce-brand-name").textContent'),
    'CommerceStudio',
  );
  const workspaces = JSON.parse(await readFile(join(home, 'storages/workspace.json'), 'utf8'));
  assert.equal(
    workspaces.tables.workspaces[workspaces.global.defaultWorkspaceId].path,
    join(process.env.COMMERCE_DOCUMENTS_DIR, 'CommerceStudio/default-workspace'),
  );
  await evaluate('document.querySelector(".commerce-assistant button").click()');
  // Harness's first-use screen may require choosing a workspace before creating a session.
  await waitFor(
    'Boolean(document.querySelector("[contenteditable=true], button[aria-label=选择工作区]"))',
  );
  if (!(await evaluate('Boolean(document.querySelector("[contenteditable=true]"))'))) {
    await evaluate('document.querySelector("button[aria-label=选择工作区]").click()');
    const defaultWorkspace = `[...document.querySelectorAll('[role^=menuitem]')].find(item=>item.textContent.includes('默认工作区'))`;
    await waitFor(`Boolean(${defaultWorkspace})`);
    await evaluate(`${defaultWorkspace}.click()`);
  }
  await waitFor('Boolean(document.querySelector("[contenteditable=true]"))');
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='技能').click()`,
  );
  await waitFor(
    `Boolean([...document.querySelectorAll('.commerce-skill-row')].find(b=>b.textContent.includes('package-smoke'))?.querySelector('img')?.naturalWidth)`,
  );
  await writeFile(
    join(process.env.COMMERCE_PACKAGE_TEST_RESULTS, 'windows-package-skills.png'),
    (await web.capturePage()).toPNG(),
  );
  await evaluate('document.querySelector("button[aria-label=设置]").click()');
  await waitFor('Boolean(document.querySelector("[role=dialog]"))');
  await evaluate(
    `[...document.querySelectorAll('[role=dialog] nav button')].find(b=>b.textContent.trim()==='模型').click()`,
  );
  await waitFor('Boolean(document.querySelector("[role=dialog] input[type=password]"))');
  await writeFile(
    join(process.env.COMMERCE_PACKAGE_TEST_RESULTS, 'windows-package-models.png'),
    (await web.capturePage()).toPNG(),
  );
  window.close();
})().catch((error) => {
  failure = error;
  console.error(error);
  if (runtime?.window) runtime.window.close();
  else {
    app.exit(1);
  }
});
