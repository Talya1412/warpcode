#!/usr/bin/env node
import { init } from './server/server.js';
process.removeAllListeners('warning');
try {
    await init();
}
catch (error) {
    console.error('Server initialization error:', error);
    process.exit(1);
}
//# sourceMappingURL=index.js.map