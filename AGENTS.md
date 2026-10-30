# CommerceStudio development rules

- Product: a non-SaaS desktop commerce workbench. Desktop is the sole product target; do not add Web compatibility paths. Platform order is not an architectural constraint.
- Current phase is framework integration. Use Harness as the application host and default UI; defer product features and real store connectors.
- `pnpm dev` / `pnpm start` open the Electron desktop application. Its private Node Host reuses the Harness renderer/runtime composition plus the Rust service plugin. Upstream's `web` profile / client platform names are internal bundle names, not a Web product target. Reuse upstream model settings, credentials, sessions, tools, MCP, and Skills.
- Electron owns native dialogs, windows, and OS file actions through an isolated preload. Renderers receive narrow IPC methods; never expose Node, arbitrary filesystem paths, or generic IPC. Harness owns the authenticated internal API; Rust owns project application state.
- The embedded browser reuses Harness `ui-sidebar-browser` and its public `DesktopBrowserBridge`. Only main-issued, owner-bound leases may attach webviews; guests never receive the app preload or access Harness Host credentials. Keep workspace partitions separate from the application session. `browser_open` opens a URL in the initiating conversation through an authenticated Gateway stream and waits for native load completion; never replay interrupted requests. Page reading, interaction and persistent shop sessions remain future work.
- Add framework pages through Harness Slots and typed API Gateway contributions. Do not create another frontend or duplicate LLM settings. Client components receive callbacks and data, not Cordis contexts or transports.
- Listing code and the standalone React page are opt-in engineering examples (`pnpm example:dev`), never the default product entry. Framework mode must not register example tools or open business databases.
- Rust owns product validation, listing snapshots, workflow state, recovery, approval checks, persistence, and connectors. Keep business rules out of TypeScript adapters.
- `commerce-core` depends on contracts and ports; storage and connector crates implement those ports. Do not import SQLx or platform implementations into the core.
- TypeScript owns Harness integration and the Rust process client. React reads business state through the transport. Both UI and Agent commands reach the same Rust application service.
- Rust contracts are authoritative. Run `pnpm contracts:generate` after contract changes; never hand-edit `packages/contracts/src/generated.ts` or `schema.json`.
- Preserve workflow definition versions, input snapshots, operation keys, and completed checkpoints. An ambiguous submission must be reconciled before any resubmission.
- Harness is pinned to `0.2.1-rc.5`. Use public plugin/profile APIs and avoid editing dependencies under `node_modules`.
- Required verification: `pnpm check`, `pnpm check:framework`, and `pnpm check:desktop`. These exercise the real Harness Host and Electron renderer without model calls. For the optional example recovery demo: `pnpm demo`.
- Default tests and demos use the local mock connector. Real model calls, real store credentials, and live publication are separate integration work.
- Architecture and bootstrap limits are documented in `docs/architecture.md` and `README.md`.
- After completing changes and the required verification, commit and push to the configured GitHub remote without asking again. This is the user's standing preference.
