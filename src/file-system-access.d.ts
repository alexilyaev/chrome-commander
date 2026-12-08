// Chrome's File System Access additions, which TypeScript's DOM library leaves
// out because other browsers do not ship them.

export {};

declare global {
  interface FileSystemHandlePermissionDescriptor {
    mode?: 'read' | 'readwrite';
  }

  interface FileSystemHandle {
    /** Deletes the entry; Chrome only. */
    remove: (options?: { recursive?: boolean }) => Promise<void>;
    queryPermission: (
      descriptor?: FileSystemHandlePermissionDescriptor,
    ) => Promise<PermissionState>;
    requestPermission: (
      descriptor?: FileSystemHandlePermissionDescriptor,
    ) => Promise<PermissionState>;
  }

  interface FilePickerAcceptType {
    description?: string;
    accept: Record<string, string[]>;
  }

  interface FilePickerOptions {
    types?: FilePickerAcceptType[];
    excludeAcceptAllOption?: boolean;
    id?: string;
    startIn?: FileSystemHandle | 'documents' | 'desktop' | 'downloads';
  }

  interface SaveFilePickerOptions extends FilePickerOptions {
    suggestedName?: string;
  }

  interface OpenFilePickerOptions extends FilePickerOptions {
    multiple?: false;
  }

  interface DirectoryPickerOptions {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: FileSystemHandle | 'documents' | 'desktop' | 'downloads';
  }

  interface FileSystemFileHandle {
    /** Renames the file in its folder; Chrome 111+ for files outside the origin's private storage. */
    move: (newName: string) => Promise<void>;
  }

  interface Window {
    showSaveFilePicker: (
      options?: SaveFilePickerOptions,
    ) => Promise<FileSystemFileHandle>;
    showOpenFilePicker: (
      options?: OpenFilePickerOptions,
    ) => Promise<FileSystemFileHandle[]>;
    showDirectoryPicker: (
      options?: DirectoryPickerOptions,
    ) => Promise<FileSystemDirectoryHandle>;
  }
}
