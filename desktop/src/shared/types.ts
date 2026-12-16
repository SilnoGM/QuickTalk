export type User = {
  id: string;
  username: string;
  display_name: string;
  role: 'user' | 'admin';
  must_change_password: boolean;
};

export type UserRoot = {
  path: string;
  relative_path: string;
  quota_bytes: number;
};

export type SessionView = {
  authenticated: boolean;
  user: User | null;
  root: UserRoot | null;
  mustChangePassword: boolean;
  gatewayUrl: string;
};

export type FolderEntry = {
  name: string;
  path: string;
};

export type FileEntry = {
  id: string;
  name: string;
  path: string;
  kind: 'image' | 'video' | 'document' | 'other';
  ext: string;
  size_bytes: number;
  mtime: string;
  width?: number | null;
  height?: number | null;
  use_count?: number;
  last_used_at?: string | null;
  thumb_status: 'pending' | 'ready' | 'failed';
};

export type DragInput = {
  fileId: string;
  version: string;
  name: string;
  size?: number;
};

export type BrowseData = {
  path: string;
  folders: FolderEntry[];
  files: FileEntry[];
  truncated?: boolean;
};

export type FileUsage = {
  quota_bytes: number;
  used_bytes: number;
  remaining_bytes: number;
};

export type ApiError = {
  code: string;
  message: string;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export type UploadResult = {
  cancelled: boolean;
  uploaded?: FileEntry;
};

export type UploadBatchItem = {
  name: string;
  ok: boolean;
  file?: FileEntry;
  error?: string;
  retryable?: boolean;
};

export type UploadBatchResult = {
  cancelled: boolean;
  batchId?: string;
  results?: UploadBatchItem[];
};

export type UploadProgress =
  | {
      batchId: string;
      phase: 'start';
      total: number;
      items: string[];
    }
  | {
      batchId: string;
      phase: 'item';
      total: number;
      index: number;
      name: string;
      status: 'uploading' | 'done' | 'error';
      error?: string;
      retryable?: boolean;
      sent_bytes?: number;
      total_bytes?: number;
      percent?: number;
    }
  | {
      batchId: string;
      phase: 'end';
      total: number;
      done: number;
      failed: number;
      cancelled: boolean;
    };

export type LoginInput = {
  username: string;
  password: string;
};

export type ChangePasswordInput = {
  currentPassword: string;
  newPassword: string;
};

export type PhraseImageBlock = {
  type: 'image';
  file_id: string;
  name: string;
  version: string | null;
  thumb_status: 'pending' | 'ready' | 'failed';
  width: number | null;
  height: number | null;
  missing: boolean;
};

export type PhraseBlock = { type: 'text'; text: string } | PhraseImageBlock;

export type PhraseBlockInput =
  | { type: 'text'; text: string }
  | { type: 'image'; file_id: string };

export type Phrase = {
  id: string;
  title: string;
  content: string;
  blocks: PhraseBlock[] | null;
  folder_id: string | null;
  folder_name: string | null;
  tags: string[];
  is_favorite: boolean;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PhraseFolder = {
  id: string;
  name: string;
  parent_id: string | null;
  sort: number;
  phrase_count: number;
};

export type PhraseInput = {
  title: string;
  content: string;
  blocks?: PhraseBlockInput[];
  folder_id?: string | null;
  tags?: string[];
  is_favorite?: boolean;
};

export type PhraseUploadProgress = {
  phase: 'start' | 'progress' | 'done' | 'error';
  name: string;
  percent?: number;
  error?: string;
};

export type PhraseTakeResult = {
  copied: boolean;
  pasted: boolean;
  message?: string;
  pasted_blocks: number;
  total_blocks: number;
  failed_index?: number;
};

export type AppPreferences = {
  launchAtLogin: boolean;
  version: string;
  showBall: boolean;
  showTray: boolean;
  autoPaste: boolean;
  clickOutsideClose: boolean;
};

export type PreferenceKey = 'showBall' | 'showTray' | 'autoPaste' | 'clickOutsideClose';

export type UpdateStatus =
  | 'disabled'
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error';

export type UpdateState = {
  status: UpdateStatus;
  currentVersion: string;
  version?: string;
  percent?: number;
  message?: string;
  releaseNotes?: string;
};

export type SetupDefaults = {
  domain: string;
  ip: string;
  port: number;
};

export type SetupHostsInput = {
  domain: string;
  ip: string;
  port: number;
};

export type SetupState = {
  configured: boolean;
  setupCompleted: boolean;
  gatewayUrl: string | null;
  platform: string;
  accessibilityRequired: boolean;
  accessibilityTrusted: boolean;
  defaults: SetupDefaults;
};

export type SetupRunResult = {
  ok: boolean;
  exitCode: number | null;
  output: string;
};

export type GatewayTestResult = {
  ok: boolean;
  status?: number;
  message: string;
};

export type DiagnosisCategory =
  | 'ok'
  | 'hosts-mismatch'
  | 'dns-mismatch'
  | 'nas-unreachable'
  | 'tls-error'
  | 'gateway-error'
  | 'unknown';

export type NetworkDiagnosisCheck = {
  key: 'hosts' | 'dns' | 'tcp' | 'gateway';
  label: string;
  ok: boolean;
  detail: string;
};

export type NetworkDiagnosis = {
  ok: boolean;
  domain: string;
  expectedIp: string;
  port: number;
  resolvedIps: string[];
  hostsMatched: boolean | null;
  tcpOk: boolean;
  gatewayOk: boolean;
  status: number | null;
  version?: string;
  category: DiagnosisCategory;
  message: string;
  checks: NetworkDiagnosisCheck[];
};

export type AccessibilityStatus = {
  required: boolean;
  trusted: boolean;
};

export type QuickTalkApi = {
  getSetupState: () => Promise<ApiResult<SetupState>>;
  runHostsSetup: (input: SetupHostsInput) => Promise<ApiResult<SetupRunResult>>;
  testGateway: (address: string, port: number) => Promise<ApiResult<GatewayTestResult>>;
  diagnoseNetwork: (input?: SetupHostsInput) => Promise<ApiResult<NetworkDiagnosis>>;
  saveGateway: (address: string, port: number, ip?: string) => Promise<ApiResult<SetupState>>;
  completeSetup: () => Promise<ApiResult<SetupState>>;
  getAccessibilityStatus: () => Promise<ApiResult<AccessibilityStatus>>;
  requestAccessibility: () => Promise<ApiResult<AccessibilityStatus>>;
  openAccessibilitySettings: () => Promise<ApiResult<true>>;
  relaunchApp: () => Promise<ApiResult<true>>;
  getSession: () => Promise<ApiResult<SessionView>>;
  login: (input: LoginInput) => Promise<ApiResult<SessionView>>;
  changePassword: (input: ChangePasswordInput) => Promise<ApiResult<SessionView>>;
  logout: () => Promise<ApiResult<SessionView>>;
  listFiles: (path: string, query?: string, recursive?: boolean) => Promise<ApiResult<BrowseData>>;
  getFileUsage: () => Promise<ApiResult<FileUsage>>;
  getThumbnail: (fileId: string, version: string) => Promise<ApiResult<string>>;
  uploadFile: (directory: string) => Promise<ApiResult<UploadResult>>;
  uploadBatch: (directory: string) => Promise<ApiResult<UploadBatchResult>>;
  uploadDropped: (directory: string) => Promise<ApiResult<UploadBatchResult>>;
  retryUpload: (batchId: string) => Promise<ApiResult<UploadBatchResult>>;
  cancelUpload: (batchId: string) => Promise<ApiResult<{ cancelled: boolean }>>;
  onUploadProgress: (listener: (progress: UploadProgress) => void) => () => void;
  getPreview: (fileId: string, version: string) => Promise<ApiResult<string>>;
  copyImage: (fileId: string) => Promise<ApiResult<{ copied: true }>>;
  takeImage: (fileId: string) => Promise<
    ApiResult<{ copied: true; pasted: boolean; message?: string }>
  >;
  dragFile: (input: DragInput) => Promise<ApiResult<{ started: true }>>;
  prepareDrag: (input: DragInput) => Promise<ApiResult<{ ready: true }>>;
  getPasteTarget: () => Promise<ApiResult<{ name: string } | null>>;
  togglePanel: () => Promise<ApiResult<{ visible: boolean }>>;
  getPanelPinned: () => Promise<ApiResult<{ pinned: boolean }>>;
  setPanelPinned: (pinned: boolean) => Promise<ApiResult<{ pinned: boolean }>>;
  onOpenGuide: (listener: () => void) => () => void;
  consumeGuide: () => Promise<ApiResult<{ pending: boolean }>>;
  windowDragStart: () => Promise<ApiResult<true>>;
  windowDragEnd: () => Promise<ApiResult<true>>;
  openFilesWindow: () => Promise<ApiResult<{ opened: true }>>;
  windowMinimize: () => Promise<ApiResult<true>>;
  windowToggleMaximize: () => Promise<ApiResult<{ maximized: boolean }>>;
  windowClose: () => Promise<ApiResult<true>>;
  ballDragStart: (offset: { offsetX: number; offsetY: number }) => Promise<ApiResult<true>>;
  ballDragMove: (point: { screenX: number; screenY: number }) => Promise<ApiResult<true>>;
  ballDragEnd: () => Promise<ApiResult<{ x: number; y: number }>>;
  getPreferences: () => Promise<ApiResult<AppPreferences>>;
  setLaunchAtLogin: (enabled: boolean) => Promise<ApiResult<AppPreferences>>;
  setPreference: (key: PreferenceKey, value: boolean) => Promise<ApiResult<AppPreferences>>;
  listPhrases: (input: {
    q?: string;
    folderId?: string;
    favorite?: boolean;
  }) => Promise<ApiResult<{ total: number; phrases: Phrase[] }>>;
  listPhraseFolders: () => Promise<ApiResult<{ folders: PhraseFolder[] }>>;
  createPhraseFolder: (name: string, parentId?: string | null) => Promise<ApiResult<PhraseFolder>>;
  createPhrase: (input: PhraseInput) => Promise<ApiResult<Phrase>>;
  updatePhrase: (id: string, input: Partial<PhraseInput>) => Promise<ApiResult<Phrase>>;
  deletePhrase: (id: string) => Promise<ApiResult<{ deleted: true }>>;
  usePhrase: (id: string) => Promise<ApiResult<{ use_count: number }>>;
  uploadPhraseImage: (hint: string) => Promise<ApiResult<UploadResult>>;
  onPhraseUploadProgress: (listener: (progress: PhraseUploadProgress) => void) => () => void;
  takePhraseBlocks: (blocks: PhraseBlockInput[]) => Promise<ApiResult<PhraseTakeResult>>;
  copyText: (text: string) => Promise<ApiResult<{ copied: true }>>;
  takeText: (text: string) => Promise<
    ApiResult<{ copied: true; pasted: boolean; message?: string }>
  >;
  deleteFile: (fileId: string) => Promise<ApiResult<{ deleted: true }>>;
  updateFile: (
    fileId: string,
    input: { name?: string; path?: string }
  ) => Promise<ApiResult<FileEntry>>;
  listFolders: (path: string) => Promise<ApiResult<{ path: string; folders: FolderEntry[] }>>;
  createFolder: (path: string, name: string) => Promise<ApiResult<FolderEntry>>;
  renameFolder: (path: string, name: string) => Promise<ApiResult<FolderEntry>>;
  deleteFolder: (path: string) => Promise<ApiResult<{ deleted: true }>>;
  getUpdateState: () => Promise<ApiResult<UpdateState>>;
  checkForUpdates: () => Promise<ApiResult<UpdateState>>;
  installUpdate: () => Promise<ApiResult<{ installing: true }>>;
  onUpdateState: (listener: (state: UpdateState) => void) => () => void;
};
