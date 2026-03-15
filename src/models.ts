/** The four item types this extension manages. */
export type CopilotItemType = 'skill' | 'hook' | 'agent' | 'instruction';

export interface GitLabSkill {
  /** Item type (skill / hook / agent / instruction) */
  type: CopilotItemType;
  /** Item directory name (e.g. "my-skill") */
  name: string;
  /** Path inside the repository (e.g. ".github/skills/my-skill") */
  repoPath: string;
  /** Display-friendly description read from the main markdown file's front-matter */
  description?: string;
  /** Where the item lives: in the common project or a project-specific one */
  source: 'common' | 'project';
  /** GitLab project ID that owns this item */
  projectId: string;
  /** Branch the item was retrieved from */
  branch: string;
  /** SHA of the latest commit that touched this item */
  lastCommitSha?: string;
  /** ISO date of last commit */
  lastCommitDate?: string;
}

export interface LocalSkill {
  /** Item type (skill / hook / agent / instruction) */
  type: CopilotItemType;
  /** Item directory name */
  name: string;
  /** Absolute filesystem path to the item directory */
  localPath: string;
  /** Absolute path to the item's main markdown file */
  mainFilePath: string;
  /** Description from the main file's front-matter */
  description?: string;
  /** Sync status compared to remote */
  syncStatus: SyncStatus;
}

export type SyncStatus = 'upToDate' | 'remoteOnly' | 'localOnly' | 'modified' | 'unknown';

export interface SkillFile {
  path: string;
  content: string;
  encoding: 'base64' | 'text';
}

export interface GitLabConfig {
  endpoint: string;
  personalAccessToken: string;
  groupId: string;
  commonProjectId: string;
  skillsBranch: string;
}

export interface AuthState {
  method: 'pat' | 'oauth' | 'git';
  authenticated: boolean;
  username?: string;
  avatarUrl?: string;
  token?: string;
}

/** Shared interface implemented by both the API and Git sync backends. */
export interface ISyncBackend {
  getAllItems(): Promise<GitLabSkill[]>;
  getItemsByType(type: CopilotItemType): Promise<GitLabSkill[]>;
  getItemFiles(item: GitLabSkill): Promise<{ files: SkillFile[]; failed: string[] }>;
  getFileContent(projectId: string, filePath: string): Promise<{ content: string; sha: string }>;
  pushItemAsMR(
    projectId: string,
    itemName: string,
    files: Map<string, string>,
    basePath: string
  ): Promise<{ mrUrl: string }>;
}
