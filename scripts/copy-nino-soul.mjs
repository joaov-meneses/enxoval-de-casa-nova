import { copyFile } from 'node:fs/promises';
await copyFile('server/nino/soul.md', 'dist/nino-soul.md');
