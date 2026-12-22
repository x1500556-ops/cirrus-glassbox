// Hand-built inline SVG icon set for Cirrus. All icons share a 24px grid,
// rounded caps and a 1.7 stroke so they sit together as one family.

const PATHS = {
  // Apps
  files: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.7l2 2.2h7.3A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><path d="M3 10.5h18"/>',
  editor: '<path d="M12 20h8.5"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L8.2 17.8 4 19l1.2-4.2z"/><path d="m14.5 5.5 3 3"/>',
  terminal: '<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m7 9 3.2 3L7 15"/><path d="M12.5 15H17"/>',
  photos: '<rect x="3" y="3.5" width="18" height="17" rx="3"/><circle cx="8.4" cy="8.8" r="1.5"/><path d="m21 15.2-4.7-4.6L5.5 20.5"/>',
  music: '<path d="M9 17.5V6l11-2v11.3"/><circle cx="6.2" cy="17.7" r="2.8"/><circle cx="17.2" cy="15.3" r="2.8"/><path d="M9 9.3l11-2"/>',
  'app-center': '<path d="M4 9.5 5.4 4h13.2L20 9.5"/><path d="M4 9.5a2.7 2.7 0 0 0 5.4 0 2.6 2.6 0 0 0 5.2 0 2.7 2.7 0 0 0 5.4 0"/><path d="M5.3 12.4V19a1.5 1.5 0 0 0 1.5 1.5h10.4a1.5 1.5 0 0 0 1.5-1.5v-6.6"/><path d="M9.6 20.5V16h4.8v4.5"/>',
  calculator: '<rect x="5" y="2.5" width="14" height="19" rx="3"/><path d="M8.5 6.2h7"/><path d="M8.6 11h.01M12 11h.01M15.4 11h.01M8.6 14.7h.01M12 14.7h.01M15.4 14.7h.01M8.6 18.4h.01M12 18.4h.01M15.4 18.4h.01"/>',
  paint: '<path d="M12 2.6a9.4 9.4 0 1 0 0 18.8c1.1 0 1.9-.8 1.9-1.9 0-.5-.2-.9-.5-1.2-.3-.4-.5-.8-.5-1.2 0-1 .8-1.9 1.9-1.9h2.1a4.6 4.6 0 0 0 4.6-4.6c0-4.3-4.2-8-9.5-8Z"/><circle cx="7.7" cy="10.6" r="1"/><circle cx="11.8" cy="7.5" r="1"/><circle cx="16.1" cy="10.2" r="1"/>',
  settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 14.5a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56v.17a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03h-.17a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1.03-1.56v-.17a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03h.17a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03Z"/>',
  trash: '<path d="M3.5 6.5h17"/><path d="M8.5 6.5v-2A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5v2"/><path d="m18.5 6.5-.9 12.4a2 2 0 0 1-2 1.6H8.4a2 2 0 0 1-2-1.6L5.5 6.5"/><path d="M10 11v5M14 11v5"/>',

  // Navigation and chrome
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-4.2-4.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  list: '<path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  'chevron-left': '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
  'chevron-right': '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
  'chevron-up': '<path d="m5.5 14.5 6.5-6.5 6.5 6.5"/>',
  'chevron-down': '<path d="m5.5 9.5 6.5 6.5 6.5-6.5"/>',
  'arrow-up': '<path d="M12 19V5M6.5 10.5 12 5l5.5 5.5"/>',
  'arrow-down': '<path d="M12 5v14M6.5 13.5 12 19l5.5-5.5"/>',
  'arrow-right': '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  'corner-up-left': '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  'more-horizontal': '<circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  'more-vertical': '<circle cx="12" cy="5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.2" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-3.5L3.5 9.5"/><path d="M3.5 4.5v5h5"/><path d="M4 13a8 8 0 0 0 14.5 3.5l2-2"/><path d="M20.5 19.5v-5h-5"/>',
  maximize: '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/>',
  restore: '<rect x="8" y="8" width="11.5" height="11.5" rx="2"/><path d="M16 5.5A2.5 2.5 0 0 0 13.5 3h-7A2.5 2.5 0 0 0 4 5.5v7A2.5 2.5 0 0 0 6.5 15"/>',
  'zoom-in': '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-4.2-4.2M10.8 8v5.6M8 10.8h5.6"/>',
  'zoom-out': '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-4.2-4.2M8 10.8h5.6"/>',
  'log-out': '<path d="M9.5 4.5H6A2 2 0 0 0 4 6.5v11a2 2 0 0 0 2 2h3.5"/><path d="M15 16.5 19.5 12 15 7.5"/><path d="M19.5 12h-11"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/><path d="M12 14.5v2.5"/>',
  power: '<path d="M12 3.5v8"/><path d="M6.7 6.9a8 8 0 1 0 10.6 0"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.8-3.8 3.8-5.7 7.5-5.7s6.7 1.9 7.5 5.7"/>',
  'user-plus': '<circle cx="9.5" cy="8" r="4"/><path d="M2.5 20.5c.8-3.8 3.5-5.7 7-5.7 1.6 0 3.1.4 4.3 1.1"/><path d="M19 14v6M16 17h6"/>',
  users: '<circle cx="9" cy="8" r="3.6"/><path d="M2.8 20.2c.7-3.6 3.3-5.5 6.2-5.5s5.5 1.9 6.2 5.5"/><path d="M16 4.8a3.6 3.6 0 0 1 0 6.8M18 14.9c1.8.7 3 2.3 3.5 4.8"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M3 3l18 18"/><path d="M10.6 5.8c.5-.2.9-.3 1.4-.3 6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.2 4.1M6.3 7.5A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.7 0 3.2-.5 4.5-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  shield: '<path d="M12 3 4.5 6v5.7c0 4.4 3 7.8 7.5 9.3 4.5-1.5 7.5-4.9 7.5-9.3V6z"/><path d="m9 12 2.1 2.1L15.2 10"/>',
  sparkles: '<path d="m12 3 1.5 4.6L18 9l-4.5 1.4L12 15l-1.5-4.6L6 9l4.5-1.4z"/><path d="m18.5 14 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/><path d="m5 15 .7 1.8 1.8.7-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
  command: '<path d="M9 6.5a2.5 2.5 0 1 0-2.5 2.5H17a2.5 2.5 0 1 0-2.5-2.5v11a2.5 2.5 0 1 0 2.5-2.5H6.5A2.5 2.5 0 1 0 9 17.5z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6h.01"/>',
  'alert-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.3M12 16.4h.01"/>',
  'alert-triangle': '<path d="M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.2M12 16.7h.01"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8.2 12.2 2.5 2.5 5.2-5.4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.2V12l3.2 2"/>',
  'hard-drive': '<path d="M4 14.5h16"/><path d="M5.8 5h12.4l2.3 9.5v4.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-4.5z"/><path d="M7 17.5h.01M10.5 17.5h.01"/>',
  cloud: '<path d="M7.2 18.5h10.3a4.2 4.2 0 0 0 .7-8.3A6.2 6.2 0 0 0 6.2 9.1a4.8 4.8 0 0 0 1 9.4Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.3M12 19.2v2.3M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.3M19.2 12h2.3M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
  moon: '<path d="M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.7 8.7 0 1 0 10.7 10.7Z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.7l2 2.2h7.3A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
  'folder-plus': '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.7l2 2.2h7.3A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><path d="M12 11.5v5M9.5 14h5"/>',
  'folder-open': '<path d="M3 8V6.5A2 2 0 0 1 5 4.5h4l2 2.2h7a2 2 0 0 1 2 2v1.8"/><path d="M3 9.5h17.6a1 1 0 0 1 .97 1.24l-1.5 7a2 2 0 0 1-1.95 1.56H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6"/>',
  'file-text': '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M8.5 13h7M8.5 16.5h5"/>',
  'file-plus': '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M12 12v5M9.5 14.5h5"/>',
  'file-code': '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M9.5 13l-2 2 2 2M14.5 13l2 2-2 2"/>',
  'file-archive': '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M9.5 12.5h5M9.5 16h5M12 12.5v3.5"/>',
  pdf: '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M8 16.8V12h1.4a1.4 1.4 0 0 1 0 2.8H8M13.2 16.8V12h1.7a1.5 1.5 0 0 1 1.5 1.5v1.8a1.5 1.5 0 0 1-1.5 1.5z"/>',
  image: '<rect x="3" y="3.5" width="18" height="17" rx="3"/><circle cx="8.4" cy="8.8" r="1.5"/><path d="m21 15.2-4.7-4.6L5.5 20.5"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7.5 4v16M16.5 4v16M3 9h4.5M3 15h4.5M16.5 9H21M16.5 15H21"/>',
  code: '<path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9"/><path d="M10 13h4"/>',

  // Actions
  upload: '<path d="M12 16V4.5M7 9.5l5-5 5 5"/><path d="M4 15.5v2.8A2.2 2.2 0 0 0 6.2 20.5h11.6a2.2 2.2 0 0 0 2.2-2.2v-2.8"/>',
  download: '<path d="M12 4.5V16M7 11l5 5 5-5"/><path d="M4 15.5v2.8A2.2 2.2 0 0 0 6.2 20.5h11.6a2.2 2.2 0 0 0 2.2-2.2v-2.8"/>',
  save: '<path d="M5 3.5h11l3.5 3.5v11a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 18V6A2.5 2.5 0 0 1 5 3.5Z"/><path d="M7.5 3.5v5h7v-5M7.5 20.5v-6h9v6"/>',
  pencil: '<path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L8.2 17.8 4 19l1.2-4.2z"/><path d="m14.5 5.5 3 3"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M5.5 15.5h-.2A1.8 1.8 0 0 1 3.5 13.7V5.3a1.8 1.8 0 0 1 1.8-1.8h8.4a1.8 1.8 0 0 1 1.8 1.8v.2"/>',
  'rotate-ccw': '<path d="M3.5 4.5v5h5"/><path d="M4.2 13.5a8 8 0 1 0 1.9-7.2L3.5 9"/>',
  'rotate-cw': '<path d="M20.5 4.5v5h-5"/><path d="M19.8 13.5a8 8 0 1 1-1.9-7.2l2.6 2.7"/>',
  undo: '<path d="M8.5 7.5 4 12l4.5 4.5"/><path d="M4 12h10.2a5.3 5.3 0 0 1 0 10.6H11"/>',
  redo: '<path d="M15.5 7.5 20 12l-4.5 4.5"/><path d="M20 12H9.8a5.3 5.3 0 0 0 0 10.6H13"/>',
  eraser: '<path d="m8 19.5-4.3-4.3a1.8 1.8 0 0 1 0-2.6L12.8 3.5a1.8 1.8 0 0 1 2.6 0l5.1 5.1a1.8 1.8 0 0 1 0 2.6L11 20.5H8z"/><path d="m9.5 8.5 6.5 6.5M11 20.5h9"/>',
  play: '<path d="M7.5 4.8v14.4a1 1 0 0 0 1.5.86l11.5-7.2a1 1 0 0 0 0-1.72L9 3.94a1 1 0 0 0-1.5.86Z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.5" y="4.5" width="4" height="15" rx="1.2" fill="currentColor" stroke="none"/>',
  'skip-back': '<path d="M18.5 5.5v13a1 1 0 0 1-1.5.86L7 12.86a1 1 0 0 1 0-1.72l10-6.5a1 1 0 0 1 1.5.86Z" fill="currentColor" stroke="none"/><path d="M5 5.5v13"/>',
  'skip-forward': '<path d="M5.5 5.5v13a1 1 0 0 0 1.5.86l10-6.5a1 1 0 0 0 0-1.72l-10-6.5a1 1 0 0 0-1.5.86Z" fill="currentColor" stroke="none"/><path d="M19 5.5v13"/>',
  'volume-2': '<path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.3a8 8 0 0 1 0 11.4"/>',
  'volume-x': '<path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  'external-link': '<path d="M13.5 4.5h6v6M19.5 4.5 11 13"/><path d="M9.5 5.5H6.2A2.2 2.2 0 0 0 4 7.7v10.1A2.2 2.2 0 0 0 6.2 20h10.1a2.2 2.2 0 0 0 2.2-2.2v-3.3"/>',
  home: '<path d="m3.5 11 8.5-7.5 8.5 7.5"/><path d="M5.5 9.5v9.8a1.2 1.2 0 0 0 1.2 1.2h10.6a1.2 1.2 0 0 0 1.2-1.2V9.5"/><path d="M9.5 20.5v-6h5v6"/>',
  desktop: '<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  document: '<path d="M13.5 3H6.5A2 2 0 0 0 4.5 5v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V9z"/><path d="M13.5 3v6h6M8.5 13h7M8.5 16.5h5"/>',
  reading: '<path d="M12 6.5C10.3 5.2 8 4.5 4.5 4.5v14c3.5 0 5.8.7 7.5 2 1.7-1.3 4-2 7.5-2v-14c-3.5 0-5.8.7-7.5 2Z"/><path d="M12 6.5v14"/>',
  book: '<path d="M4.5 5.5A2 2 0 0 1 6.5 3.5h13v15h-13a2 2 0 0 0-2 2z"/><path d="M4.5 18.5a2 2 0 0 1 2-2h13M8.5 7.5h7M8.5 11h5"/>',
  star_filled: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" fill="currentColor"/>',
  cpu: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/><rect x="9.8" y="9.8" width="4.4" height="4.4" rx="1"/><path d="M9 2.5v4M15 2.5v4M9 17.5v4M15 17.5v4M2.5 9h4M2.5 15h4M17.5 9h4M17.5 15h4"/>',
  layers: '<path d="m12 3 9 4.8-9 4.8-9-4.8z"/><path d="m3 12.2 9 4.8 9-4.8M3 16.4l9 4.8 9-4.8"/>',
  'map-pin': '<path d="M19 10c0 5-7 10.5-7 10.5S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7.5 8 5.5 8-5.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M7.5 3v4M16.5 3v4M3.5 10h17"/>',
  heart: '<path d="M12 20.3 4.9 13.5a4.8 4.8 0 0 1 6.8-6.8l.3.3.3-.3a4.8 4.8 0 0 1 6.8 6.8z"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14.2a5 5 0 0 0 8 0M9 9.5h.01M15 9.5h.01"/>',
};

const ALIASES = {
  folder2: 'folder',
  'folder-open2': 'folder-open',
  document2: 'document',
  starfilled: 'star_filled',
  'trash-2': 'trash',
  'chevron-left2': 'chevron-left',
};

export function icon(name, size = 20, className = '') {
  const key = ALIASES[name] || name;
  const body = PATHS[key] || PATHS.file;
  return `<svg class="ico ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

// The Cirrus mark: a sun rising over a calm horizon inside a thin ring.
export function brandMark(size = 30, className = '') {
  return `<svg class="brand-mark ${className}" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    <circle cx="16" cy="16" r="14.2" stroke="currentColor" stroke-width="1.4" opacity=".38"/>
    <circle cx="16.4" cy="13" r="4.1" fill="currentColor"/>
    <path d="M6.6 20.2c2.2-4.8 6-7.3 9.8-7.3 3.2 0 5.9 1.4 8 4.1" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    <path d="M8.4 24h15.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".72"/>
  </svg>`;
}

export const ICON_NAMES = Object.keys(PATHS);
