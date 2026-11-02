/** Desktop IPC belongs to the Electron shell; Rust RPC remains separate. */
export interface DesktopSelection {
  id: string;
  path: string;
  kind: 'file' | 'directory';
}
export interface DesktopBridge {
  readonly version: 1;
  chooseFile(): Promise<DesktopSelection | null>;
  chooseDirectory(): Promise<DesktopSelection | null>;
  reveal(id: string): Promise<void>;
  openDirectory(id: string): Promise<void>;
  importSkill(request: {
    workspaceId: string | null;
    kind: 'file' | 'directory';
  }): Promise<{ id: string } | null>;
  openSkillDirectory(request: { workspaceId: string | null; id: string }): Promise<void>;
  chooseSkillIcon(request: {
    workspaceId: string | null;
    id: string;
    revision: string;
    iconRevision: string | null;
  }): Promise<{ id: string } | null>;
}
