/**
 * Lazy loader for the ESM-only `@anthropic-ai/claude-agent-sdk`.
 *
 * The main process is built as ESM and the SDK is externalized (it is a package.json
 * "dependency"), so this `import()` stays a real runtime import resolved from
 * node_modules (inside app.asar when packaged). Loading lazily keeps startup fast and
 * lets callers report `sdkAvailable/sdkError` instead of crashing when it is missing.
 *
 * The SDK's platform-native CLI packages (`@anthropic-ai/claude-agent-sdk-<platform>`)
 * are NOT shipped (see electron-builder.yml): dispatch must pass
 * `pathToClaudeCodeExecutable` pointing at the user's installed `claude`.
 */
import { errorMessage } from './ipc';

export type AgentSdk = typeof import('@anthropic-ai/claude-agent-sdk');

let pending: Promise<AgentSdk> | null = null;

export function loadAgentSdk(): Promise<AgentSdk> {
  pending ??= import('@anthropic-ai/claude-agent-sdk').catch((err: unknown) => {
    pending = null;
    throw err;
  });
  return pending;
}

export interface SdkProbe {
  available: boolean;
  /** `typeof sdk.query` */
  queryType: string;
  error?: string;
}

/** Loads the SDK and checks that `query` is a function (does not call it). */
export async function probeAgentSdk(): Promise<SdkProbe> {
  try {
    const sdk = await loadAgentSdk();
    const queryType = typeof sdk.query;
    return queryType === 'function'
      ? { available: true, queryType }
      : { available: false, queryType, error: 'query export is not a function' };
  } catch (err) {
    return { available: false, queryType: 'undefined', error: errorMessage(err) };
  }
}
