// Exercita o protocolo Redis real por TCP, incluindo falha de gravação e recuperação.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { loadNinoHistory, saveNinoHistory } from '../server/nino/history.ts';
import { closeSharedCache } from '../server/cache/shared.ts';

const values = new Map();
let failReads = false;
let failWrites = false;
const server = createServer(socket => {
  let pending = '';
  socket.on('data', chunk => {
    pending += chunk.toString();
    while (pending) {
      const lines = pending.split('\r\n');
      const count = Number(lines[0]?.slice(1));
      if (!count || lines.length < count * 2 + 2) return;
      const args = Array.from({ length: count }, (_, index) => lines[index * 2 + 2]);
      pending = lines.slice(count * 2 + 1).join('\r\n');
      const command = args[0].toUpperCase();
      if ((command === 'GET' && failReads) || (command === 'SET' && failWrites)) {
        socket.write('-ERR simulated outage\r\n');
      } else if (command === 'GET') {
        const value = values.get(args[1]);
        socket.write(value === undefined ? '$-1\r\n' : `$${Buffer.byteLength(value)}\r\n${value}\r\n`);
      } else {
        if (command === 'SET') values.set(args[1], args[2]);
        socket.write('+OK\r\n');
      }
    }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const previous = process.env.REDIS_URL;
process.env.REDIS_URL = `redis://127.0.0.1:${server.address().port}`;
try {
  await closeSharedCache();
  await saveNinoHistory('user', 'home', [{ role: 'user', text: 'conversa antiga' }]);
  failWrites = true;
  await assert.rejects(saveNinoHistory('user', 'home', [{ role: 'user', text: 'reinício' }]));
  failReads = true;
  await assert.rejects(loadNinoHistory('user', 'home'));
  failWrites = false;
  failReads = false;
  // O cliente repete fresh: a conversa nova substitui a antiga, sem concatená-la.
  await saveNinoHistory('user', 'home', [{ role: 'user', text: 'reinício' }]);
  await closeSharedCache(); // Uma outra instância também lê somente o reinício confirmado.
  assert.deepEqual(await loadNinoHistory('user', 'home'), [{ role: 'user', text: 'reinício' }]);
  console.log('PASS: histórico falha fechado e reinício confirmado substitui dados antigos entre conexões.');
} finally {
  await closeSharedCache();
  if (previous === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = previous;
  await new Promise(resolve => server.close(resolve));
}
