const { app, BrowserWindow, session, ipcMain, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { runAction } = require('./actions');
const { initUpdater } = require('./updater');
const shell = require('./shell');
const scheduler = require('./scheduler');
const voiceServer = require('./voiceServer');
const talkKey = require('./talkKey');
const settings = require('./settings');

let mainWindow = null;

const configPath = path.join(__dirname, 'config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
const JARVIS_URL = process.env.JARVIS_URL || config.url;

let wakeProc = null;
let quitting = false;
let wakeCrashCount = 0;
const WAKE_MAX_CRASHES = 3;

// Wbudowany, offline wykrywacz slowa "Jarvis" (System.Speech przez PowerShell)
// - zastepuje brakujaca w Elektronowym Chromium Web Speech API, zeby aplikacja
// desktopowa tez dzialala bez klikania przycisku ucha. Wymaga jednorazowo
// zainstalowanego w Windows pakietu rozpoznawania mowy (Ustawienia > Czas i
// jezyk > Mowa) - bez niego skrypt konczy sie od razu bledem, wiec po kilku
// szybkich awariach z rzedu przestajemy probowac zamiast zapetlac sie w kolko.
function startWakeWordListener(win) {
  if (process.platform !== 'win32' || wakeProc || !settings.get('wakeWord')) return;
  try {
    wakeProc = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(__dirname, 'wakeword.ps1'),
    ]);

    const startedAt = Date.now();
    let buffer = '';
    wakeProc.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line === 'WAKE' && win && !win.isDestroyed()) {
          win.webContents.send('wake-word-detected');
        }
      }
    });

    wakeProc.on('exit', () => {
      wakeProc = null;
      const ranMs = Date.now() - startedAt;
      wakeCrashCount = ranMs < 5000 ? wakeCrashCount + 1 : 0;
      if (wakeCrashCount >= WAKE_MAX_CRASHES) {
        console.warn(
          'Lokalny wykrywacz slowa "Jarvis" nie startuje (prawdopodobnie brak pakietu ' +
            'rozpoznawania mowy w Windows: Ustawienia > Czas i jezyk > Mowa). Uzyj przycisku ucha.'
        );
        return;
      }
      if (!quitting && win && !win.isDestroyed() && settings.get('wakeWord')) {
        setTimeout(() => startWakeWordListener(win), 2000);
      }
    });
  } catch (e) {
    wakeProc = null;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 480,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: '#020409',
    title: 'J.A.R.V.I.S.',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
      // Rozmowa toczy sie takze przy schowanym oknie (prawy Enter): bez dlawienia w tle.
      backgroundThrottling: false,
    },
  });

  mainWindow = win;
  // Zamkniecie okna chowa aplikacje do zasobnika (Jarvis dalej nasluchuje,
  // dziala skrot globalny i zadania cykliczne). Prawdziwe wyjscie: menu
  // zasobnika -> Zakoncz.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
  win.loadURL(JARVIS_URL);
  startWakeWordListener(win);
}

// Zaktualizowany handler IPC przekazujacy opcje weryfikacji i autoryzacji E.D.I.T.H.
ipcMain.handle('jarvis-action', (event, name, params, options = {}) => {
  return runAction(name, params, options);
});

ipcMain.on('jarvis-version', (event) => {
  event.returnValue = app.getVersion();
});

// Tylko jedna kopia aplikacji: dwie naraz oznaczalyby podwojne zadania cykliczne, dwa
// nasluchy slowa "Jarvis", dwa zasobniki i dwa piloty wypierajace sie nawzajem.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => shell.showWindow());
}

// Start z autostartu (--hidden): bez okna; w cichym trybie strona nie wita sie sama.
const launchedHidden = process.argv.includes('--hidden');
ipcMain.on('jarvis-launch-info', (e) => {
  e.returnValue = { hidden: launchedHidden, silent: Boolean(settings.get('silent')) };
});
// Strona zglasza poczatek i koniec rozmowy: wskaznik "Jarvis slucha" na ekranie.
ipcMain.on('jarvis-live-state', (e, on) => talkKey.setLive(Boolean(on)));
ipcMain.on('jarvis-window', (e, cmd) => {
  if (cmd === 'show') shell.showWindow();
  else if (cmd === 'hide' && mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
});

function sendCommand(cmd) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('jarvis-command', cmd);
}
function applyTalkKey() {
  if (settings.get('talkKey')) {
    talkKey.start({
      onDown: () => sendCommand({ type: 'talk-key', phase: 'down' }),
      onUp: (heldMs) => sendCommand({ type: 'talk-key', phase: 'up', heldMs }),
    });
  } else talkKey.stop();
}
function applyWakeWord() {
  if (settings.get('wakeWord')) startWakeWordListener(mainWindow);
  else if (wakeProc) {
    try {
      wakeProc.kill();
    } catch {
      /* juz zamkniety */
    }
    wakeProc = null;
  }
}

app.whenReady().then(() => {
  if (!gotLock) return;
  // Przejscie na cichy tryb: autostart wlaczamy raz, potem decyduje uzytkownik (menu zasobnika).
  if (!settings.get('bootMigrated')) {
    settings.set('autostart', true);
    settings.set('bootMigrated', true);
  }
  // Zezwalaj automatycznie na kamere/mikrofon/powiadomienia dla wlasnej aplikacji
  // (to Twoje wlasne okno, nie obca strona - nie ma powodu pytac za kazdym razem).
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = ['media', 'notifications', 'clipboard-read'];
    callback(allowed.includes(permission));
  });

  createWindow();
  voiceServer.start().catch(() => {});
  initUpdater(() => mainWindow);
  // Powrot do komputera (wybudzenie, odblokowanie) - okno dostaje sygnal i Jarvis sie wita.
  const { powerMonitor } = require('electron');
  const greet = (reason) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('jarvis-command', { type: 'greet', reason });
  };
  powerMonitor.on('resume', () => greet('resume'));
  // Tryb gry i inne sygnaly z probkowania pierwszego planu (insights.js).
  require('./insights').setNotifier((cmd) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('jarvis-command', cmd);
  });
  powerMonitor.on('unlock-screen', () => greet('unlock'));
  shell.init({
    getWindow: () => mainWindow,
    quit: () => {
      quitting = true;
      app.quit();
    },
    onTalkKey: applyTalkKey,
    onWakeWord: applyWakeWord,
  });
  applyTalkKey();
  scheduler.init(
    (name, params, options) => runAction(name, params, options),
    (title, body) => {
      try {
        new Notification({ title, body }).show();
      } catch {
        /* powiadomienia wylaczone w systemie */
      }
    }
  );

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Aplikacja zyje w zasobniku - zamkniecie okna nie konczy procesu.
app.on('window-all-closed', () => {});

app.on('before-quit', () => {
  quitting = true;
  voiceServer.stop();
  talkKey.dispose();
  shell.dispose();
  if (wakeProc) {
    try { wakeProc.kill(); } catch (e) { /* noop */ }
    wakeProc = null;
  }
});
