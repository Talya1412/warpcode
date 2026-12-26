// Standalone OAuth authorization_code + PKCE login for a remote MCP server.
// Registers a dynamic client, opens the browser for consent, captures the
// localhost redirect, exchanges the code, and writes a token file compatible
// with the oauth.js token provider.
// Usage: node oauth-login.js <serverName> <serverUrl> [port]
import http from 'node:http';
import crypto from 'node:crypto';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { exec as cpExec } from 'node:child_process';

const [serverName, serverUrl, portArg] = process.argv.slice(2);
if (!serverName || !serverUrl) {
    console.error('usage: node oauth-login.js <serverName> <serverUrl> [port]');
    process.exit(1);
}
const PORT = Number(portArg || 8765);
const origin = new URL(serverUrl).origin;
const redirectUri = `http://127.0.0.1:${PORT}/callback`;
const outDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'oauth');

const meta = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
console.log('auth server metadata OK. endpoints:', meta.authorization_endpoint, '|', meta.token_endpoint);

// 1. Dynamic client registration
const regRes = await fetch(meta.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
        client_name: 'codemode-mcp (local)',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
    }),
});
if (!regRes.ok) {
    console.error('client registration failed:', regRes.status, (await regRes.text()).slice(0, 200));
    process.exit(1);
}
const client = await regRes.json();
console.log('client registered. id length:', String(client.client_id || '').length);

// 2. PKCE + state
const verifier = crypto.randomBytes(48).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const state = crypto.randomBytes(16).toString('base64url');

// 3. Localhost listener waits for the redirect
const codePromise = new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
        if (u.pathname !== '/callback') { res.end('ok'); return; }
        if (u.searchParams.get('state') !== state) {
            res.end('state mismatch'); reject(new Error('state mismatch')); return;
        }
        const err = u.searchParams.get('error');
        if (err) { res.end('error: ' + err); reject(new Error('oauth error: ' + err)); return; }
        const code = u.searchParams.get('code');
        res.end('<h3>Login OK — ban co the dong tab nay / you can close this tab.</h3>');
        server.close();
        resolve(code);
    });
    server.listen(PORT, '127.0.0.1', () => {
        const authUrl = new URL(meta.authorization_endpoint);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('client_id', client.client_id);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('state', state);
        authUrl.searchParams.set('resource', serverUrl);
        console.log('OPENING_BROWSER_FOR_CONSENT');
        console.log('auth url:', authUrl.href.slice(0, 120) + '...');
        cpExec(`cmd /c start "" "${authUrl.href.replace(/"/g, '')}"`);
    });
    setTimeout(() => { server.close(); reject(new Error('timeout waiting for consent (3min)')); }, 180000);
});

const code = await codePromise;
console.log('got authorization code, exchanging...');

// 4. Exchange code for tokens
const tokenRes = await fetch(meta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
    }),
});
if (!tokenRes.ok) {
    console.error('token exchange failed:', tokenRes.status, (await tokenRes.text()).slice(0, 200));
    process.exit(1);
}
const t = await tokenRes.json();
await mkdir(outDir, { recursive: true });
const out = {
    server_name: serverName,
    url: serverUrl,
    client_id: client.client_id,
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (t.expires_in ?? 3600),
};
const fp = path.join(outDir, `${serverName}.json`);
await writeFile(fp, JSON.stringify(out, null, 2));
console.log('TOKENS_SAVED to', fp, '| expires_in:', t.expires_in, '| has refresh:', !!t.refresh_token);
process.exit(0);
