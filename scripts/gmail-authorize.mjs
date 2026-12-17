#!/usr/bin/env node
// MC-EMAIL-GMAIL-001: one-time owner authorization of the Gmail API transport (scope gmail.send only).
// Reads the founder's downloaded "Desktop app" OAuth client JSON, runs the loopback + PKCE consent flow on 127.0.0.1 and
// hands the refresh token ONLY to a new file (--out) or to stdout for a pipe into `wrangler secret put` (--stdout).
// Never prints the client secret, the authorization code or any token. No dependencies. See docs/runbooks/gmail-email-022.md.
//
//   node scripts/gmail-authorize.mjs <client.json> --stdout | npx wrangler secret put GMAIL_REFRESH_TOKEN --config <wrangler config>
//   node scripts/gmail-authorize.mjs <client.json> --out <new file>
//   node scripts/gmail-authorize.mjs <client.json> --print client_id|client_secret | npx wrangler secret put GMAIL_CLIENT_ID ...
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL, URLSearchParams } from 'node:url';

export const SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OFFICIAL_AUTH = new Set(['https://accounts.google.com/o/oauth2/auth', 'https://accounts.google.com/o/oauth2/v2/auth']);
const OFFICIAL_TOKEN = new Set(['https://oauth2.googleapis.com/token', 'https://accounts.google.com/o/oauth2/token']);
const DESKTOP = 'Create an OAuth client of type "Desktop app" (Google Cloud console > APIs & Services > Credentials) and download its JSON.';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const pkceChallenge = (verifier) => b64url(createHash('sha256').update(verifier).digest());
const code = (v) => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : 'other'); // provider error codes only, never descriptions

/** Validates the downloaded client file. Error messages never contain its values. */
export function parseClient(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`The file is not valid JSON. ${DESKTOP}`);
  }
  const c = json?.installed;
  if (!c) throw new Error(json?.web ? `This is a "Web application" client; it cannot be used here. ${DESKTOP}` : `This is not a Desktop app OAuth client file. ${DESKTOP}`);
  if (!OFFICIAL_AUTH.has(c.auth_uri) || !OFFICIAL_TOKEN.has(c.token_uri)) throw new Error('auth_uri or token_uri is not an official Google endpoint; refusing to continue.');
  if (typeof c.client_id !== 'string' || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(c.client_id)) throw new Error(`client_id is missing or malformed. ${DESKTOP}`);
  if (typeof c.client_secret !== 'string' || !c.client_secret) throw new Error(`client_secret is missing. ${DESKTOP}`);
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

export function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', reject).on('spawn', resolve).unref());
}

/**
 * Loopback consent flow. `fetchImpl` (token exchange) and `open` (browser) are injectable for tests.
 * Resolves { refreshToken } (null when Google did not return one); rejects with a sanitized message.
 */
export async function authorize(client, { fetchImpl = fetch, open = openBrowser, timeoutMs = 5 * 60_000, log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const url = `${AUTH_URL}?${new URLSearchParams({ client_id: client.clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', state })}`;
  let authCode;
  try {
    authCode = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for the Google consent (5 minutes). Nothing was saved; run the command again.')), timeoutMs);
      const finish = (res, ok, text, err, value) => {
        res.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(text);
        clearTimeout(timer);
        if (ok) resolve(value);
        else reject(new Error(err));
      };
      server.on('request', (req, res) => {
        const u = new URL(req.url ?? '/', redirectUri);
        if (u.pathname !== '/') return void res.writeHead(404, { connection: 'close' }).end();
        if (u.searchParams.get('state') !== state) return finish(res, false, 'Refused: state mismatch. Close this tab and run the command again.', 'State mismatch: the browser response was refused. Nothing was saved.');
        if (u.searchParams.get('error')) return finish(res, false, 'Authorization was not granted. You can close this tab.', `Authorization was not granted (${code(u.searchParams.get('error'))}).`);
        const c = u.searchParams.get('code');
        if (!c) return finish(res, false, 'No authorization code. Close this tab and run the command again.', 'No authorization code was returned.');
        finish(res, true, 'Authorization received. You can close this tab and return to the terminal.', null, c);
      });
      log('Opening the Google consent page. If no browser opens, open this address yourself:');
      log(url);
      Promise.resolve()
        .then(() => open(url))
        .catch(() => log('Could not open a browser automatically; open the address above.'));
    });
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
  let res;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: authCode, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, code_verifier: verifier }),
    });
  } catch {
    throw new Error('The token exchange could not reach Google (network). Run the command again.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || typeof body?.access_token !== 'string') throw new Error(`The token exchange failed (${body?.error ? code(body.error) : `http_${res.status}`}).`);
  if (typeof body.scope === 'string' && body.scope.split(' ').some((s) => s && s !== SCOPE)) throw new Error('Google granted more than the gmail.send scope; refused. Nothing was saved.');
  return { refreshToken: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null };
}

/** CLI. `io` is injectable for tests. Exit code 0 only when a refresh token was delivered (or --print succeeded). */
export async function main(argv, io = {}) {
  const { readFile = (p) => readFileSync(p, 'utf8'), writeFile = (p, d) => writeFileSync(p, d, { mode: 0o600, flag: 'wx' }), stdout = process.stdout, log = (m) => process.stderr.write(`${m}\n`), ...rest } = io;
  const [file, mode, arg] = argv;
  const usage = 'Usage: node scripts/gmail-authorize.mjs <desktop-client.json> (--stdout | --out <new file> | --print client_id|client_secret)';
  if (!file || !['--stdout', '--out', '--print'].includes(mode ?? '') || (mode !== '--stdout' && !arg)) return log(usage), 2;
  if (mode !== '--out' && stdout.isTTY) return log(`${mode} writes a credential to standard output: pipe it into "npx wrangler secret put ...", never to the screen.`), 2;
  let client;
  try {
    client = parseClient(readFile(file));
  } catch (e) {
    return log(e.code === 'ENOENT' ? 'The client file was not found.' : e.message), 1;
  }
  if (mode === '--print') {
    if (arg !== 'client_id' && arg !== 'client_secret') return log(usage), 2;
    stdout.write(arg === 'client_id' ? client.clientId : client.clientSecret);
    return log(`${arg} written to standard output (the pipe).`), 0;
  }
  try {
    const { refreshToken } = await authorize(client, { log, ...rest });
    if (!refreshToken) return log('Authorization succeeded, but no refresh token was received. Remove this app at https://myaccount.google.com/permissions and run the command again.'), 1;
    if (mode === '--out') writeFile(arg, refreshToken);
    else stdout.write(refreshToken);
    return log(`Authorization succeeded. Refresh token received: yes. Delivered to ${mode === '--out' ? 'the output file (delete it after wrangler secret put)' : 'standard output (the pipe)'}.`), 0;
  } catch (e) {
    return log(e.code === 'EEXIST' ? 'The output file already exists; choose a new file name.' : `Authorization failed: ${e.message}`), 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
