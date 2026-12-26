import { createContext, runInContext } from 'node:vm';
import { exec as cpExec } from 'node:child_process';
import { readFile, writeFile, appendFile, readdir, stat, mkdir, unlink, rm } from 'node:fs/promises';

// NOTE: this is NOT a security sandbox. It runs on the local machine for a
// trusted local agent (Devin) which already has shell access. Its purpose is
// context efficiency: intermediate data stays inside the execution and only
// the final result returns to the model.

const execShell = (defaultCwd) => (cmd, opts = {}) => new Promise((resolve) => {
    cpExec(cmd, {
        maxBuffer: 64 * 1024 * 1024,
        cwd: opts.cwd || defaultCwd || undefined,
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        timeout: opts.timeout || 110000,
    }, (error, stdout, stderr) => {
        resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout: String(stdout),
            stderr: String(stderr),
        });
    });
});

const exists = async (p) => {
    try {
        await stat(p);
        return true;
    }
    catch {
        return false;
    }
};

export const sandboxExec = async ({ code, tools, cwd }) => {
    const logs = [];
    const fs = {
        readFile: (p, enc = 'utf8') => readFile(p, enc),
        writeFile: (p, data) => writeFile(p, data),
        appendFile: (p, data) => appendFile(p, data),
        readdir: (p) => readdir(p),
        stat: (p) => stat(p),
        mkdir: (p) => mkdir(p, { recursive: true }),
        unlink: (p) => unlink(p),
        rm: (p) => rm(p, { recursive: true, force: true }),
        exists,
    };
    const context = createContext({
        JSON,
        Promise,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Math,
        Date,
        Buffer,
        TextEncoder,
        TextDecoder,
        URL,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        fetch,
        fs,
        exec: execShell(cwd),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        console: {
            log: (...args) => logs.push(formatArgs(args)),
            error: (...args) => logs.push('[ERROR] ' + formatArgs(args)),
            warn: (...args) => logs.push('[WARN] ' + formatArgs(args)),
            info: (...args) => logs.push('[INFO] ' + formatArgs(args)),
        },
        ...tools,
    });
    const timeoutMs = Number(process.env.CODEMODE_EXEC_TIMEOUT_MS) || 120000;
    let timer;
    try {
        return await Promise.race([
            (async () => {
                try {
                    const result = await Promise.resolve(runInContext(`(async () => { ${code} })()`, context));
                    logs.push('[INFO] Execution completed successfully', '[INFO] Result: ' +
                        (typeof result === 'object'
                            ? JSON.stringify(result, null, 2)
                            : String(result)));
                    return { result, logs };
                }
                catch (error) {
                    logs.push('[ERROR] Execution failed: ' + error?.message ||
                        String(error));
                    throw error;
                }
            })(),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Execution timeout')), timeoutMs); }),
        ]);
    }
    finally {
        clearTimeout(timer);
    }
};
const formatArgs = (args) => args
    .map((a) => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a))
    .join(' ');
//# sourceMappingURL=sandbox.js.map
