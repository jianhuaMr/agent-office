/**
 * The log file's redaction (src/main/diagnostics/logRedact.ts), with adversarial inputs: every
 * sentinel below (a user name, a computer name, project folders, prompt text, a session id, a
 * token) must not survive, whatever shape the text it arrives in has.
 */
import { describe, expect, it } from 'vitest';
import { MAX_TEXT, redactError, redactLogText, shortenPath, type RedactContext } from '../../../src/main/diagnostics/logRedact';

const USER = 'zqxuserzq';
const HOST = 'zqxhostzq-laptop.local';
const POSIX: RedactContext = { home: `/home/${USER}`, user: USER, host: HOST };
const MAC: RedactContext = { home: `/Users/${USER}`, user: USER, host: HOST };
const WIN: RedactContext = { home: `C:\\Users\\${USER}`, user: USER, host: HOST };
const SESSION = '3f2a9c1e-7b4d-4e8f-9a0b-1c2d3e4f5a6b';
const SENTINELS = [USER, 'zqxhostzq', 'zqxsecretprojzq', 'zqxparentzq', 'zqxpromptzq', '7b4d-4e8f', 'zqxtokenzq'];

function clean(out: string): void {
  for (const s of SENTINELS) expect(out.toLowerCase()).not.toContain(s.toLowerCase());
  expect(out).not.toMatch(/[\n\r\t\u2028]/);
  expect(out.length).toBeLessThanOrEqual(MAX_TEXT);
}

describe('shortenPath', () => {
  it('the home directory becomes ~, paths under it ~/…/<last segment>', () => {
    expect(shortenPath(`/home/${USER}`, POSIX)).toBe('~');
    expect(shortenPath(`/home/${USER}/`, POSIX)).toBe('~');
    expect(shortenPath(`/home/${USER}/code/zqxparentzq/app`, POSIX)).toBe('~/…/app');
    expect(shortenPath(`/Users/${USER}/Library/Application Support/x.json`, MAC)).toBe('~/…/x.json');
    expect(shortenPath(`C:\\Users\\${USER}\\AppData\\Roaming\\Agent Office\\settings.json`, WIN)).toBe('~/…/settings.json');
    expect(shortenPath('~/.claude/projects/p', POSIX)).toBe('~/…/p');
  });

  it("another user's home is treated the same way", () => {
    expect(shortenPath('/home/someoneelse/work/zqxsecretprojzq/x', POSIX)).toBe('~/…/x');
    expect(shortenPath('/Users/other', POSIX)).toBe('~');
    expect(shortenPath('/var/home/other/a/b', POSIX)).toBe('~/…/b');
    expect(shortenPath('/root/proj', POSIX)).toBe('~/…/proj');
    expect(shortenPath('D:\\Users\\other\\p', POSIX)).toBe('~/…/p');
  });

  it('other absolute paths keep only their last segment', () => {
    expect(shortenPath('/srv/zqxparentzq/project', POSIX)).toBe('…/project');
    expect(shortenPath('/', POSIX)).toBe('/');
    expect(shortenPath('D:\\work\\zqxparentzq\\repo', POSIX)).toBe('…/repo');
    expect(shortenPath('/a/' + 'x'.repeat(100), POSIX)).toMatch(/^…\/x{39}…$/);
  });
});

describe('redactLogText', () => {
  it('shortens every path in a message (fs errors quote the full path)', () => {
    const msg = `ENOENT: no such file or directory, open '/home/${USER}/code/zqxsecretprojzq/staff.json'`;
    const out = redactLogText(msg, POSIX);
    expect(out).toBe("ENOENT: no such file or directory, open '~/…/staff.json'");
    clean(out);
  });

  it('macOS and Windows homes, also written with the other slash or in another case', () => {
    clean(redactLogText(`cannot read /Users/${USER}/zqxsecretprojzq/a.json`, MAC));
    clean(redactLogText(`EPERM C:\\Users\\${USER}\\zqxsecretprojzq\\b.json`, WIN));
    clean(redactLogText(`EPERM c:/users/${USER.toUpperCase()}/zqxsecretprojzq/b.json`, WIN));
    clean(redactLogText(`\\\\fileserver\\zqxparentzq\\zqxsecretprojzq\\c.txt`, WIN));
  });

  it('paths with spaces outside quotes: every folder goes, the words after the path stay', () => {
    expect(redactLogText(`updated /Users/${USER}/Library/Mobile Documents/com~apple~CloudDocs/zqxparentzq Merger/.claude/settings.json`, MAC)).toBe(
      'updated ~/…/settings.json'
    );
    expect(redactLogText(`could not remove our hooks from C:\\Users\\${USER}\\OneDrive - zqxparentzq Ltd\\zqxsecretprojzq Deal\\settings.json: EPERM`, WIN)).toBe(
      'could not remove our hooks from ~/…/settings.json: EPERM'
    );
    expect(redactLogText('watching D:\\Client Work\\zqxsecretprojzq Merger\\repo', WIN)).toBe('watching …/repo');
    expect(redactLogText(`copy /Volumes/${USER} Backup/zqxparentzq/x failed`, MAC)).toBe('copy …/x failed');
    expect(redactLogText(`stat ~/Client Work/zqxsecretprojzq Deal/a.json`, POSIX)).toBe('stat ~/…/a.json');
    expect(redactLogText(`\\\\file server\\zqxparentzq share\\zqxsecretprojzq\\c.txt is busy`, WIN)).toBe('…/c.txt is busy');
    for (const msg of [
      `updated /Users/${USER}/Library/Mobile Documents/zqxparentzq Merger/.claude/settings.json`,
      `C:\\Users\\${USER}\\OneDrive - zqxparentzq\\zqxsecretprojzq Deal\\settings.json`,
      `/srv/zqxparentzq  two  spaces/zqxsecretprojzq dir/f`
    ]) {
      clean(redactLogText(msg, msg.includes('C:') ? WIN : MAC));
    }
    // ordinary words after a path are kept; a slash further on takes the words before it in too
    expect(redactLogText('wrote /tmp/a.json and moved on', POSIX)).toBe('wrote …/a.json and moved on');
    expect(redactLogText('from /a/b to c/d', POSIX)).toBe('from …/d');
  });

  it('a path with the home in the middle of a word is not cut wrongly', () => {
    // not the home (another user's): still shortened, the other user name dropped too
    expect(redactLogText(`/home/${USER}x/projects`, POSIX)).toBe('~/…/projects');
  });

  it('file and http URLs: the path and query go, the host stays', () => {
    const out = redactLogText(`failed to load file:///home/${USER}/zqxparentzq/out/renderer/index.html?e2e=1 and https://api.github.com/repos/x/y?access_token=zqxtokenzq`, POSIX);
    expect(out).toContain('file://~/…/index.html');
    expect(out).toContain('https://api.github.com/…');
    clean(out);
    clean(redactLogText(`https://${USER}:pw@example.com/zqxsecretprojzq`, POSIX));
  });

  it('session ids keep 8 characters; tokens and long random strings go', () => {
    const out = redactLogText(`resumed ${SESSION} with token ghp_zqxtokenzq123 and sk-ant-zqxtokenzq0000 and Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9`, POSIX);
    expect(out).toContain('3f2a9c1e…');
    expect(out).not.toContain('Ab1Cd2Ef3Gh4');
    clean(out);
    expect(redactLogText('authorization: Bearer zqxtokenzq', POSIX)).not.toContain('zqxtokenzq');
  });

  it('user and computer names are replaced wherever they appear', () => {
    const out = redactLogText(`user ${USER} on ${HOST} (zqxhostzq-laptop)`, POSIX);
    expect(out).toBe('user <user> on <host> (<host>)');
    expect(redactLogText('mail me at someone@example.com', POSIX)).toBe('mail me at <email>');
  });

  it('quoted text is dropped unless it is a short single token (JSON errors quote their input)', () => {
    const out = redactLogText(`Unexpected token 'h', "zqxpromptzq please refactor the"... is not valid JSON`, POSIX);
    expect(out).toBe(`Unexpected token 'h', "…"... is not valid JSON`);
    expect(redactLogText(`bad value "EACCES"`, POSIX)).toBe('bad value "EACCES"');
    clean(redactLogText('prompt was `zqxpromptzq do the thing`', POSIX));
    // an unpaired quote: the rest of the line is quoted text that was cut off
    clean(redactLogText('Unterminated string "zqxpromptzq and more', POSIX));
  });

  it('one line, no control characters, never longer than MAX_TEXT', () => {
    const forged = `ok\n2026-01-01T00:00:00.000Z error fake.event zqxpromptzq\r\u2028x\u0000y`;
    const out = redactLogText(forged, POSIX);
    expect(out).not.toMatch(/[\n\r\u2028\u0000]/);
    expect(redactLogText('x '.repeat(10_000), POSIX).length).toBeLessThanOrEqual(MAX_TEXT);
    expect(redactLogText(`/home/${USER}/` + 'a/'.repeat(5000), POSIX).length).toBeLessThanOrEqual(MAX_TEXT);
  });

  it('is idempotent (a redacted line passes unchanged)', () => {
    const inputs = [
      `open '/home/${USER}/zqxparentzq/a.json' at https://example.com/x?y=1 for ${SESSION}`,
      `file:///home/${USER}/x/index.html`,
      'C:\\work\\zqxparentzq\\repo failed',
      `"zqxpromptzq text" ~/a/b`
    ];
    for (const i of inputs) {
      const once = redactLogText(i, POSIX);
      expect(redactLogText(once, POSIX)).toBe(once);
      clean(once);
    }
  });

  it('non-string input', () => {
    expect(redactLogText(42, POSIX)).toBe('42');
    expect(redactLogText(undefined, POSIX)).toBe('undefined');
  });

  it('works without a context', () => {
    const out = redactLogText(`/home/${USER}/zqxparentzq/f.txt`);
    expect(out).toBe('~/…/f.txt');
  });
});

describe('redactError', () => {
  it('name, code and the redacted first line of the message; never the stack', () => {
    const err = Object.assign(new Error(`EACCES: permission denied, open '/home/${USER}/zqxsecretprojzq/x'\nsecond line zqxpromptzq`), { code: 'EACCES' });
    const out = redactError(err, POSIX);
    expect(out).toBe("Error EACCES: EACCES: permission denied, open '~/…/x'");
    clean(out);
    expect(redactError(new TypeError(''), POSIX)).toBe('TypeError');
  });

  it('objects are reduced to their kind; strings are redacted', () => {
    expect(redactError({ prompt: 'zqxpromptzq' }, POSIX)).toBe('[object]');
    expect(redactError(`/home/${USER}/a`, POSIX)).toBe('~/…/a');
    expect(redactError(null, POSIX)).toBe('null');
    expect(redactError(3, POSIX)).toBe('3');
  });

  it('a forged error name does not pass', () => {
    const err = new Error('x');
    err.name = `Evil\n${USER}`;
    clean(redactError(err, POSIX));
  });
});
