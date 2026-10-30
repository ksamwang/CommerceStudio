import type { CommerceProtocol } from '@commerce/contracts';
export async function rpc<M extends keyof CommerceProtocol>(
  method: M,
  params: CommerceProtocol[M]['params'],
): Promise<CommerceProtocol[M]['result']> {
  const response = await fetch('/api/commerce', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-commerce-client': 'workbench' },
    body: JSON.stringify({ method, params }),
  });
  const body = (await response.json()) as {
    result?: CommerceProtocol[M]['result'];
    error?: { message: string };
  };
  if (!response.ok || body.error) throw new Error(body.error?.message ?? '请求失败，请稍后重试。');
  return body.result!;
}
