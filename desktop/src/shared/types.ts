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
  thumb_status: 'pending' | 'ready' | 'failed';
};

export type BrowseData = {
  path: string;
  folders: FolderEntry[];
  files: FileEntry[];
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

export type LoginInput = {
  username: string;
  password: string;
};

export type ChangePasswordInput = {
  currentPassword: string;
  newPassword: string;
};

export type QuickTalkApi = {
  getSession: () => Promise<ApiResult<SessionView>>;
  login: (input: LoginInput) => Promise<ApiResult<SessionView>>;
  changePassword: (input: ChangePasswordInput) => Promise<ApiResult<SessionView>>;
  logout: () => Promise<ApiResult<SessionView>>;
  listFiles: (path: string) => Promise<ApiResult<BrowseData>>;
  getThumbnail: (fileId: string, version: string) => Promise<ApiResult<string>>;
  uploadFile: (directory: string) => Promise<ApiResult<UploadResult>>;
  getPreview: (fileId: string, version: string) => Promise<ApiResult<string>>;
  copyImage: (fileId: string) => Promise<ApiResult<{ copied: true }>>;
  takeImage: (fileId: string) => Promise<
    ApiResult<{ copied: true; pasted: boolean; message?: string }>
  >;
  getPasteTarget: () => Promise<ApiResult<{ name: string } | null>>;
  deleteFile: (fileId: string) => Promise<ApiResult<{ deleted: true }>>;
};
