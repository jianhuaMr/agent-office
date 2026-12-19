import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  INFO_PLIST_KEYS,
  appIdFromConfig,
  hasNativeSlice,
  infoPlistProblems,
  parseArgs,
  signatureProblems
} from '../../../scripts/verify-mac-app.mjs';

const ROOT = join(__dirname, '..', '..', '..');
const ID = 'com.example.app';
const HASH = '0'.repeat(40);

/** `codesign -dv --verbose=4` of a bundle signed ad-hoc by codesign (synthetic). */
const ADHOC_BUNDLE = `Executable=/tmp/x/Example.app/Contents/MacOS/Example
Identifier=${ID}
Format=app bundle with Mach-O universal (x86_64 arm64)
CodeDirectory v=20400 size=600 flags=0x2(adhoc) hashes=12+7 location=embedded
Hash type=sha256 size=32
CandidateCDHash sha256=${HASH}
CDHash=${HASH}
Signature=adhoc
Info.plist entries=31
TeamIdentifier=not set
Sealed Resources version=2 rules=13 files=42
Internal requirements count=0 size=12
`;

/** The shape of an app that electron-builder did not sign: only the linker's signature remains. */
const LINKER_ONLY = `Executable=/tmp/x/Example.app/Contents/MacOS/Example
Identifier=Electron
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=392 flags=0x20002(adhoc,linker-signed) hashes=9+0 location=embedded
Hash type=sha256 size=32
CDHash=${HASH}
Signature=adhoc
Info.plist=not bound
TeamIdentifier=not set
Sealed Resources=none
Internal requirements=none
`;

describe('signatureProblems (macOS packaged app)', () => {
  it('accepts an ad-hoc signature over the whole bundle with the app identifier', () => {
    expect(signatureProblems(ADHOC_BUNDLE, ID)).toEqual([]);
  });

  it('rejects a bundle that only carries the linker signature', () => {
    const problems = signatureProblems(LINKER_ONLY, ID);
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/Identifier is Electron/);
    expect(problems.join('\n')).toMatch(/linker-signed/);
    expect(problems.join('\n')).toMatch(/Info\.plist=not bound/);
    expect(problems.join('\n')).toMatch(/Sealed Resources=none/);
  });

  it('rejects a certificate signature and an unsigned app', () => {
    const cert = ADHOC_BUNDLE.replace('Signature=adhoc', 'Authority=Some Certificate\nSignature size=9000').replace(
      'flags=0x2(adhoc)',
      'flags=0x0(none)'
    );
    expect(signatureProblems(cert, ID)).toEqual(['Signature is missing, expected adhoc']);
    expect(signatureProblems('/tmp/x/Example.app: code object is not signed at all\n', ID)).toHaveLength(4);
  });

  it('rejects another identifier', () => {
    expect(signatureProblems(ADHOC_BUNDLE, 'com.other.app')).toEqual([`Identifier is ${ID}, expected com.other.app`]);
  });
});

describe('hasNativeSlice', () => {
  it('runs a matching or universal executable, not a foreign one', () => {
    expect(hasNativeSlice(['arm64'], 'arm64')).toBe(true);
    expect(hasNativeSlice(['x86_64', 'arm64'], 'arm64')).toBe(true);
    expect(hasNativeSlice(['x86_64', 'arm64'], 'x64')).toBe(true);
    expect(hasNativeSlice(['x86_64'], 'arm64')).toBe(false);
    expect(hasNativeSlice([], 'arm64')).toBe(false);
    expect(hasNativeSlice(['arm64'], 'ia32')).toBe(false);
  });
});

describe('verify-mac-app arguments and config', () => {
  it('parses the app and --smoke', () => {
    expect(parseArgs(['A.app'])).toEqual({ app: 'A.app', smokeSeconds: null });
    expect(parseArgs(['A.app', '--smoke', '15'])).toEqual({ app: 'A.app', smokeSeconds: 15 });
    expect(() => parseArgs([])).toThrow();
    expect(() => parseArgs(['A.app', '--smoke', '0'])).toThrow();
    expect(() => parseArgs(['A.app', '--x'])).toThrow();
  });

  it('reads appId from electron-builder.yml', () => {
    expect(appIdFromConfig('a: 1\nappId: com.x.y\n')).toBe('com.x.y');
    expect(appIdFromConfig("appId: 'com.x.y'\n")).toBe('com.x.y');
    expect(appIdFromConfig('name: x\n')).toBeNull();
    expect(appIdFromConfig(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))).toBe('com.agentoffice.app');
  });
});

describe('electron-builder.yml macOS signing', () => {
  it('signs ad-hoc without hardened runtime or notarization', () => {
    const yaml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
    const mac = /^mac:\n((?:[ \t].*\n|\n)*)/m.exec(yaml)?.[1] ?? '';
    expect(mac).toMatch(/^ {2}identity: '-'$/m);
    expect(mac).toMatch(/^ {2}hardenedRuntime: false$/m);
    expect(mac).toMatch(/^ {2}notarize: false$/m);
  });
});

describe('infoPlistProblems', () => {
  const good: Record<string, unknown> = { CFBundleIdentifier: ID, CFBundleShortVersionString: '1.0.0' };
  for (const k of INFO_PLIST_KEYS) good[k] = 'text';

  it('accepts the identifier, the minimum system version and every purpose string', () => {
    expect(infoPlistProblems(good, ID)).toEqual([]);
  });

  it('names what is missing or wrong', () => {
    const { NSNetworkVolumesUsageDescription: _gone, ...rest } = good;
    expect(infoPlistProblems({ ...rest, NSDesktopFolderUsageDescription: ' ' }, ID)).toEqual([
      'Info.plist has no NSDesktopFolderUsageDescription',
      'Info.plist has no NSNetworkVolumesUsageDescription'
    ]);
    expect(infoPlistProblems({ ...good, CFBundleIdentifier: 'com.github.Electron' }, ID)).toHaveLength(1);
    expect(infoPlistProblems({ ...good, LSUIElement: true }, ID)).toHaveLength(1);
    expect(infoPlistProblems(null, ID)).toEqual(['Info.plist could not be read']);
  });

  it('electron-builder.yml sets every checked key under mac and no LSUIElement', () => {
    const yaml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
    const mac = /^mac:\n((?:[ \t].*\n|\n)*)/m.exec(yaml)?.[1] ?? '';
    expect(mac).toMatch(/^ {2}minimumSystemVersion: '\d+\.\d+'$/m);
    for (const k of INFO_PLIST_KEYS.filter((k) => k !== 'LSMinimumSystemVersion')) expect(mac).toMatch(new RegExp(`^ {4}${k}: \\S`, 'm'));
    expect(yaml).not.toMatch(/^\s*LSUIElement:/m);
    // no AppleScript anywhere ("在终端继续" uses `open -a Terminal`): no Automation purpose string
    expect(INFO_PLIST_KEYS).not.toContain('NSAppleEventsUsageDescription');
    expect(yaml).not.toMatch(/NSAppleEventsUsageDescription/);
  });
});
