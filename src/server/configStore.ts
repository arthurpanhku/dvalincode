import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { ProviderKeySource } from '../providers/secrets.js';
import type { McpServerConfig } from '../mcp/config.js';
export type { McpServerConfig } from '../mcp/config.js';

export type LLMConfig = {
  provider: string;
  apiKey?: string;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
};

export type Profile = {
  provider: string;
  apiKey?: string;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
};

export type RotationPolicy = 'round-robin' | 'random' | 'weighted-random';

export type PoolEntry = {
  id: string;
  provider: string;
  apiKey?: string;
  keySource?: ProviderKeySource;
  apiKeyEnv?: string;
  baseUrl?: string;
  model?: string;
  weight: number;
  enabled: boolean;
};

export type ProviderPoolConfig = {
  enabled: boolean;
  policy: RotationPolicy;
  entries: PoolEntry[];
};

export type McpConfig = { servers: McpServerConfig[] };

/**
 * The web_search key or endpoint saved from Settings: the fallback after the
 * free search (a SearXNG endpoint takes the free step's place instead).
 * TAVILY_API_KEY / BRAVE_API_KEY / EXA_API_KEY / KEENABLE_API_KEY / DVALINCODE_SEARXNG_URL work too.
 */
export type WebSearchConfig = {
  provider: 'tavily' | 'brave' | 'searxng' | 'exa' | 'keenable';
  apiKey?: string;
  endpoint?: string;
};

export type AppConfig = {
  llm: LLMConfig;
  profiles?: Record<string, Profile>;
  pool?: ProviderPoolConfig;
  mcp?: McpConfig;
  webSearch?: WebSearchConfig;
  /** web_search tries Exa's free tier first unless this is false. */
  freeWebSearch?: boolean;
};

// Honors DVALINCODE_HOME like the memory and remediation stores, so a test or a
// sandboxed run can redirect the whole profile — including stored credentials —
// away from the real ~/.dvalincode.
const CONFIG_DIR = process.env['DVALINCODE_HOME'] ?? join(homedir(), '.dvalincode');
const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

const DEFAULTS: AppConfig = {
  llm: {
    provider: process.env['DVALINCODE_PROVIDER'] ?? 'deepseek',
    apiKey: process.env['DVALINCODE_API_KEY'],
    baseUrl: process.env['DVALINCODE_BASE_URL'],
    model: process.env['DVALINCODE_MODEL'],
  },
};

export async function readConfig(): Promise<AppConfig> {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AppConfig>;
    // Merge with defaults (env vars are overridden by saved config)
    return {
      llm: { ...DEFAULTS.llm, ...parsed.llm },
      profiles: parsed.profiles,
      pool: parsed.pool,
      mcp: parsed.mcp,
      webSearch: parsed.webSearch,
      freeWebSearch: parsed.freeWebSearch,
    };
  } catch {
    return DEFAULTS;
  }
}

export async function writeConfig(config: AppConfig): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

/** Return config safe for the browser (API keys masked). */
export function maskConfig(
  config: AppConfig,
): AppConfig & { llm: { apiKeySet: boolean }; webSearch?: WebSearchConfig & { apiKeySet: boolean } } {
  const maskedProfiles: Record<string, Profile> | undefined = config.profiles
    ? Object.fromEntries(
        Object.entries(config.profiles).map(([name, profile]) => [
          name,
          { ...profile, apiKey: profile.apiKey ? '••••••••' : undefined },
        ]),
      )
    : undefined;

  const maskedPool: ProviderPoolConfig | undefined = config.pool
    ? {
        ...config.pool,
        entries: config.pool.entries.map(e => ({
          ...e,
          apiKey: e.apiKey ? '••••••••' : undefined,
        })),
      }
    : undefined;

  const maskedMcp: McpConfig | undefined = config.mcp
    ? {
        servers: config.mcp.servers.map(s =>
          'headers' in s
            ? {
                ...s,
                headers: s.headers
                  ? Object.fromEntries(Object.keys(s.headers).map(k => [k, '••••••••']))
                  : undefined,
              }
            : s,
        ),
      }
    : undefined;

  return {
    ...config,
    llm: {
      ...config.llm,
      apiKey: config.llm.apiKey ? '••••••••' : undefined,
      apiKeySet: !!config.llm.apiKey,
    },
    profiles: maskedProfiles,
    pool: maskedPool,
    mcp: maskedMcp,
    webSearch: config.webSearch
      ? {
          provider: config.webSearch.provider,
          endpoint: config.webSearch.endpoint,
          apiKey: config.webSearch.apiKey ? '••••••••' : undefined,
          apiKeySet: !!config.webSearch.apiKey,
        }
      : undefined,
  };
}
