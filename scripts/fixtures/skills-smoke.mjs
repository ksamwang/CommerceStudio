import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeTheme, nativeImage } from 'electron';

export async function checkSkills(
  window,
  request,
  { waitFor, screenshot, selectPaths, directory, opened },
) {
  const evaluate = async (source) => {
    try {
      return await window.webContents.executeJavaScript(source, true);
    } catch (error) {
      throw new Error(error.message + '\nSource: ' + source);
    }
  };
  const click = (label) =>
    evaluate(
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)})?.click()`,
    );
  const fill = async (label, value) => {
    window.focus();
    window.webContents.focus();
    await evaluate(
      `(()=>{const e=document.querySelector('[aria-label="${label}"]');e.focus();e.select();})()`,
    );
    await window.webContents.insertText(value);
  };
  const until = async (read, predicate, label) => {
    const end = Date.now() + 15000;
    while (true) {
      const value = await read();
      if (predicate(value)) return value;
      assert(Date.now() < end, label);
      await delay(100);
    }
  };
  const inspectDialog = async (suffix) => {
    await delay(250);
    const fits = () =>
      evaluate(
        `(()=>{const d=document.querySelector('[role=dialog]');const r=d.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && d.scrollWidth<=d.clientWidth+1;})()`,
      );
    assert(await fits(), 'Skill dialog fits the desktop window');
    await screenshot(suffix);
    const [width, height] = window.getSize();
    window.setSize(1000, 680);
    await delay(150);
    assert(await fits(), 'Skill dialog fits the minimum desktop size');
    await screenshot(suffix + '-compact');
    window.setSize(width, height);
    const background = await evaluate(
      'getComputedStyle(document.querySelector("[role=dialog]")).backgroundColor',
    );
    nativeTheme.themeSource = 'dark';
    await waitFor(
      `getComputedStyle(document.querySelector('[role=dialog]')).backgroundColor !== ${JSON.stringify(background)}`,
      'Dialog follows dark theme',
    );
    await screenshot(suffix + '-dark');
    nativeTheme.themeSource = 'light';
  };
  const {
    connected: [sessionId],
  } = await request('status');
  assert(sessionId);
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='技能').click()`,
  );
  await waitFor('Boolean(document.querySelector(".commerce-skills"))', 'Dedicated Skills page');
  await click('新建技能');
  await waitFor(
    'Boolean(document.querySelector("input[aria-label=技能名称]"))',
    'Create skill dialog',
  );
  await inspectDialog('-skill-create-dialog');
  await fill('技能名称', 'smoke-managed');
  await fill('技能说明', 'Review products with a verified result');
  await fill('技能指令', '# Review\n\nVerify product facts and return a draft.');
  await click('创建技能');
  await waitFor(
    'document.querySelector(".commerce-skill-detail h2")?.textContent === "smoke-managed"',
    'Skill created',
  ).catch(async (error) => {
    await screenshot('-skills-failed');
    throw new Error(
      error.message + '\n' + (await evaluate('document.body.innerText.slice(-6000)')),
    );
  });
  await waitFor('!document.querySelector("[role=dialog]")', 'Creation settled');
  const tool = await request('tool', { sessionId, name: 'skill', args: { name: 'smoke-managed' } });
  assert.equal(tool.isError, false, JSON.stringify(tool));
  assert(JSON.stringify(tool).includes('Verify product facts'), JSON.stringify(tool));
  const catalog = await request('skill-catalog');
  const created = catalog.items.find((item) => item.name === 'smoke-managed');
  assert(created.effective && created.editable);
  const iconFile = join(directory, 'chosen-skill-icon.png');
  await writeFile(
    iconFile,
    nativeImage
      .createFromBitmap(Buffer.from([190, 95, 35, 255]), { width: 1, height: 1 })
      .resize({ width: 64, height: 64 })
      .toPNG(),
  );
  await evaluate('document.querySelector("button[aria-label=设置技能图标]").click()');
  await waitFor('Boolean(document.querySelector("[role=dialog]"))', 'Skill artwork dialog');
  await inspectDialog('-skill-icon-dialog');
  selectPaths([iconFile]);
  await click('选择本地图标');
  await waitFor(
    'document.querySelector("[role=dialog]").textContent.includes("自定义图标") && document.querySelector("[role=dialog] img")?.complete',
    'Native icon selection and preview',
  );
  await screenshot('-skill-icon-custom');
  const iconCatalog = (await request('skill-catalog')).items.find((item) => item.id === created.id);
  assert(iconCatalog.icon.custom);
  assert(
    (await readFile(join(created.path, '..', iconCatalog.icon.path))).length > 0,
    'Image stored with skill',
  );
  await click('恢复默认');
  await waitFor(
    'document.querySelector("[role=dialog]").textContent.includes("默认图标") && !document.querySelector("[role=dialog] img")',
    'Default icon restored',
  );
  await click('完成');
  await waitFor('!document.querySelector("[role=dialog]")', 'Artwork dialog dismissed');
  await click('← 返回技能列表');
  await waitFor(
    'Boolean(document.querySelector(".commerce-skills-grid .commerce-skill-row"))',
    'Skill cards',
  );
  await screenshot('-skills');
  nativeTheme.themeSource = 'dark';
  await delay(120);
  await screenshot('-skills-dark');
  nativeTheme.themeSource = 'light';
  await evaluate(
    `[...document.querySelectorAll('.commerce-skill-row')].find(row=>row.textContent.includes('smoke-managed')).click()`,
  );
  await waitFor(
    'document.querySelector(".commerce-skill-detail h2")?.textContent === "smoke-managed"',
    'Open skill card',
  );
  await click('编辑技能');
  await fill(
    '技能文件内容',
    '---\nname: smoke-managed\ndescription: Updated review\ndisable-model-invocation: true\nuser-invocable: true\n---\n\n# Updated review\nUse the updated instructions.\n',
  );
  // Navigating away must preserve an unsaved editor, including its conflict revision.
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='工作台').click()`,
  );
  await waitFor('Boolean(document.querySelector(".commerce-workbench"))', 'Leave skill editor');
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='技能').click()`,
  );
  await waitFor(
    'document.querySelector("textarea[aria-label=技能文件内容]")?.value.includes("Use the updated instructions.") && !document.querySelector("textarea[aria-label=技能文件内容]").readOnly',
    'Unsaved skill editor restored',
  );
  await click('保存修改');
  await waitFor(
    'document.querySelector(".commerce-skill-detail").textContent.includes("Updated review")',
    'Skill edited',
  );
  await waitFor(
    'document.querySelector(".commerce-skill-detail").textContent.includes("仅手动调用")',
    'Manual-only policy displayed',
  );
  await evaluate('document.querySelector("button[aria-label=启用技能]").click()');
  await waitFor(
    'document.querySelector("button[aria-label=启用技能]")?.getAttribute("aria-checked")==="false"',
    'Disabled state',
  );
  const blocked = await request('tool', {
    sessionId,
    name: 'skill',
    args: { name: 'smoke-managed' },
  });
  assert.equal(blocked.isError, true, 'Disabled skill cannot be loaded by Agent');
  await evaluate('document.querySelector("button[aria-label=启用技能]").click()');
  await waitFor(
    'document.querySelector(".commerce-skill-detail").textContent.includes("仅手动调用")',
    'Original invocation policy restored',
  );
  await click('打开目录');
  await until(
    async () => opened(),
    (value) => value?.toLowerCase().endsWith('smoke-managed'),
    'Native directory open',
  );
  // A new native skill is immediately available in the already-open session's slash menu.
  const source = join(directory, 'import-skill');
  await mkdir(join(source, 'scripts'), { recursive: true });
  await writeFile(
    join(source, 'SKILL.md'),
    '---\nname: smoke-imported\ndescription: Imported test\n---\n\n# Imported task\nUse scripts/run.py.',
  );
  await writeFile(join(source, 'scripts', 'run.py'), 'print("fixture")');
  selectPaths([source]);
  await click('导入技能');
  await waitFor('Boolean(document.querySelector("[role=dialog]"))', 'Import dialog');
  await inspectDialog('-skill-import-dialog');
  await click('选择技能目录');
  await waitFor(
    'document.querySelector(".commerce-skill-detail h2")?.textContent === "smoke-imported"',
    'Native folder import',
  );
  await click('资源 (2)');
  await waitFor(
    'document.querySelector(".commerce-skill-resources")?.textContent.includes("scripts/run.py")',
    'Imported resource bundle',
  );
  const imported = (await request('skill-catalog')).items.find(
    (item) => item.name === 'smoke-imported',
  );
  assert.equal(
    await readFile(join(imported.path, '..', 'scripts', 'run.py'), 'utf8'),
    'print("fixture")',
  );
  const goConversation = async () => {
    await evaluate(
      `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='工作台').click()`,
    );
    await waitFor('Boolean(document.querySelector(".commerce-assistant button"))', 'Workbench');
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await waitFor('Boolean(document.querySelector("[contenteditable=true]"))', 'Conversation');
  };
  const clearComposer = async () => {
    window.focus();
    window.webContents.focus();
    await evaluate(`document.querySelector('[contenteditable=true]').focus()`);
    for (const input of [
      { type: 'keyDown', keyCode: 'Escape' },
      { type: 'keyUp', keyCode: 'Escape' },
      { type: 'keyDown', keyCode: 'A', modifiers: ['control'] },
      { type: 'keyUp', keyCode: 'A', modifiers: ['control'] },
      { type: 'keyDown', keyCode: 'Backspace' },
      { type: 'keyUp', keyCode: 'Backspace' },
    ])
      window.webContents.sendInputEvent(input);
    await waitFor(
      '!document.querySelector("[contenteditable=true]").textContent.trim()',
      'Composer cleared after skill-menu check',
    );
  };
  const slash = async () => {
    await clearComposer();
    await window.webContents.insertText('/smoke-imported');
  };
  await goConversation();
  await delay(600);
  await slash();
  await waitFor(
    '[...document.querySelectorAll("[role=option]")].some(row=>row.textContent.includes("smoke-imported"))',
    'Native slash catalog refreshes after import',
  );
  await clearComposer();
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='技能').click()`,
  );
  await waitFor('Boolean(document.querySelector(".commerce-skills"))', 'Skills reopened');
  await click('← 返回技能列表');
  await waitFor(
    '[...document.querySelectorAll(".commerce-skill-row")].some(row=>row.textContent.includes("smoke-imported"))',
    'Skills catalog after navigation',
  );
  await evaluate(
    `[...document.querySelectorAll('.commerce-skill-row')].find(row=>row.textContent.includes('smoke-imported')).click()`,
  );
  await waitFor(
    'document.querySelector(".commerce-skill-detail h2")?.textContent === "smoke-imported"',
    'Imported skill selected',
  );
  await click('卸载');
  await waitFor('Boolean(document.querySelector("[role=dialog]"))', 'Uninstall dialog');
  await click('卸载技能');
  await waitFor(
    'Boolean(document.querySelector(".commerce-skills-grid")) && ![...document.querySelectorAll(".commerce-skill-row")].some(row=>row.textContent.includes("smoke-imported"))',
    'Skill uninstalled',
  );
  await goConversation();
  await delay(600);
  await slash();
  await delay(300);
  assert.equal(
    await evaluate(
      '[...document.querySelectorAll("[role=option]")].some(row=>row.textContent.includes("smoke-imported"))',
    ),
    false,
    'Uninstalled skill is absent from native slash catalog',
  );
  await clearComposer();
  // Workspace overrides are visible and take effect only for that workspace.
  const appCatalog = await request('skill-catalog');
  const workspaceId = appCatalog.workspaces[0].id;
  assert(workspaceId);
  await request('skill-mutate', {
    value: {
      action: 'create',
      workspaceId,
      name: 'smoke-managed',
      raw: '---\nname: smoke-managed\ndescription: Workspace override\n---\n\nUse workspace-specific instructions.',
    },
  });
  const scoped = await request('skill-catalog', { workspaceId });
  const overrides = scoped.items.filter((item) => item.name === 'smoke-managed');
  assert.equal(overrides.length, 2);
  assert(
    overrides.find((item) => item.scope === 'workspace')?.effective,
    JSON.stringify(overrides),
  );
  assert.equal(overrides.find((item) => item.scope === 'application')?.effective, false);
  assert.equal(
    (await request('skill-catalog')).items.find((item) => item.name === 'smoke-managed')
      .description,
    'Updated review',
  );
  const scopedTool = await request('tool', {
    sessionId,
    name: 'skill',
    args: { name: 'smoke-managed' },
  });
  assert.equal(scopedTool.isError, false, JSON.stringify(scopedTool));
  assert(JSON.stringify(scopedTool).includes('workspace-specific'));
  await evaluate(
    `[...document.querySelectorAll('nav button')].find(b=>b.textContent.trim()==='技能').click()`,
  );
  await waitFor(
    'Boolean(document.querySelector("select[aria-label=技能适用范围]"))',
    'Skill scope picker',
  );
  await waitFor(
    `[...document.querySelectorAll('select[aria-label=技能适用范围] option')].some(o=>o.value===${JSON.stringify(workspaceId)})`,
    'Workspace scope available',
  );
  await evaluate(
    `(()=>{const s=document.querySelector('select[aria-label=技能适用范围]');s.value=${JSON.stringify(workspaceId)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  await waitFor(
    'document.querySelector(".commerce-skills-list").textContent.includes("被同名技能覆盖")',
    'Workspace override shown in UI',
  );
  const broken = join(process.env.COMMERCE_HARNESS_HOME, 'skills', 'broken', 'SKILL.md');
  await mkdir(join(broken, '..'), { recursive: true });
  await writeFile(broken, 'invalid frontmatter');
  await waitFor(
    '[...document.querySelectorAll(".commerce-skill-row")].some(row=>row.textContent.includes("broken") && row.textContent.includes("格式错误"))',
    'Invalid external skill detected without refresh',
  );
  await evaluate(
    `[...document.querySelectorAll('.commerce-skill-row')].find(row=>row.textContent.includes('broken')).click()`,
  );
  await waitFor(
    'document.querySelector(".commerce-skill-detail h2")?.textContent === "broken"',
    'Invalid skill details',
  );
  await click('编辑技能');
  await fill(
    '技能文件内容',
    '---\nname: broken\ndescription: Repaired skill\n---\n\nReturn the repaired result.',
  );
  await click('保存修改');
  await waitFor(
    'document.querySelector(".commerce-skill-detail-heading p")?.textContent === "Repaired skill"',
    'Invalid skill repaired',
  );
  const repaired = await request('tool', { sessionId, name: 'skill', args: { name: 'broken' } });
  assert.equal(repaired.isError, false, JSON.stringify(repaired));
  await goConversation();
  return {
    skillsSidebar: true,
    skillCreateEdit: true,
    skillNativeImport: true,
    skillResourcePreservation: true,
    skillAgentInvocation: true,
    skillInvocationPolicy: true,
    skillNativeSlashInvalidation: true,
    skillUninstall: true,
    skillTheme: true,
    skillWorkspaceOverrides: true,
    skillInvalidFileRepair: true,
  };
}
