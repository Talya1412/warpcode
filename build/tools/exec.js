import { sandboxExec } from '../server/sandbox.js';
import { getServer, getServerConfig } from '../server/server.js';
import { z } from 'zod';
getServer().registerTool('exec', {
    title: 'TypeScript code execution',
    description: 'Execute JS/TS code combining everything in ONE run: MCP tools (use `search` tool first to discover; call as `await serverName.tool_name(args)`), shell commands via exec(cmd) -> {code, stdout, stderr}, filesystem via fs.readFile/writeFile/readdir/stat/mkdir/rm/exists (promises, absolute paths), HTTP via fetch(url, init), plus Buffer/URL/URLSearchParams/setTimeout/sleep. Chain many operations, process data inside, and return ONLY the final result — intermediate data never enters model context. Always await async calls.',
    inputSchema: {
        code: z
            .string()
            .describe('JavaScript/TypeScript code to execute. Execute multiple tools in one run, combine with shell/fs/fetch, build logic around results. Return final values or use console.log().'),
        cwd: z
            .string()
            .optional()
            .describe('Optional working directory for shell commands (absolute path).'),
    },
    outputSchema: {
        result: z.any().optional().describe('Execution result'),
        logs: z.array(z.string()).describe('Console output'),
    },
}, async ({ code, cwd }) => ({
    content: [],
    structuredContent: await sandboxExec({
        code,
        cwd,
        tools: getServerConfig().tools,
    }),
}));
//# sourceMappingURL=exec.js.map
