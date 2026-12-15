/**
 * `shell:openPath` policy: only directories are opened directly; a file (or a macOS bundle,
 * which is a directory that would be launched) is revealed in its folder instead. A compromised
 * renderer must not be able to "open" an executable. Pure, no Electron imports.
 */
export type OpenPathAction = 'open' | 'reveal';

/** macOS opens these directory "packages" like files (an .app would be launched). */
const BUNDLE_RE = /\.(app|appex|bundle|framework|plugin|kext|prefpane|xpc|workflow|action|saver|mpkg|pkg)\/?$/i;

export function openPathAction(path: string, isDirectory: (path: string) => boolean, platform: NodeJS.Platform = process.platform): OpenPathAction {
  let dir = false;
  try {
    dir = isDirectory(path);
  } catch {
    dir = false;
  }
  if (!dir) return 'reveal';
  if (platform === 'darwin' && BUNDLE_RE.test(path)) return 'reveal';
  return 'open';
}
