// Run with: deno test --allow-net --allow-env tests/functions/hash.test.ts
import { sha256Hex, randomToken } from '../../supabase/functions/_shared/hash.ts';

Deno.test('sha256Hex is deterministic', async () => {
  const a = await sha256Hex('hello');
  const b = await sha256Hex('hello');
  if (a !== b) throw new Error('Expected deterministic hash');
  if (a.length !== 64) throw new Error(`Expected 64-char hex, got ${a.length}`);
});

Deno.test('randomToken produces unique tokens', () => {
  const t1 = randomToken(32);
  const t2 = randomToken(32);
  if (t1 === t2) throw new Error('Tokens collided');
  if (t1.length !== 64) throw new Error(`Expected 64-char hex, got ${t1.length}`);
});
