// Real Electron integration test; native dialogs are stubbed only in this fixture.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, dialog, shell } from 'electron';

let status;
let failure;
let reveal;
let opened;
let selectedPaths = [];
dialog.showOpenDialog = async () => ({
  canceled: selectedPaths.length === 0,
  filePaths: selectedPaths,
});
shell.showItemInFolder = (path) => {
  reveal = path;
};
shell.openPath = async (path) => {
  opened = path;
  return '';
};
app.on('quit', () => {
  try {
    if (failure) throw failure;
    assert(status);
    assert.throws(() => process.kill(status.hostPid, 0), 'Harness must exit with the window.');
    assert.throws(() => process.kill(status.corePid, 0), 'Rust must exit with the window.');
    console.log('DESKTOP_SMOKE_RESULT=' + JSON.stringify({ result: 'passed', ...status }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});

void import('../../apps/desktop/dist/main.js')
  .then(({ desktopReady }) => desktopReady)
  .then(async (runtime) => {
    assert(runtime);
    const { window } = runtime;
    const web = window.webContents;
    const evaluate = (source) => web.executeJavaScript(source);
    const deadline = Date.now() + 20_000;
    while (!(await evaluate('Boolean(document.querySelector(".commerce-dot.ready"))'))) {
      assert(Date.now() < deadline, 'Workbench must display the Rust health response.');
      await delay(100);
    }
    // Dismiss upstream first-run notices in the disposable test profile.
    for (let attempt = 0; attempt < 3; attempt++) {
      const dismissed = await evaluate(`(() => {
        const dialog = document.querySelector('[role=dialog]');
        const button = dialog?.querySelector('button[aria-label="关闭"]')
          ?? [...(dialog?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === '继续');
        button?.click();
        return Boolean(button);
      })()`);
      if (!dismissed) break;
      await delay(150);
    }
    assert.equal(await evaluate('typeof require'), 'undefined');
    assert.equal(await evaluate('window.commerceDesktop.version'), 1);
    assert(web.getLastWebPreferences().sandbox);
    assert(web.getLastWebPreferences().contextIsolation);
    assert.equal(await evaluate('window.commerceDesktop.chooseDirectory()'), null);
    const directory = process.env.COMMERCE_SMOKE_DIRECTORY;
    selectedPaths = [directory];
    const selection = await evaluate('window.commerceDesktop.chooseDirectory()');
    assert.equal(selection.path.toLowerCase(), directory.toLowerCase());
    assert.equal(selection.kind, 'directory');
    await evaluate(`window.commerceDesktop.reveal(${JSON.stringify(selection.id)})`);
    assert.equal(reveal, selection.path);
    await evaluate(`window.commerceDesktop.openDirectory(${JSON.stringify(selection.id)})`);
    assert.equal(opened, selection.path);
    assert.equal(await evaluate('window.__DSH_DIRECTORY_PICKER__.pick()'), selection.path);
    assert.equal(
      await evaluate('window.commerceDesktop.reveal("unselected").then(() => false, () => true)'),
      true,
    );
    selectedPaths = [join(directory, 'sample.txt')];
    const file = await evaluate('window.commerceDesktop.chooseFile()');
    assert.equal(file.kind, 'file');
    assert.equal(
      await evaluate(
        `window.commerceDesktop.openDirectory(${JSON.stringify(file.id)}).then(() => false, () => true)`,
      ),
      true,
    );
    // Verify both navigation directions, keeping the upstream conversation intact.
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await delay(100);
    assert.equal(await evaluate('Boolean(document.querySelector(".commerce-workbench"))'), false);
    await evaluate(
      '[...document.querySelectorAll("nav button")].find(b=>b.getAttribute("aria-label")==="工作台" || b.textContent.includes("工作台"))?.click()',
    );
    await delay(100);
    assert.equal(await evaluate('Boolean(document.querySelector(".commerce-workbench"))'), true);
    if (process.env.COMMERCE_SMOKE_SCREENSHOT) {
      await delay(100);
      await writeFile(process.env.COMMERCE_SMOKE_SCREENSHOT, (await web.capturePage()).toPNG());
    }
    status = {
      hostPid: runtime.hostPid,
      corePid: runtime.corePid,
      rendererToRust: true,
      nativeFileBridge: true,
      workspaceNativePicker: true,
      windowLifecycle: true,
      isolatedRenderer: true,
      modelCalls: 0,
    };
    window.close();
  })
  .catch((error) => {
    failure = error;
    console.error(error);
    app.quit();
  });
