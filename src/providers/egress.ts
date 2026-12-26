import { isIP } from 'node:net';
import { checkEgress, permissivePolicy, PolicyViolationError } from '../core/policy.js';
import { isPublicAddress } from '../core/webEgress.js';
import type { ChatRequest } from './types.js';

const MAX_REDIRECTS = 5;

export async function governedProviderFetch(
  target: string,
  init: RequestInit,
  request: ChatRequest,
  provider: string,
  configuredBaseUrl: string,
  model: string,
): Promise<Response> {
  const policy = request.runtime?.policy ?? permissivePolicy();
  const audit = request.runtime?.audit;
  const configuredOrigin = parseOrigin(configuredBaseUrl);
  let current = new URL(target);
  let currentInit = { ...init, redirect: 'manual' as const };
  const started = Date.now();

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const isConfiguredEndpoint = current.origin === configuredOrigin;
    const decision = checkEgress(policy, isConfiguredEndpoint);
    if (!decision.allowed) {
      audit?.append({
        type: 'provider_request',
        provider,
        model,
        origin: current.origin,
        outcome: 'blocked',
        durationMs: Date.now() - started,
      });
      audit?.append({
        type: 'policy_violation',
        rule: decision.rule,
        tool: 'provider',
        target: current.origin,
      });
      throw new PolicyViolationError('provider', decision.rule, current.origin);
    }
    assertProviderUrlAllowed(current, configuredOrigin);

    let response: Response;
    try {
      // Provider endpoints are validated before each request and redirect.
      response = await fetch(current, currentInit);
    } catch (error) {
      audit?.append({
        type: 'provider_request',
        provider,
        model,
        origin: current.origin,
        outcome: 'error',
        durationMs: Date.now() - started,
      });
      throw error;
    }

    if (!isRedirect(response.status)) {
      audit?.append({
        type: 'provider_request',
        provider,
        model,
        origin: current.origin,
        outcome: response.ok ? 'ok' : 'error',
        durationMs: Date.now() - started,
        statusCode: response.status,
      });
      return response;
    }

    if (request.singleAttempt) {
      await response.body?.cancel().catch(() => undefined);
      audit?.append({ type: 'provider_request', provider, model, origin: current.origin,
        outcome: 'blocked', durationMs: Date.now() - started, statusCode: response.status });
      throw new Error('Provider redirect blocked for a budgeted request');
    }
    const location = response.headers.get('location');
    if (!location) {
      audit?.append({
        type: 'provider_request',
        provider,
        model,
        origin: current.origin,
        outcome: 'error',
        durationMs: Date.now() - started,
        statusCode: response.status,
      });
      throw new Error(`Provider redirect ${response.status} did not include a Location header`);
    }
    if (redirects === MAX_REDIRECTS) {
      throw new Error(`Provider exceeded ${MAX_REDIRECTS} redirects`);
    }

    const next = new URL(location, current);
    await response.body?.cancel().catch(() => undefined);
    currentInit = redirectInit(response.status, currentInit, current, next);
    current = next;
  }

  throw new Error('Provider redirect handling failed');
}

function parseOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    throw new Error(`Invalid provider base URL: ${value}`);
  }
}

function assertProviderUrlAllowed(url: URL, configuredOrigin: string): void {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Blocked provider URL: unsupported protocol ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error('Blocked provider URL: embedded credentials are not allowed');
  }

  const scope = classifyHost(url.hostname);
  if (scope === 'public') return;
  if (scope === 'loopback' && url.origin === configuredOrigin) return;
  if (allowPrivateProviderUrls() && url.origin === configuredOrigin) return;

  throw new Error(`Blocked provider URL: ${url.origin} targets a restricted network address`);
}

function allowPrivateProviderUrls(): boolean {
  const value = process.env.DVALINCODE_ALLOW_PRIVATE_PROVIDER_URLS?.toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function classifyHost(hostname: string): 'public' | 'loopback' | 'private' {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (!host) return 'private';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';

  // A DNS name, not an IP literal: fetch resolves it itself, and its string
  // shape says nothing about the address it resolves to, so classify it as
  // public and leave the per-request egress policy to decide.
  if (isIP(host) === 0) return 'public';

  // An IP literal. Decide on the parsed address, never on the string shape, so
  // that IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1), NAT64 and 6to4 forms cannot
  // carry a loopback or private target past the guard the way the old
  // shape-based rules let them: those embed an IPv4 address that the kernel
  // still routes to, but spell it in hex groups that matched none of the rules.
  if (isPublicAddress(host)) return 'public';
  if (host === '::1' || /^127\./.test(host)) return 'loopback';
  return 'private';
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function redirectInit(
  status: number,
  init: RequestInit & { redirect: 'manual' },
  previous: URL,
  next: URL,
): RequestInit & { redirect: 'manual' } {
  const headers = new Headers(init.headers);
  if (previous.origin !== next.origin) {
    headers.delete('authorization');
    headers.delete('x-api-key');
    headers.delete('cookie');
    headers.delete('proxy-authorization');
  }
  if (status === 303 || ((status === 301 || status === 302) && init.method?.toUpperCase() === 'POST')) {
    headers.delete('content-length');
    headers.delete('content-type');
    return { ...init, method: 'GET', body: undefined, headers };
  }
  return { ...init, headers };
}
