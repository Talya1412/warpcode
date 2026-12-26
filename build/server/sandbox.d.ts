interface SandboxInput {
    code: string;
    tools: Record<string, any>;
}
export declare const sandboxExec: ({ code, tools, }: SandboxInput) => Promise<{
    result: any;
    logs: string[];
}>;
export {};
