import type { Context } from '@deepseek-ai/cordis';
import type { SkillViewOptions } from '@deepseek-ai/dsh-skill';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';

const requestSchema = z.object({
  expression: z.string().min(1).optional(),
  skill: z.string().min(1).optional(),
  script: z.string().min(1).optional(),
  inputJson: z.string().optional(),
});

/** Resolve resources in the Host; only source and JSON reach the browser guest. */
export async function prepareBrowserEvaluation(
  skills: Pick<Context['skills'], 'get'>,
  args: Record<string, unknown>,
  options: SkillViewOptions,
) {
  const request = requestSchema.parse(args);
  const { skill, script, inputJson, ...rest } = args;
  if (request.expression !== undefined) {
    if (skill !== undefined || script !== undefined || inputJson !== undefined)
      throw new Error('expression 与 skill/script/inputJson 两种执行方式须二选一。');
    return rest;
  }
  if (!request.skill || !request.script)
    throw new Error('请提供 expression，或 skill、script 与可选 inputJson。');
  if (isAbsolute(request.script)) throw new Error('script 须为该技能 scripts 目录内的相对路径。');
  const definition = await skills.get(request.skill, options);
  if (!definition?.invocation.modelInvocable) throw new Error('该技能不存在或未启用模型调用。');
  const directory =
    definition.resourceBase?.kind === 'directory'
      ? definition.resourceBase.path
      : definition.path
        ? dirname(definition.path)
        : undefined;
  if (!directory) throw new Error('该技能没有本地脚本目录。');
  const root = await realpath(resolve(directory, 'scripts'));
  const path = await realpath(resolve(root, request.script));
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error('script 须为该技能 scripts 目录内的文件。');
  const source = await readFile(path, { encoding: 'utf8', signal: options.signal });
  const input = JSON.parse(request.inputJson ?? 'null');
  return {
    ...rest,
    expression: `(${source}\n)(${JSON.stringify(input)})`,
    awaitPromise: true,
    returnByValue: true,
    timeoutMs: args.timeoutMs ?? 15000,
  };
}
