import filesApp from './files.js';
import editorApp from './editor.js';
import terminalApp from './terminal.js';
import photosApp from './photos.js';
import musicApp from './music.js';
import calculatorApp from './calculator.js';
import paintApp from './paint.js';
import appCenterApp from './app-center.js';
import settingsApp from './settings.js';
import trashApp from './trash.js';
import { videoApp, pdfApp } from './pdf.js';

export const APP_MODULES = {
  files: filesApp,
  editor: editorApp,
  terminal: terminalApp,
  photos: photosApp,
  music: musicApp,
  calculator: calculatorApp,
  paint: paintApp,
  'app-center': appCenterApp,
  settings: settingsApp,
  trash: trashApp,
  video: videoApp,
  pdf: pdfApp,
};

export function getAppModule(id) {
  return APP_MODULES[id] || null;
}
