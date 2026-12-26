import dns from 'node:dns';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODE_TOOLS } from '../src/agent/modes.js';
import type { AuditEvent, AuditSink } from '../src/audit/log.js';
import { createDvalinContext, type DvalinContextOptions } from '../src/core/context.js';
import { PolicyViolationError, resolvePolicy } from '../src/core/policy.js';
import { isPublicAddress } from '../src/core/webEgress.js';
import type { AppConfig } from '../src/server/configStore.js';
import { htmlToText, inlineHtmlToText } from '../src/tools/htmlText.js';
import { AgentRunner } from '../src/agent/runner.js';
import { createDefaultToolRegistry, ToolRegistry } from '../src/tools/registry.js';
import { webFetchTool } from '../src/tools/webFetch.js';
import { NO_SEARCH_KEY_MESSAGE, searchBackends, webSearchTool } from '../src/tools/webSearch.js';

// The saved config web_search reads, so no test touches ~/.dvalincode.
const savedConfig = vi.hoisted(() => ({ current: { llm: { provider: 'deepseek' } } as AppConfig }));
vi.mock('../src/server/configStore.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/server/configStore.js')>()),
  readConfig: async () => savedConfig.current,
}));

function recorder() {
  const events: AuditEvent[] = [];
  const sink = { append: (event: AuditEvent) => events.push(event) } as unknown as AuditSink;
  return { sink, events };
}

function context(options: DvalinContextOptions = {}) {
  return createDvalinContext({ cwd: process.cwd(), approvalMode: 'bypass', ...options });
}

function textResponse(body: string, contentType = 'text/plain; charset=utf-8', status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

function redirect(status: number, location: string): Response {
  return new Response(null, { status, headers: { location } });
}

function tavilyAnswer(results: Array<{ title: string; url: string; content: string }>): Response {
  return textResponse(JSON.stringify({ results }), 'application/json');
}

/** Exa's hosted MCP reply: the JSON-RPC message, as one server-sent event unless asked for plain JSON. */
function exaAnswer(result: unknown, contentType = 'text/event-stream'): Response {
  const message = JSON.stringify({ result, jsonrpc: '2.0', id: 1 });
  return textResponse(contentType === 'text/event-stream' ? `event: message\ndata: ${message}\n\n` : message, contentType);
}

/** Two results in the text layout Exa's web_search_exa returns. */
const EXA_TEXT = [
  'Title: Releases · vitest-dev/vitest\nURL: https://github.com/vitest-dev/vitest/releases\nPublished: N/A\nAuthor: vitest-dev\nHighlights:\nv5.1.0\n\nAdds   --last-failed',
  `Title: N/A\nURL: https://example.org/two\nPublished: 2026-01-01\nText: ${'x'.repeat(500)}`,
].join('\n\n---\n\n');

beforeEach(() => {
  // Every host resolves to a public address unless a test says otherwise.
  vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '93.184.215.14', family: 4 }] as never);
  // No search key from the developer's own shell or config leaks into a test.
  vi.stubEnv('TAVILY_API_KEY', '');
  vi.stubEnv('BRAVE_API_KEY', '');
  vi.stubEnv('EXA_API_KEY', '');
  vi.stubEnv('DVALINCODE_SEARXNG_URL', '');
  vi.stubEnv('KEENABLE_API_KEY', '');
  vi.stubEnv('DVALINCODE_KEENABLE_KEYLESS', '');
  // Tests of one API backend turn the free first step off; the free-first tests turn it back on.
  savedConfig.current = { llm: { provider: 'deepseek' }, freeWebSearch: false };
});

/** The backend order, with the free first step marked. */
function order(saved: AppConfig['webSearch'], free: boolean, env: NodeJS.ProcessEnv = {}): string[] {
  return searchBackends(saved, free, env).map(backend => (backend.free ? `${backend.name} (free)` : backend.name));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('web tool registration', () => {
  it('registers web_search and web_fetch as read tools available in Chat and Plan', () => {
    const tools = createDefaultToolRegistry().list();
    for (const name of ['web_search', 'web_fetch']) {
      expect(tools.find(tool => tool.name === name)?.access).toBe('read');
      expect(MODE_TOOLS.chat).toContain(name);
    }
  });
});

describe('isPublicAddress', () => {
  it('accepts public addresses, including fake-IP proxy answers', () => {
    for (const ip of ['93.184.215.14', '8.8.8.8', '2606:4700:4700::1111', '198.18.0.1']) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });

  it('refuses loopback, private, link-local, CGNAT and embedded forms of them', () => {
    for (const ip of [
      '127.0.0.1', '10.0.0.5', '172.16.3.4', '192.168.1.1', '169.254.169.254', '100.100.100.100', '0.0.0.0',
      '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe',
      '2002:c0a8:101::1', '[::1]', 'not-an-ip',
    ]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
});

describe('htmlToText', () => {
  it('keeps headings, links, and code while dropping scripts and navigation', () => {
    const page = htmlToText(
      `<html><head><title>Example &amp; Docs</title><script>tracking()</script></head><body>
        <nav><a href="/">Home</a></nav>
        <main>
          <h1>Install <a href="#install">#</a></h1>
          <h2>Overview <a class="header-anchor" href="#overview">&#8203;</a></h2>
          <p>Wrap it in a &lt;div&gt; and see the
             <a href="/api?a=1&amp;b=2">API reference</a>.</p>
          <ul><li>one</li><li>two</li></ul>
          <pre><code>npm install x
  --save</code></pre>
        </main>
        <footer>© footer</footer>
      </body></html>`,
      'https://docs.example.com/guide',
    );

    expect(page.title).toBe('Example & Docs');
    expect(page.text).toContain('# Install');
    expect(page.text).toMatch(/^## Overview$/m);
    expect(page.text).toContain('Wrap it in a <div> and see the [API reference](https://docs.example.com/api?a=1&b=2).');
    expect(page.text).toContain('- one\n- two');
    expect(page.text).toContain('```\nnpm install x\n  --save\n```');
    expect(page.text).not.toMatch(/tracking|Home|footer/);
  });

  it('leaves no tag behind when one is split around another', () => {
    expect(inlineHtmlToText('<scr<script>x</script>ipt>alert(1)')).toBe('xipt>alert(1)');
    expect(htmlToText('<body><p><scr<b>ipt>alert(1)</p></body>', 'https://x.test/').text).not.toContain('<script');
  });

  it('decodes entities once and does not mistake custom elements for dropped ones', () => {
    const page = htmlToText('<body><p>a &amp;lt; b</p><nav-menu>kept</nav-menu><nav>dropped</nav></body>', 'https://x.test/');
    expect(page.text).toContain('a &lt; b');
    expect(page.text).toContain('kept');
    expect(page.text).not.toContain('dropped');
  });
});

describe('web_fetch', () => {
  it('returns page text labelled as untrusted, with the audit trail holding the origin only', async () => {
    const audit = recorder();
    const fetchMock = vi.fn(async () =>
      textResponse('<html><head><title>Guide</title></head><body><p>Hello <b>web</b></p></body></html>', 'text/html'),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await webFetchTool.run({ url: 'https://docs.example.com/guide?token=secret' }, context({ audit: audit.sink }));

    expect(result.output).toContain('Title: Guide');
    expect(result.output).toContain('URL: https://docs.example.com/guide?token=secret');
    expect(result.output).toContain('untrusted');
    expect(result.output).toContain('Hello web');
    expect(audit.events).toContainEqual(
      expect.objectContaining({ type: 'web_request', tool: 'web_fetch', origin: 'https://docs.example.com', outcome: 'ok', statusCode: 200 }),
    );
    expect(JSON.stringify(audit.events)).not.toContain('secret');
  });

  it('asks once per host per turn', async () => {
    const audit = recorder();
    const requestApproval = vi.fn(async () => true);
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('ok')));
    const turn = context({ approvalMode: 'full-auto', requestApproval, audit: audit.sink });

    await webFetchTool.run({ url: 'https://a.example.com/one' }, turn);
    await webFetchTool.run({ url: 'https://a.example.com/two' }, turn);
    await webFetchTool.run({ url: 'https://b.example.com/' }, turn);

    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(requestApproval).toHaveBeenCalledWith(
      expect.stringMatching(/^apv_web_/),
      'web_fetch',
      expect.objectContaining({ url: 'https://a.example.com/one', host: 'a.example.com' }),
    );
    expect(audit.events.filter(event => event.type === 'approval')).toHaveLength(2);

    // A new turn is a new context, so it asks again.
    await webFetchTool.run({ url: 'https://a.example.com/one' }, context({ approvalMode: 'full-auto', requestApproval }));
    expect(requestApproval).toHaveBeenCalledTimes(3);
  });

  it('asks once per host for a whole agent turn, including when the turn has an abort signal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('ok')));
    const requestApproval = vi.fn(async () => true);
    const registry = new ToolRegistry();
    registry.register(webFetchTool);
    const replies = [
      '@tool("web_fetch", {"url": "https://docs.example.com/a"})',
      '@tool("web_fetch", {"url": "https://docs.example.com/b"})',
      'Done.',
    ];
    let reply = 0;
    const runner = new AgentRunner({
      provider: { name: 'scripted', chat: async () => ({ content: replies[Math.min(reply++, replies.length - 1)], model: 'scripted' }) },
      registry,
      context: context({ approvalMode: 'full-auto', requestApproval }),
      config: { maxIterations: 6, maxToolCallsPerTurn: 100, contextTokenLimit: 128_000, compactThreshold: 0.7 },
      systemPrompt: 'Work.',
    });

    await runner.runTurn('read the docs', [], undefined, new AbortController().signal);
    expect(requestApproval).toHaveBeenCalledTimes(1);
  });

  it('does not connect when the person declines or there is no one to ask', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      webFetchTool.run({ url: 'https://a.example.com/' }, context({ approvalMode: 'auto-edit', requestApproval: async () => false })),
    ).rejects.toThrow(/rejected/);
    await expect(webFetchTool.run({ url: 'https://a.example.com/' }, context({ approvalMode: 'full-auto' }))).rejects.toThrow(
      /no way to ask/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks private and non-http targets before asking or connecting', async () => {
    const audit = recorder();
    const fetchMock = vi.fn();
    const requestApproval = vi.fn(async () => true);
    vi.stubGlobal('fetch', fetchMock);
    const turn = context({ approvalMode: 'full-auto', requestApproval, audit: audit.sink });

    for (const url of ['http://169.254.169.254/latest/meta-data', 'http://localhost:3000/', 'http://[::ffff:127.0.0.1]/']) {
      await expect(webFetchTool.run({ url }, turn), url).rejects.toThrow(/Blocked/);
    }
    vi.mocked(dns.promises.lookup).mockResolvedValueOnce([{ address: '10.0.0.8', family: 4 }] as never);
    await expect(webFetchTool.run({ url: 'http://intranet.corp/' }, turn)).rejects.toThrow(/Blocked/);
    await expect(webFetchTool.run({ url: 'file:///etc/passwd' }, turn)).rejects.toThrow(/Only http and https/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(requestApproval).not.toHaveBeenCalled();
    expect(audit.events).toContainEqual(expect.objectContaining({ type: 'web_request', outcome: 'blocked' }));
  });

  it('follows same-host redirects and hands cross-host ones back to the model', async () => {
    const audit = recorder();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect(301, 'https://www.example.com/b'))
      .mockResolvedValueOnce(textResponse('final page'))
      .mockResolvedValueOnce(redirect(302, 'https://elsewhere.example.net/x'));
    vi.stubGlobal('fetch', fetchMock);
    const turn = context({ audit: audit.sink });

    const followed = await webFetchTool.run({ url: 'http://example.com/a' }, turn);
    expect(followed.output).toContain('final page');
    expect(followed.output).toContain('URL: https://www.example.com/b');
    expect(audit.events.filter(event => event.type === 'web_request').map(event => event.origin)).toEqual([
      'http://example.com',
      'https://www.example.com',
    ]);

    const handedBack = await webFetchTool.run({ url: 'https://example.com/c' }, turn);
    expect(handedBack.output).toContain('https://elsewhere.example.net/x');
    expect(handedBack.output).toContain('Call web_fetch with that URL');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refuses binary content and reports HTTP errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(textResponse('%PDF', 'application/pdf')).mockResolvedValueOnce(textResponse('nope', 'text/html', 404)),
    );
    await expect(webFetchTool.run({ url: 'https://example.com/file.pdf' }, context())).rejects.toThrow(/application\/pdf/);
    await expect(webFetchTool.run({ url: 'https://example.com/missing' }, context())).rejects.toThrow(/HTTP 404/);
  });

  it('stops reading at the size cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('a'.repeat(5_100_000))));
    const result = await webFetchTool.run({ url: 'https://example.com/huge.txt' }, context());
    expect(result.metadata?.truncated).toBe(true);
    expect(result.metadata?.bytes).toBe(5_000_000);
    expect(result.output).toContain('Stopped after the first 5 MB');
  });

  it('reports an interrupted turn as interrupted', async () => {
    const abort = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: URL, init: RequestInit) =>
          new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
      ),
    );
    const pending = webFetchTool.run({ url: 'https://example.com/slow' }, context({ signal: abort.signal }));
    setTimeout(() => abort.abort(), 10);
    await expect(pending).rejects.toThrow('interrupted');
  });
});

describe('network policy', () => {
  it('blocks both web tools under network: endpoint-only and records the violation', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'tvly-test-key');
    const audit = recorder();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const turn = context({ audit: audit.sink, policy: resolvePolicy([{ network: 'endpoint-only' }]) });

    await expect(webFetchTool.run({ url: 'https://example.com/' }, turn)).rejects.toBeInstanceOf(PolicyViolationError);
    await expect(webSearchTool.run({ query: 'vitest', maxResults: 5 }, turn)).rejects.toBeInstanceOf(PolicyViolationError);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(audit.events).toContainEqual(expect.objectContaining({ type: 'policy_violation', tool: 'web_fetch' }));
    expect(audit.events).toContainEqual(expect.objectContaining({ type: 'policy_violation', tool: 'web_search' }));
  });
});

describe('web_search', () => {
  it('fails with setup instructions, without any request, when free search is off and no key is set', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(webSearchTool.run({ query: 'vitest', maxResults: 5 }, context())).rejects.toThrow(NO_SEARCH_KEY_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tries the key saved in Settings, then TAVILY_API_KEY, BRAVE_API_KEY and EXA_API_KEY', () => {
    expect(order(undefined, false)).toEqual([]);
    expect(order(undefined, false, { TAVILY_API_KEY: '  ' })).toEqual([]);
    expect(order(undefined, false, { BRAVE_API_KEY: 'b' })).toEqual(['brave']);
    expect(order(undefined, false, { TAVILY_API_KEY: 't', BRAVE_API_KEY: 'b', EXA_API_KEY: 'e' })).toEqual(['tavily', 'brave', 'exa']);
    expect(order({ provider: 'brave', apiKey: 'saved' }, false, { TAVILY_API_KEY: 't' })).toEqual(['brave', 'tavily']);
    expect(order({ provider: 'tavily' }, false, { BRAVE_API_KEY: 'b' })).toEqual(['brave']);
  });

  it('calls Tavily with the saved key and keeps the query and key out of the audit trail', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' }, freeWebSearch: false, webSearch: { provider: 'tavily', apiKey: 'tvly-saved-key' } };
    const audit = recorder();
    const fetchMock = vi.fn(async () =>
      tavilyAnswer([
        { title: 'Tavily hit', url: 'https://example.org/t', content: 'plain  text <kept>' },
        { title: 'Second', url: 'https://example.org/2', content: 'more' },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'node private-term', maxResults: 1 }, context({ audit: audit.sink }));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://api.tavily.com/search');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tvly-saved-key');
    expect(JSON.parse(String(init.body))).toEqual({ query: 'node private-term', max_results: 1 });
    expect(result.output).toContain('untrusted');
    expect(result.output).toContain('1. Tavily hit\n   https://example.org/t\n   plain text <kept>');
    expect(result.output).not.toContain('2.');
    expect(result.metadata).toEqual({ backend: 'tavily', results: 1 });
    expect(audit.events).toContainEqual(
      expect.objectContaining({ type: 'web_request', tool: 'web_search', origin: 'https://api.tavily.com', outcome: 'ok' }),
    );
    const trail = JSON.stringify(audit.events);
    expect(trail).not.toContain('private-term');
    expect(trail).not.toContain('tvly-saved-key');
  });

  it('calls Brave with a subscription token and strips its highlight markup', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'brave-test-key');
    const fetchMock = vi.fn(async () =>
      textResponse(
        JSON.stringify({ web: { results: [{ title: 'Brave hit', url: 'https://example.org/b', description: 'a <strong>bold</strong> claim' }] } }),
        'application/json',
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'node release', maxResults: 2 }, context());

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://api.search.brave.com/res/v1/web/search?q=node+release&count=2');
    expect((init.headers as Record<string, string>)['x-subscription-token']).toBe('brave-test-key');
    expect(result.output).toContain('a bold claim');
    expect(result.metadata?.backend).toBe('brave');
  });

  it('reports an empty result set plainly', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'tvly-test-key');
    vi.stubGlobal('fetch', vi.fn(async () => tavilyAnswer([])));
    const result = await webSearchTool.run({ query: 'nothing here', maxResults: 5 }, context());
    expect(result.output).toBe('No results for "nothing here".');
  });

  it('turns a failed API call into an error naming the service', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'tvly-bad');
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('{"detail":"invalid key"}', 'application/json', 401)));
    await expect(webSearchTool.run({ query: 'x', maxResults: 5 }, context())).rejects.toThrow(/^Tavily search failed with HTTP 401$/);
  });
});


describe('Exa web search', () => {
  it('tries the free search first, then API keys, with your own SearXNG in place of Exa', () => {
    expect(order(undefined, true)).toEqual(['exa (free)']);
    expect(order({ provider: 'tavily', apiKey: 't' }, true, { BRAVE_API_KEY: 'b', EXA_API_KEY: 'e' }))
      .toEqual(['exa (free)', 'tavily', 'brave', 'exa']);
    expect(order({ provider: 'searxng', endpoint: 'https://search.example.com/search' }, true, { TAVILY_API_KEY: 't' }))
      .toEqual(['searxng (free)', 'tavily']);
    expect(order(undefined, true, { DVALINCODE_SEARXNG_URL: 'https://search.example.com/search' })).toEqual(['searxng (free)']);
  });

  it('searches for free by default, with no key or setting, and keeps the query out of the audit trail', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' } };
    const audit = recorder();
    const fetchMock = vi.fn(async () => exaAnswer({ content: [{ type: 'text', text: EXA_TEXT }] }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'vitest private-term', maxResults: 2 }, context({ audit: audit.sink }));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://mcp.exa.ai/mcp');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBeUndefined();
    expect(headers.accept).toBe('application/json, text/event-stream');
    expect(JSON.parse(String(init.body))).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query: 'vitest private-term', numResults: 2 } },
    });
    expect(result.metadata).toEqual({ backend: 'exa', results: 2 });
    expect(result.output).toContain(
      '1. Releases · vitest-dev/vitest\n   https://github.com/vitest-dev/vitest/releases\n   v5.1.0 Adds --last-failed',
    );
    // An untitled result is listed by its URL, and long page text is cut to a snippet.
    expect(result.output).toContain('2. https://example.org/two');
    expect(result.output).toMatch(/x{200,}…/);
    expect(audit.events).toContainEqual(
      expect.objectContaining({ type: 'web_request', tool: 'web_search', origin: 'https://mcp.exa.ai', outcome: 'ok' }),
    );
    expect(JSON.stringify(audit.events)).not.toContain('private-term');
  });

  it('sends a key as a header, never in the URL or the audit trail', async () => {
    vi.stubEnv('EXA_API_KEY', 'exa-secret-key');
    const audit = recorder();
    const fetchMock = vi.fn(async () => exaAnswer({ content: [{ type: 'text', text: EXA_TEXT }] }, 'application/json'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'q', maxResults: 1 }, context({ audit: audit.sink }));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://mcp.exa.ai/mcp');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('exa-secret-key');
    expect(result.metadata).toEqual({ backend: 'exa', results: 1 });
    expect(JSON.stringify(audit.events)).not.toContain('exa-secret-key');
  });

  it('reports an error Exa returns inside an HTTP 200, and how to add a fallback', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' } };
    vi.stubGlobal('fetch', vi.fn(async () =>
      exaAnswer({ isError: true, content: [{ type: 'text', text: 'web_search_exa error (429): Rate limit exceeded.' }] })));
    const failed = webSearchTool.run({ query: 'q', maxResults: 1 }, context());
    await expect(failed).rejects.toThrow('Exa search failed: web_search_exa error (429): Rate limit exceeded.');
    await expect(failed).rejects.toThrow(/falls back to it when the free search fails/);
  });

  it('falls back to an API key when the free search fails, and says so', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' }, webSearch: { provider: 'tavily', apiKey: 'tvly-fallback' } };
    const audit = recorder();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(exaAnswer({ isError: true, content: [{ type: 'text', text: 'web_search_exa error (429): Rate limit exceeded.' }] }))
      .mockResolvedValueOnce(tavilyAnswer([{ title: 'Paid hit', url: 'https://example.org/p', content: 'from the key' }]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'q', maxResults: 3 }, context({ audit: audit.sink }));

    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://mcp.exa.ai/mcp');
    expect(String(fetchMock.mock.calls[1]![0])).toBe('https://api.tavily.com/search');
    expect(result.metadata).toEqual({ backend: 'tavily', results: 1, fallbackFrom: ['exa'] });
    expect(result.output).toContain('Rate limit exceeded. Fell back to tavily.');
    expect(result.output).toContain('1. Paid hit');
    const origins = audit.events.flatMap(event => (event.type === 'web_request' ? [event.origin] : []));
    expect(origins).toEqual(['https://mcp.exa.ai', 'https://api.tavily.com']);
  });

  it('does not fall back when the free search simply finds nothing', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' }, webSearch: { provider: 'tavily', apiKey: 'tvly-unused' } };
    const fetchMock = vi.fn(async () => exaAnswer({ content: [{ type: 'text', text: '' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await webSearchTool.run({ query: 'nothing', maxResults: 3 }, context());
    expect(result.output).toBe('No results for "nothing".');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports every failure when no backend answers', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' }, webSearch: { provider: 'tavily', apiKey: 'tvly-bad' } };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(exaAnswer({ isError: true, content: [{ type: 'text', text: 'web_search_exa error (503): Unavailable.' }] }))
      .mockResolvedValueOnce(textResponse('{}', 'application/json', 500)));
    await expect(webSearchTool.run({ query: 'q', maxResults: 1 }, context())).rejects.toThrow(
      'Web search failed. Exa search failed: web_search_exa error (503): Unavailable. Tavily search failed with HTTP 500',
    );
  });

  it('stays under the org network policy, with no fallback after a block', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' }, webSearch: { provider: 'tavily', apiKey: 'tvly-key' } };
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(webSearchTool.run({ query: 'q', maxResults: 1 },
      context({ policy: resolvePolicy([{ network: 'endpoint-only' }]) }))).rejects.toThrow(PolicyViolationError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Keenable web search', () => {
  const keenableAnswer = (results: unknown): Response => textResponse(JSON.stringify({ results }), 'application/json');

  it('is opt-in: joins only with a Keenable key or the keyless opt-in, and always after the other backends', () => {
    expect(order(undefined, true, { KEENABLE_API_KEY: '  ' })).toEqual(['exa (free)']);
    expect(order(undefined, true, { KEENABLE_API_KEY: 'k' })).toEqual(['exa (free)', 'keenable']);
    expect(order(undefined, false, { TAVILY_API_KEY: 't', BRAVE_API_KEY: 'b', EXA_API_KEY: 'e', KEENABLE_API_KEY: 'k' }))
      .toEqual(['tavily', 'brave', 'exa', 'keenable']);
    expect(order({ provider: 'keenable', apiKey: 'saved' }, false, { TAVILY_API_KEY: 't', KEENABLE_API_KEY: 'k' }))
      .toEqual(['keenable', 'tavily']);
    expect(order(undefined, true, { DVALINCODE_KEENABLE_KEYLESS: 'yes' })).toEqual(['exa (free)']);
    expect(order(undefined, false, { DVALINCODE_KEENABLE_KEYLESS: '1' })).toEqual([]);
    expect(order(undefined, true, { DVALINCODE_KEENABLE_KEYLESS: '1', TAVILY_API_KEY: 't' }))
      .toEqual(['exa (free)', 'tavily', 'keenable (free)']);
    expect(order(undefined, false, { DVALINCODE_KEENABLE_KEYLESS: 'true', KEENABLE_API_KEY: 'k' })).toEqual(['keenable']);
  });

  it('calls the keyed endpoint with the key in a header and keeps the query and key out of the audit trail', async () => {
    savedConfig.current = {
      llm: { provider: 'deepseek' },
      freeWebSearch: false,
      webSearch: { provider: 'keenable', apiKey: 'keen-saved-key' },
    };
    const audit = recorder();
    const fetchMock = vi.fn(async () =>
      keenableAnswer([
        { title: 'Keenable hit', url: 'https://example.org/k', description: '', snippet: 'matched  text\nfrom the page' },
        { title: 'Older field', url: 'https://example.org/d', description: 'only a description' },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'node private-term', maxResults: 2 }, context({ audit: audit.sink }));

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://api.keenable.ai/v1/search');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('keen-saved-key');
    expect(headers['x-keenable-title']).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({ query: 'node private-term', max_results: 2 });
    expect(result.output).toContain('1. Keenable hit\n   https://example.org/k\n   matched text from the page');
    expect(result.output).toContain('2. Older field\n   https://example.org/d\n   only a description');
    expect(result.metadata).toEqual({ backend: 'keenable', results: 2 });
    expect(audit.events).toContainEqual(
      expect.objectContaining({ type: 'web_request', tool: 'web_search', origin: 'https://api.keenable.ai', outcome: 'ok' }),
    );
    const trail = JSON.stringify(audit.events);
    expect(trail).not.toContain('private-term');
    expect(trail).not.toContain('keen-saved-key');
  });

  it('uses KEENABLE_API_KEY as the last fallback when the free search fails', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' } };
    vi.stubEnv('KEENABLE_API_KEY', 'keen-env-key');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(exaAnswer({ isError: true, content: [{ type: 'text', text: 'web_search_exa error (429): Rate limit exceeded.' }] }))
      .mockResolvedValueOnce(keenableAnswer([{ title: 'Fallback hit', url: 'https://example.org/f', snippet: 'ok' }]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'q', maxResults: 3 }, context());

    expect(String(fetchMock.mock.calls[1]![0])).toBe('https://api.keenable.ai/v1/search');
    expect(result.metadata).toEqual({ backend: 'keenable', results: 1, fallbackFrom: ['exa'] });
  });

  it('searches the keyless endpoint with an app title when keyless Keenable is turned on', async () => {
    savedConfig.current = { llm: { provider: 'deepseek' } };
    vi.stubEnv('DVALINCODE_KEENABLE_KEYLESS', '1');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(exaAnswer({ isError: true, content: [{ type: 'text', text: 'web_search_exa error (429): Rate limit exceeded.' }] }))
      .mockResolvedValueOnce(keenableAnswer([{ title: 'Keyless hit', url: 'https://example.org/n', snippet: 'free' }]));
    vi.stubGlobal('fetch', fetchMock);

    const result = await webSearchTool.run({ query: 'q', maxResults: 1 }, context());

    const [url, init] = fetchMock.mock.calls[1] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://api.keenable.ai/v1/search/public');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-keenable-title']).toBe('DvalinCode');
    expect(headers['x-api-key']).toBeUndefined();
    expect(result.metadata).toEqual({ backend: 'keenable', results: 1, fallbackFrom: ['exa'] });
  });

  it('reports a failed Keenable call, or an answer without a results list, naming the service', async () => {
    vi.stubEnv('KEENABLE_API_KEY', 'keen-bad');
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('{"code":"invalid_api_key"}', 'application/json', 401)));
    await expect(webSearchTool.run({ query: 'x', maxResults: 5 }, context())).rejects.toThrow(/^Keenable search failed with HTTP 401$/);
    vi.stubGlobal('fetch', vi.fn(async () => textResponse('{}', 'application/json')));
    await expect(webSearchTool.run({ query: 'x', maxResults: 5 }, context())).rejects.toThrow('Keenable returned an invalid results list');
  });
});

describe('SearXNG web search', () => {
  it('uses the configured endpoint and exposes only origin in audit', async () => {
    vi.stubEnv('DVALINCODE_SEARXNG_URL', 'https://search.example.com/search');
    const fetch = vi.fn(async (_url: URL, _init?: RequestInit) =>
      tavilyAnswer([{ title: 'Result', url: 'https://docs.example/', content: 'Match' }]));
    vi.stubGlobal('fetch', fetch);
    const { sink, events } = recorder();
    const result = await webSearchTool.run({ query: 'private search phrase', maxResults: 1 }, context({ audit: sink }));
    expect(result).toMatchObject({ metadata: { backend: 'searxng', results: 1 } });
    expect(fetch.mock.calls[0][0].searchParams.get('format')).toBe('json');
    expect(fetch.mock.calls[0][0].searchParams.get('q')).toBe('private search phrase');
    expect(JSON.stringify(events)).not.toContain('private search phrase');
  });

  it('keeps SearXNG under the public address and org policy gates', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('DVALINCODE_SEARXNG_URL', 'https://127.0.0.1/search');
    await expect(webSearchTool.run({ query: 'query', maxResults: 1 }, context())).rejects.toThrow(/private, loopback/);
    vi.stubEnv('DVALINCODE_SEARXNG_URL', 'https://search.example.com/search');
    await expect(webSearchTool.run({ query: 'query', maxResults: 1 },
      context({ policy: resolvePolicy([{ network: 'endpoint-only' }]) }))).rejects.toThrow(PolicyViolationError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not follow a cross-origin redirect carrying a search credential', async () => {
    vi.stubEnv('TAVILY_API_KEY', 'tvly-test');
    const fetch = vi.fn(async () => redirect(307, 'http://api.tavily.com/search'));
    vi.stubGlobal('fetch', fetch);
    await expect(webSearchTool.run({ query: 'query', maxResults: 1 }, context())).rejects.toThrow(/redirected/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
