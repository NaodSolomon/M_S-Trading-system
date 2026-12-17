// MC-EMAIL-GMAIL-001: owner authorization utility. Synthetic client values; the token endpoint is a stub and the "browser"
// is this test calling the 127.0.0.1 listener. No Google request, no real credential file.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { authorize, main, parseClient, pkceChallenge, SCOPE } from '../../scripts/gmail-authorize.mjs';

const CLIENT_ID = '123456789012-synthetic0abc.apps.googleusercontent.com';
const CLIENT_SECRET = 'SYNTHETIC-client-secret-value';
const REFRESH = 'SYNTHETIC-refresh-token-0123456789';
const CODE = 'SYNTHETIC-auth-code-4/0abc';
const file = (o: Record<string, unknown> = {}) => JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: 'https://oauth2.googleapis.com/token', ...o } });
const tokenOk = (extra: Record<string, unknown> = {}) => async () => new Response(JSON.stringify({ access_token: 'SYNTHETIC-access', refresh_token: REFRESH, scope: SCOPE, expires_in: 3599, ...extra }), { status: 200 });

/** Plays the browser: follows the redirect to the loopback listener with the given code/state. */
const browser = (mutate: (u: URL, consent: URL) => void = () => {}) => async (consentUrl: string) => {
  const consent = new URL(consentUrl);
  const back = new URL(consent.searchParams.get('redirect_uri')!);
  back.searchParams.set('code', CODE);
  back.searchParams.set('state', consent.searchParams.get('state')!);
  mutate(back, consent);
  await fetch(back);
};

describe('gmail-authorize: client file', () => {
  it('accepts only a Desktop app client with official endpoints; messages never echo values', () => {
    expect(parseClient(file())).toEqual({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    expect(() => parseClient(JSON.stringify({ web: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET } }))).toThrow(/Web application.*Desktop app/);
    expect(() => parseClient('{}')).toThrow(/Desktop app/);
    expect(() => parseClient('not json')).toThrow(/not valid JSON/);
    for (const o of [{ auth_uri: 'https://evil.example/auth' }, { token_uri: 'https://evil.example/token' }])
      expect(() => parseClient(file(o))).toThrow(/official Google endpoint/);
    try {
      parseClient(file({ token_uri: 'https://evil.example/token' }));
    } catch (e) {
      expect(String(e)).not.toContain(CLIENT_SECRET);
    }
  });
});

describe('gmail-authorize: loopback consent flow', () => {
  it('consent URL: gmail.send only, offline, consent, PKCE S256 with a correct challenge, random state, loopback redirect; code exchanged with the verifier', async () => {
    let consent!: URL;
    let exchange!: URLSearchParams;
    const r = await authorize(parseClient(file()), {
      log: () => {},
      open: browser((_u, c) => (consent = c)),
      fetchImpl: (async (url: string, init: RequestInit) => {
        expect(url).toBe('https://oauth2.googleapis.com/token');
        exchange = new URLSearchParams(String(init.body));
        return tokenOk()();
      }) as typeof fetch,
    });
    expect(r).toEqual({ refreshToken: REFRESH });
    expect(consent.origin + consent.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const p = consent.searchParams;
    expect(p.get('scope')).toBe('https://www.googleapis.com/auth/gmail.send');
    expect([p.get('access_type'), p.get('prompt'), p.get('code_challenge_method'), p.get('response_type')]).toEqual(['offline', 'consent', 'S256', 'code']);
    expect(p.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(p.get('state')!.length).toBeGreaterThanOrEqual(32);
    expect(exchange.get('code')).toBe(CODE);
    expect(exchange.get('grant_type')).toBe('authorization_code');
    expect(exchange.get('redirect_uri')).toBe(p.get('redirect_uri'));
    const verifier = exchange.get('code_verifier')!;
    expect(p.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'); // RFC 7636 appendix B
  });

  it('a state mismatch is refused and nothing is exchanged', async () => {
    let exchanged = false;
    await expect(
      authorize(parseClient(file()), { log: () => {}, open: browser((u) => u.searchParams.set('state', 'forged')), fetchImpl: (async () => ((exchanged = true), tokenOk()())) as unknown as typeof fetch }),
    ).rejects.toThrow(/State mismatch/);
    expect(exchanged).toBe(false);
  });

  it('times out and closes the listener', async () => {
    let redirect = '';
    await expect(authorize(parseClient(file()), { log: () => {}, timeoutMs: 50, open: async (url: string) => void (redirect = new URL(url).searchParams.get('redirect_uri')!), fetchImpl: tokenOk() as unknown as typeof fetch })).rejects.toThrow(/Timed out/);
    await expect(fetch(redirect)).rejects.toThrow(); // nobody listens any more
  });

  it('a token wider than gmail.send is refused', async () => {
    await expect(authorize(parseClient(file()), { log: () => {}, open: browser(), fetchImpl: tokenOk({ scope: `${SCOPE} https://mail.google.com/` }) as unknown as typeof fetch })).rejects.toThrow(/more than the gmail.send scope/);
  });
});

describe('gmail-authorize: CLI output', () => {
  const run = async (argv: string[], fetchImpl = tokenOk(), isTTY = false) => {
    const lines: string[] = [];
    const out: string[] = [];
    const files: Record<string, string> = {};
    const exit = await main(argv, {
      readFile: () => file(),
      writeFile: (p: string, d: string) => (files[p] = d),
      stdout: { isTTY, write: (s: string) => out.push(s) },
      log: (m: string) => lines.push(m),
      open: browser(),
      fetchImpl,
    });
    return { exit, log: lines.join('\n'), out: out.join(''), files };
  };

  it('--stdout pipes only the refresh token; the log never shows the secret, code or tokens', async () => {
    const r = await run(['client.json', '--stdout']);
    expect(r.exit).toBe(0);
    expect(r.out).toBe(REFRESH);
    expect(r.log).toMatch(/Refresh token received: yes/);
    for (const s of [CLIENT_SECRET, CODE, REFRESH, 'SYNTHETIC-access']) expect(r.log).not.toContain(s);
  });

  it('--out writes only to the named file; a terminal never receives a credential; missing refresh token is reported', async () => {
    const r = await run(['client.json', '--out', 'token.txt']);
    expect([r.exit, r.files['token.txt'], r.out]).toEqual([0, REFRESH, '']);
    expect((await run(['client.json', '--stdout'], tokenOk(), true)).exit).toBe(2);
    expect((await run(['client.json', '--print', 'client_secret'], tokenOk(), true)).exit).toBe(2);
    const piped = await run(['client.json', '--print', 'client_secret']);
    expect([piped.exit, piped.out]).toEqual([0, CLIENT_SECRET]);
    expect(piped.log).not.toContain(CLIENT_SECRET);
    const none = await run(['client.json', '--stdout'], tokenOk({ refresh_token: undefined }));
    expect([none.exit, none.out]).toEqual([1, '']);
    expect(none.log).toMatch(/no refresh token was received/);
    const denied = await run(['client.json', '--stdout'], async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: `bad ${CODE}` }), { status: 400 }));
    expect(denied.exit).toBe(1);
    expect(denied.log).toMatch(/invalid_grant/);
    expect(denied.log).not.toContain(CODE);
  });
});
