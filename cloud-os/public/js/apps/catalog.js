// App catalog. `core` and `optional` ids must match the backend contract.

export const APP_LIST = [
  {
    id: 'files', name: 'Files', icon: 'files', tone: 'sky', core: true,
    tagline: 'Every file, one calm place',
    description: 'Browse, search, upload and organize everything on your private drive. Folders, previews and drag-and-drop included.',
    size: { w: 1100, h: 690 },
  },
  {
    id: 'editor', name: 'Editor', icon: 'editor', tone: 'mint', core: true,
    tagline: 'Notes and code that stay yours',
    description: 'A focused text and code editor with line numbers, a Markdown preview and quick saves straight to your drive.',
    size: { w: 920, h: 640 },
  },
  {
    id: 'terminal', name: 'Terminal', icon: 'terminal', tone: 'slate', core: true,
    tagline: 'Your files, from the keyboard',
    description: 'A friendly shell for your cloud files. List, move, copy and write files with familiar commands. No access to your real computer.',
    size: { w: 860, h: 560 },
  },
  {
    id: 'photos', name: 'Photos', icon: 'photos', tone: 'sky', core: true,
    tagline: 'A gallery for your pictures',
    description: 'Open images from your Pictures folder in a full-window viewer with zoom, slideshow arrows and downloads.',
    size: { w: 1000, h: 680 },
  },
  {
    id: 'music', name: 'Music', icon: 'music', tone: 'rose', core: true,
    tagline: 'Your soundtrack, streamed locally',
    description: 'Play audio from your Music folder with a clean playlist, seek bar and volume controls. Nothing leaves your server.',
    size: { w: 980, h: 650 },
  },
  {
    id: 'calculator', name: 'Calculator', icon: 'calculator', tone: 'amber', core: false, optional: true,
    tagline: 'Quick sums, zero clutter',
    description: 'A keyboard-friendly calculator with a running history you can reuse. A small helper that stays out of your way.',
    size: { w: 640, h: 560 },
  },
  {
    id: 'paint', name: 'Paint', icon: 'paint', tone: 'coral', core: false, optional: true,
    tagline: 'Sketch something and keep it',
    description: 'A simple canvas with brushes, colors, undo and PNG export. Paintings save straight to your Pictures folder.',
    size: { w: 1000, h: 710 },
  },
  {
    id: 'app-center', name: 'App Center', icon: 'app-center', tone: 'gold', core: true,
    tagline: 'Add tools when you need them',
    description: 'Browse built-in apps and optional extras. Install or remove extras in a click; they follow your account.',
    size: { w: 940, h: 660 },
  },
  {
    id: 'settings', name: 'Settings', icon: 'settings', tone: 'slate', core: true,
    tagline: 'Make Cirrus feel like yours',
    description: 'Change your wallpaper and accent, update your profile, check storage and manage your password.',
    size: { w: 880, h: 680 },
  },
  {
    id: 'trash', name: 'Trash', icon: 'trash', tone: 'rose', core: true,
    tagline: 'A second chance for deleted files',
    description: 'Restore items you removed or delete them for good. Trash sits on your server until you empty it.',
    size: { w: 800, h: 580 },
  },
  // Internal viewer apps (opened for files, not listed in the dock or App Center)
  {
    id: 'video', name: 'Video', icon: 'film', tone: 'indigo', core: false, internal: true, hidden: true,
    tagline: 'Video player', description: 'Plays videos from your drive.', size: { w: 960, h: 650 },
  },
  {
    id: 'pdf', name: 'PDF viewer', icon: 'pdf', tone: 'coral', core: false, internal: true, hidden: true,
    tagline: 'PDF viewer', description: 'Reads PDF documents from your drive.', size: { w: 940, h: 700 },
  },
];

const BY_ID = new Map(APP_LIST.map((app) => [app.id, app]));

export function getAppMeta(id) {
  return BY_ID.get(id) || null;
}

export const CORE_APPS = APP_LIST.filter((app) => app.core);
export const OPTIONAL_APPS = APP_LIST.filter((app) => app.optional);
export const VISIBLE_APPS = APP_LIST.filter((app) => !app.hidden);

export const CORE_IDS = CORE_APPS.map((app) => app.id);
export const OPTIONAL_IDS = OPTIONAL_APPS.map((app) => app.id);

export const DOCK_ORDER = ['files', 'editor', 'terminal', 'photos', 'music', 'calculator', 'paint', 'app-center', 'settings', 'trash'];
