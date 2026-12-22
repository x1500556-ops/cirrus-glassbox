const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

const notes = [
  { id: '1', title: 'Quarterly report', body: 'Revenue grew in every region.' },
  { id: '2', title: 'Hiring plan', body: 'The report recommends two more engineers.' },
  { id: '3', title: 'Garden notes', body: 'Water the tomatoes on Tuesday.' },
];

function searchNotes(query) {
  const needle = String(query || '').toLowerCase().trim();
  if (!needle) return [];
  return notes.filter((note) => `${note.title} ${note.body}`.toLowerCase().includes(needle));
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1080,
    height: 720,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  ipcMain.handle('search-files', async (_event, query) => {
    const safeQuery = String(query ?? '').slice(0, 200);
    return { items: searchNotes(safeQuery) };
  });
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
