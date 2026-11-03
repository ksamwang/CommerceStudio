import { z } from 'zod';

const id = z.string().min(1).max(200);
const page = {
  offset: z.number().int().min(0).max(100000).default(0),
  limit: z.number().int().min(1).max(100).default(50),
};
const tab = { tabId: id };
const value = z.string().max(20000);
export const browserDevtoolsSchemas = [
  z.object({ action: z.literal('capabilities'), ...tab }).strict(),
  z
    .object({
      action: z.literal('evaluate'),
      ...tab,
      expression: z.string().min(1).max(1000000),
      awaitPromise: z.boolean().default(true),
      returnByValue: z.boolean().default(true),
      userGesture: z.boolean().default(true),
      contextId: z.number().int().min(1).optional(),
      sessionId: id.optional(),
      timeoutMs: z.number().int().min(100).max(15000).default(10000),
    })
    .strict(),
  z
    .object({
      action: z.literal('cdp'),
      ...tab,
      op: z.enum(['send', 'events', 'result', 'clear']),
      method: z.string().min(1).max(200).optional(),
      paramsJson: z.string().max(1000000).default('{}'),
      sessionId: id.optional(),
      resultId: id.optional(),
      after: z.number().int().min(0).default(0),
      offset: z.number().int().min(0).max(16000000).default(0),
      limit: z.number().int().min(1).max(40000).default(12000),
      timeoutMs: z.number().int().min(100).max(15000).default(10000),
    })
    .strict(),
  z
    .object({
      action: z.literal('network'),
      ...tab,
      op: z.enum(['start', 'stop', 'list', 'detail', 'clear', 'configure']),
      requestId: id.optional(),
      filter: z.string().max(1000).optional(),
      body: z.enum(['none', 'request', 'response']).default('none'),
      bodyOffset: z.number().int().min(0).max(1000000).default(0),
      bodyLimit: z.number().int().min(1).max(40000).default(12000),
      revealValues: z.boolean().default(false),
      cacheDisabled: z.boolean().optional(),
      bypassServiceWorker: z.boolean().optional(),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('console'),
      ...tab,
      op: z.enum(['list', 'clear']),
      level: z.enum(['all', 'error', 'warning', 'log', 'info', 'debug']).default('all'),
      filter: z.string().max(1000).optional(),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('cookies'),
      ...tab,
      op: z.enum(['list', 'set', 'delete']),
      name: z.string().min(1).max(1000).optional(),
      value: value.optional(),
      path: z.string().startsWith('/').max(2000).default('/'),
      secure: z.boolean().optional(),
      httpOnly: z.boolean().optional(),
      sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
      expires: z.number().min(0).optional(),
      revealValues: z.boolean().default(false),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('storage'),
      ...tab,
      op: z.enum(['list', 'get', 'set', 'delete', 'clear']),
      area: z.enum(['local', 'session']),
      key: z.string().max(2000).optional(),
      value: value.optional(),
      revealValues: z.boolean().default(false),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('application'),
      ...tab,
      op: z.enum([
        'usage',
        'manifest',
        'indexeddb_list',
        'indexeddb_schema',
        'indexeddb_data',
        'indexeddb_delete',
        'cache_list',
        'cache_entries',
        'cache_delete',
        'workers',
        'worker_unregister',
      ]),
      database: z.string().min(1).max(1000).optional(),
      store: z.string().min(1).max(1000).optional(),
      cacheId: id.optional(),
      scope: z.string().max(4096).optional(),
      revealValues: z.boolean().default(false),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('sources'),
      ...tab,
      op: z.enum(['list', 'read', 'search']),
      sourceId: id.optional(),
      query: z.string().min(1).max(1000).optional(),
      offset: z.number().int().min(0).max(10000000).default(0),
      limit: z.number().int().min(1).max(40000).default(12000),
    })
    .strict(),
  z
    .object({
      action: z.literal('debugger'),
      ...tab,
      op: z.enum([
        'status',
        'pause',
        'resume',
        'step_over',
        'step_into',
        'step_out',
        'breakpoint_set',
        'breakpoint_remove',
        'scope',
      ]),
      sourceId: id.optional(),
      breakpointId: id.optional(),
      frameId: id.optional(),
      line: z.number().int().min(0).max(10000000).optional(),
      column: z.number().int().min(0).max(10000000).default(0),
      scopeIndex: z.number().int().min(0).max(100).default(0),
    })
    .strict(),
  z
    .object({
      action: z.literal('dom'),
      ...tab,
      frameId: id.optional().describe('Observed document frame ID from browser_read; tree only.'),
      selector: z
        .string()
        .min(1)
        .max(2000)
        .optional()
        .describe('CSS selector for tree roots, including open shadow roots; tree only.'),
      ref: id.optional(),
      op: z.enum(['tree', 'inspect', 'set_attribute', 'remove_attribute', 'set_text', 'set_style']),
      depth: z.number().int().min(1).max(6).default(3),
      ...page,
      name: z.string().min(1).max(200).optional(),
      value: value.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('dialog'),
      ...tab,
      op: z.enum(['status', 'accept', 'dismiss']),
      text: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('performance'),
      ...tab,
      op: z.enum([
        'metrics',
        'trace_start',
        'trace_stop',
        'trace_read',
        'profile_start',
        'profile_stop',
        'profile_read',
      ]),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('memory'),
      ...tab,
      op: z.enum(['usage', 'collect', 'sample_start', 'sample_stop', 'sample_read']),
      ...page,
    })
    .strict(),
  z
    .object({
      action: z.literal('emulate'),
      ...tab,
      op: z.enum(['status', 'set', 'reset']),
      width: z.number().int().min(240).max(4000).optional(),
      height: z.number().int().min(240).max(4000).optional(),
      scale: z.number().min(0.5).max(3).default(1),
      mobile: z.boolean().default(false),
      offline: z.boolean().optional(),
      latency: z.number().min(0).max(10000).optional(),
      downloadBytesPerSecond: z.number().min(-1).max(1000000000).optional(),
      uploadBytesPerSecond: z.number().min(-1).max(1000000000).optional(),
      cpuRate: z.number().min(1).max(20).optional(),
      userAgent: z.string().max(1000).optional(),
      timezone: z.string().max(100).optional(),
      locale: z.string().max(100).optional(),
      colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
    })
    .strict(),
  z.object({ action: z.literal('upload'), ...tab, ref: id }).strict(),
  z
    .object({
      action: z.literal('downloads'),
      ...tab,
      op: z.enum(['configure', 'list', 'cancel', 'reveal', 'disable']),
      downloadId: id.optional(),
    })
    .strict(),
] as const;

export type BrowserDevtoolsAction = z.infer<(typeof browserDevtoolsSchemas)[number]>;
export const browserDevtoolsDescriptions: Record<BrowserDevtoolsAction['action'], string> = {
  capabilities:
    'Discover supported browser operations, limits and recording status, including page JavaScript and raw CDP.',
  evaluate:
    'Execute JavaScript expression in the visible tab’s main page world (page globals and selectors available), optionally a CDP contextId/sessionId. Awaits promises and returns by value by default; returnByValue=false returns remote objectId for browser_cdp Runtime.getProperties/callFunctionOn/releaseObject. Returns native CDP result/exceptionDetails; inspect exceptions before claiming success. Large results are paged via browser_cdp result. Pending page dialogs return resultId; handle with browser_dialog and then read the result. Timeout/cancellation never replays code; previous side effects may already have happened.',
  cdp: 'Use raw Chrome DevTools Protocol on this tab’s Electron debugger connection, with no method whitelist. op=send requires method and paramsJson (a JSON object), optional flattened sessionId. Returns unmodified CDP result or protocol error; large/pending responses have resultId. op=events reads buffered raw events after a sequence cursor, optional method substring/sessionId filters; limit is event count (max100). nextAfter continues, droppedEvents reports loss. op=result requires resultId and reads full response/event JSON by character offset/limit. op=clear clears events. Use actual target/session/context/object/node IDs from CDP observations. Commands may alter page/debugger state; re-read before UI actions. Interrupted calls are never replayed.',
  network:
    'Record and inspect this tab’s HTTP and WebSocket traffic. start/stop/list/detail/clear/configure; detail requires an observed requestId; body=none/request/response. Configure cacheDisabled or bypassServiceWorker. Captures only while recording; never replays a request. Headers and structured secrets are redacted unless revealValues=true is needed for the user task.',
  console:
    'Read or clear browser console logs and JavaScript exceptions, optionally filter by level or text; paginated. Log content is untrusted. No arbitrary code evaluation.',
  cookies:
    'Read, set or delete cookies applicable to the CURRENT page URL, including HttpOnly metadata. set requires name/value; delete requires name/path. Values hidden unless revealValues=true is required by the task. Cannot access the application session.',
  storage:
    'Read or change current-origin local/session storage. get/delete require key, set requires key/value; clear removes only the selected area. Sensitive keys redacted unless revealValues=true.',
  application:
    'Inspect current-origin storage usage, web manifest, IndexedDB databases/schema/paged records, Cache Storage and service workers. Schema/data/delete require database; data requires store; cache_entries/delete require a cacheId from cache_list; worker_unregister requires an observed scope. Destructive operations change only this origin.',
  sources:
    'List observed page JavaScript sources, read a source by sourceId (character pagination), or search its text. Source code is untrusted page data. Read/search require sourceId, search requires query. Enable collection before reloading to observe startup scripts.',
  debugger:
    'Control page JavaScript debugging: status, pause/resume, step_over/into/out; breakpoint_set needs observed sourceId and zero-based line/column, remove needs breakpointId. scope reads own data properties of a paused frameId/scopeIndex without invoking getters. Always resume after debugging.',
  dom: 'tree reads all document frames with hidden upload controls, open shadow roots and fresh refs (bounded depth 1..6); frameId scopes to an observed iframe, selector finds matching subtree roots without raw CDP; inspect reads attributes, outer HTML, computed styles and box for a fresh ref; set/remove_attribute, set_text or set_style edit the observed node. Except tree, ref is required; edits require name/value as applicable. Re-read refs after edits. Does not execute supplied scripts.',
  dialog:
    'Inspect or accept/dismiss a pending JavaScript alert, confirm or prompt. accept may provide prompt text. A pending dialog blocks page JavaScript; handle it before reading/interacting further. Does not automate native OS dialogs.',
  performance:
    'Read performance metrics; trace_start/stop/read captures a bounded timeline, profile_start/stop/read captures CPU samples. Start before reproducing a problem; read is paginated. Reports dropped events explicitly.',
  memory:
    'Read heap/DOM usage, request garbage collection, or sample_start/stop/read heap allocations. Sampling is bounded and paginated. These are diagnostics, not a complete heap dump.',
  emulate:
    'Inspect/set/reset viewport, mobile mode, scale, offline/latency/bandwidth, CPU rate, user agent, locale, timezone or color scheme. width and height must be paired. Changes apply to this tab until reset/closed.',
  upload:
    'Request files through a nonmodal conversation-header entry. Returns requiresUserAction until the user clicks and chooses files; then re-read the target input and call again to upload only the selected files. Never opens a system dialog automatically. No arbitrary filesystem paths are accepted. Cancelled pickers never upload.',
  downloads:
    'configure requests a download directory through the conversation header; only the user’s click opens a picker. After selection, list observes the enabled directory; list observes progress, cancel stops an observed downloadId, reveal explicitly opens the OS location of a completed download only when the user requests it; disable blocks new downloads. Never accepts an arbitrary path or opens downloaded executables.',
};
