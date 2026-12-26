// OAuth token provider: reuses Devin's stored MCP OAuth tokens, self-refreshes when expired.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SELF_DIR = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'oauth');
const DEVIN_DIR = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'devin', 'mcp', 'oauth')
    : path.join(process.env.HOME || '', '.config', 'devin', 'mcp', 'oauth');
const OAUTH_DIRS = process.env.CODEMODE_OAUTH_DIR
    ? [process.env.CODEMODE_OAUTH_DIR]
    : [SELF_DIR, DEVIN_DIR];

const findTokenFile = async (serverName) => {
    for (const dir of OAUTH_DIRS) {
        const files = await readdir(dir).catch(() => []);
        for (const f of files.filter((x) => x.endsWith('.json'))) {
            try {
                const fp = path.join(dir, f);
                const data = JSON.parse(await readFile(fp, 'utf8'));
                if (data.server_name === serverName && data.access_token)
                    return { fp, data };
            }
            catch { /* skip unreadable entries */ }
        }
    }
    return null;
};

const discoverTokenEndpoint = async (serverUrl) => {
    const origin = new URL(serverUrl).origin;
    const r = await fetch(`${origin}/.well-known/oauth-authorization-server`);
    if (!r.ok)
        throw new Error(`OAuth discovery failed for ${origin}: HTTP ${r.status}`);
    const meta = await r.json();
    if (!meta.token_endpoint)
        throw new Error(`No token_endpoint in OAuth metadata for ${origin}`);
    return meta.token_endpoint;
};

const doRefresh = async (tokenEndpoint, data) => {
    const r = await fetch(tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: data.refresh_token,
            client_id: data.client_id,
        }),
    });
    if (!r.ok)
        return { error: `HTTP ${r.status}` };
    const t = await r.json();
    if (!t.access_token)
        return { error: 'no access_token in refresh response' };
    return {
        tokens: {
            access_token: t.access_token,
            refresh_token: t.refresh_token ?? data.refresh_token,
            expires_at: Math.floor(Date.now() / 1000) + (t.expires_in ?? 3600),
        },
    };
};

export const getBearerToken = async (serverName, serverUrl) => {
    const found = await findTokenFile(serverName);
    if (!found)
        throw new Error(`No stored OAuth token for "${serverName}". Authenticate it in Devin first (e.g. use the server once or run: devin mcp login ${serverName})`);
    const now = Math.floor(Date.now() / 1000);
    if ((found.data.expires_at || 0) - 60 > now)
        return found.data.access_token;
    if (!found.data.refresh_token)
        throw new Error(`Token for "${serverName}" expired and no refresh_token available`);
    const tokenEndpoint = await discoverTokenEndpoint(serverUrl);
    let result = await doRefresh(tokenEndpoint, found.data);
    if (result.error) {
        // Possible race: Devin or another process may have refreshed concurrently.
        // Re-read the file; if the refresh_token changed, retry once with the newer one.
        const reread = await findTokenFile(serverName);
        if (reread && reread.data.refresh_token !== found.data.refresh_token) {
            if ((reread.data.expires_at || 0) - 60 > Math.floor(Date.now() / 1000))
                return reread.data.access_token;
            result = await doRefresh(tokenEndpoint, reread.data);
            if (!result.error) {
                await writeFile(reread.fp, JSON.stringify({ ...reread.data, ...result.tokens }, null, 2));
                return result.tokens.access_token;
            }
        }
        throw new Error(`OAuth refresh failed for "${serverName}": ${result.error}. Re-login in Devin may be required.`);
    }
    await writeFile(found.fp, JSON.stringify({ ...found.data, ...result.tokens }, null, 2));
    return result.tokens.access_token;
};
