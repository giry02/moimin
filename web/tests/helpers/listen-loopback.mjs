import { randomInt } from 'node:crypto';
import { once } from 'node:events';

// Some Windows dynamic-port ranges include ports that Fetch rejects, even
// when the OS successfully binds them (for example 10080). Use an ordinary
// high port and retry occupied or excluded ports instead of failing a test.
export async function listenLoopback(server) {
  for (let attempt = 0; attempt < 24; attempt++) {
    try {
      const listening = once(server, 'listening');
      server.listen(randomInt(20000, 60001), '127.0.0.1');
      await listening;
      return;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error('Could not allocate a loopback test port');
}
