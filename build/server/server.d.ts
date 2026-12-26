import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Server } from '../server/client.js';
export interface ServerTool {
    name: string;
    description?: string;
    inputSchema: any;
}
interface ServerConfig {
    tools: Record<string, any>;
    interfaces: string;
    serverTools: Record<string, ServerTool>;
}
export declare const getServerConfig: () => ServerConfig;
export declare const getServer: () => McpServer;
export declare const getToolRegistry: () => {
    serverName: string;
    cfg: Server;
    tool: ServerTool;
}[];
export declare const init: () => Promise<void>;
export declare const executeTool: (serverName: string, toolName: string, args: Record<string, any>) => Promise<unknown>;
export {};
