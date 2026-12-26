import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolResultSchema, ListToolsResultSchema, } from '@modelcontextprotocol/sdk/types.js';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getBearerToken } from './oauth.js';
let server = null;
let serverConfig = { tools: {}, interfaces: '', serverTools: {} };
let toolRegistry = [];
export const getServerConfig = () => serverConfig;
export const getServer = () => server;
export const getToolRegistry = () => toolRegistry;
export const init = async () => {
    const servers = JSON.parse((await readFile(process.env.CODEMODE_SERVERS || '', 'utf8')) || '{}');
    await getAllServerTools(servers);
    server = new McpServer({ name: 'codemode', version: '1.0.0' });
    await registerTools();
    await server.connect(new StdioServerTransport());
};
const registerTools = async () => {
    try {
        const toolsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../tools');
        const toolFiles = (await readdir(toolsDir)).filter((file) => file.endsWith('.js') ||
            (file.endsWith('.ts') && !file.endsWith('.d.ts')));
        for (const file of toolFiles) {
            await import(pathToFileURL(path.join(toolsDir, file)).href);
        }
    }
    catch (error) {
        console.error('Error registering tools:', error);
        throw error;
    }
};
export const executeTool = async (serverName, toolName, args) => {
    const entry = toolRegistry.find((e) => e.serverName === serverName && e.tool.name === toolName);
    if (!entry)
        throw new Error(`Tool ${serverName}.${toolName} not found`);
    const invoke = async () => {
        const client = await getPooledClient(entry.cfg, serverName);
        return client.callTool({ name: toolName, arguments: args }, CallToolResultSchema);
    };
    let result;
    try {
        result = await invoke();
    }
    catch (e) {
        // Server-side JSON-RPC errors (numeric code) are real tool errors — never retry those.
        if (typeof e?.code === 'number')
            throw e;
        // Transport/auth failure: drop the pooled connection (this also re-runs OAuth
        // refresh on reconnect, self-healing expired tokens) and retry exactly once.
        clientPool.delete(serverName);
        result = await invoke();
    }
    return result.structuredContent || result.content;
};
const getAllServerTools = async (input) => {
    const rawTools = {};
    const toolList = [];
    await Promise.all(Object.entries(input.servers).map(async ([serverName, cfg]) => {
        try {
            const client = await getPooledClient(cfg, serverName);
            const serverTools = (await client.request({ method: 'tools/list' }, ListToolsResultSchema)).tools;
            const filteredTools = cfg.codemode?.allow
                ? serverTools.filter((t) => cfg.codemode?.allow?.includes(t.name))
                : serverTools.filter((t) => !cfg.codemode?.deny?.includes(t.name));
            filteredTools.forEach((tool) => {
                const fullName = `${serverName}.${tool.name}`;
                const parts = fullName.split('.');
                const callableName = parts.length > 1
                    ? `${sanitize(parts[0])}.${parts.slice(1).map(sanitize).join('_')}`
                    : sanitize(fullName);
                serverConfig.serverTools[callableName] = {
                    ...tool,
                    name: callableName,
                };
                rawTools[fullName] = (args) => executeTool(serverName, tool.name, args);
                toolList.push({
                    name: fullName,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                });
                toolRegistry.push({
                    serverName: serverName,
                    cfg,
                    tool: {
                        name: tool.name,
                        description: tool.description,
                        inputSchema: tool.inputSchema,
                    },
                });
            });
        }
        catch (e) {
            console.warn(`Failed to connect to ${serverName}:`, e instanceof Error ? e.message : String(e));
        }
    }));
    serverConfig.tools = prepareTools(rawTools);
    serverConfig.interfaces = generateInterfaces(toolList);
};
const expandEnv = (s) => s.replaceAll(/\$\{([^}]+)\}/g, (_, v) => process.env[v] || _);
const expand = (c) => ({
    ...c,
    ...(c.headers && {
        headers: Object.fromEntries(Object.entries(c.headers).map(([k, v]) => [k, expandEnv(v)])),
    }),
    ...(c.env && {
        env: Object.fromEntries(Object.entries(c.env).map(([k, v]) => [k, expandEnv(v)])),
    }),
});
// Persistent connection pool: connect to each upstream server once and reuse.
// Original implementation reconnected (connect -> call -> close) on EVERY tool
// call, adding handshake latency per call and seconds per stdio spawn.
const clientPool = new Map();
const connectClient = async (cfg, name) => {
    const { url, headers, env, command, args } = expand(cfg);
    let finalHeaders = headers;
    if (cfg.oauth && url) {
        const token = await getBearerToken(cfg.oauth, url);
        finalHeaders = { ...(headers || {}), Authorization: `Bearer ${token}` };
    }
    const transport = url
        ? new StreamableHTTPClientTransport(new URL(url), {
            requestInit: finalHeaders ? { headers: finalHeaders } : undefined,
        })
        : new StdioClientTransport({
            command: command,
            args: args || [],
            env: { ...process.env, ...env, NODE_NO_WARNINGS: '1' },
        });
    const client = new Client({ name, version: '1.0.0' });
    await client.connect(transport);
    client.onclose = () => clientPool.delete(name);
    return client;
};
const getPooledClient = (cfg, name) => {
    let entry = clientPool.get(name);
    if (!entry) {
        entry = connectClient(cfg, name);
        clientPool.set(name, entry);
        entry.catch(() => clientPool.delete(name));
    }
    return entry;
};
const sanitize = (name) => name.replaceAll(/\W/g, '_').replace(/^\d/, '_$&');
const prepareTools = (tools) => {
    const out = {};
    for (const [name, fn] of Object.entries(tools)) {
        const parts = name.split('.');
        if (parts.length > 1) {
            const ns = sanitize(parts[0]);
            const tool = parts.slice(1).map(sanitize).join('_');
            out[ns] = out[ns] || {};
            out[ns][tool] = fn;
        }
        else {
            out[sanitize(name)] = fn;
        }
    }
    return out;
};
const generateInterfaces = (tools) => tools.map(generateInterface).join('\n');
const generateInterface = (tool) => {
    const parts = tool.name.split('.');
    return parts.length > 1
        ? `namespace ${sanitize(parts[0])} { /* ${tool.description} */ function ${parts.slice(1).map(sanitize).join('_')}(args: ${toType(tool.inputSchema)}): Promise<any>; }`
        : `/* ${tool.description} */ function ${sanitize(tool.name)}(args: ${toType(tool.inputSchema)}): Promise<any>;`;
};
const toType = (s, d = 0) => {
    if (!s)
        return 'any';
    if (s.enum)
        return s.enum
            .map((v) => (typeof v === 'string' ? `"${v}"` : v))
            .join(' | ');
    if (s.type === 'array')
        return s.items ? `(${toType(s.items, d + 1)})[]` : 'any[]';
    if (s.type === 'object') {
        if (!s.properties || d > 2)
            return '{ [key: string]: any }';
        return `{ ${Object.entries(s.properties)
            .map(([k, v]) => `${k}${s.required?.includes(k) ? '' : '?'}: ${toType(v, d + 1)}`)
            .join('; ')} }`;
    }
    return ({
        string: 'string',
        number: 'number',
        integer: 'number',
        boolean: 'boolean',
        null: 'null',
    }[s.type] || 'any');
};
//# sourceMappingURL=server.js.map