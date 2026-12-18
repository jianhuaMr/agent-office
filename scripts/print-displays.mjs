/**
 * Prints Electron's view of the displays as ONE JSON line (prefixed `[displays] `), then quits.
 * CI diagnostics: the main window's default size and layout follow the primary display's work
 * area, so a run's log should say what the displays were.
 *
 *   node_modules/.bin/electron scripts/print-displays.mjs        (Linux as root: add --no-sandbox)
 *
 * Electron runs it directly as its main script: it needs neither the app's build nor its code.
 */
import { app, screen } from 'electron';

app.whenReady().then(
  () => {
    const primaryId = screen.getPrimaryDisplay().id;
    const displays = screen.getAllDisplays().map((d) => ({
      id: d.id,
      primary: d.id === primaryId,
      label: d.label,
      internal: d.internal,
      bounds: d.bounds,
      workArea: d.workArea,
      scaleFactor: d.scaleFactor,
      rotation: d.rotation,
      colorDepth: d.colorDepth,
      displayFrequency: d.displayFrequency
    }));
    process.stdout.write(`[displays] ${JSON.stringify({ platform: process.platform, arch: process.arch, electron: process.versions.electron, displays })}\n`);
    app.quit();
  },
  (err) => {
    process.stderr.write(`[displays] failed: ${err instanceof Error ? err.message : String(err)}\n`);
    app.exit(1);
  }
);
