// R6.1 (planning/R61_SECURITY.md): attempts written during the security verification, each a test so that it stays refused. The gate and
// consent attempts (3c) are in burn-gate.test.ts; the transaction attempts (3a, 3b) in route-v2.test.ts, solana.test.ts, relay-guard.test.ts.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { IMAGE_HOSTS, TEXT_LIMITS } from '@core/constants';
import { linkTo } from '@core/links';
import { safeImageUrl, sanitizeTokenName, sanitizeTokenSymbol, sanitizeUntrusted } from '@core/untrusted-text';
import { tokenLabel } from '@core/token-label';
import { shortAddress } from '@core/address';
import { AUTHORITY_PROGRAMS, PROGRAM_IDS, WRAPPED_SOL_MINT } from '@core/constants';
import { assembleV0, checkInputMint, clientTerms, closeAccount, decodeTransaction, setComputeUnitLimit, toBase64, type InstructionSpec, type SaleTerms } from '@core/solana';
import { verifyTransaction as verifyPolicy } from '@core/solana/internal';

import { CG_KEY, HELIUS_KEY, JUP_KEY, makeApi, request } from './support/api';
import { codes, directKit, swapKit } from './support/crafted';
import { chainAnswers, jsonOf } from './support/api';
import { signerAddress, signWith } from './support/signing';
import { BLOCKHASH } from './support/solana';
import { type Step } from './support/upstream';
import { addressFrom, EXT, mintBytes, TOKEN, TOKEN_2022 } from './support/token-bytes';

const WALLET = '4mAeCBbUuRotXviibCCUQb6suij7fWoVv7sZvwvyG5XW';
const MINT = 'xorcaYqbXUNz3474ubUMJAdu2xgPsew3rUCe5ughT3N';
/** Characters that must never survive into text a screen shows: controls, formats (bidi, zero-width), separators, lone surrogates. */
const UNWANTED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;
/** Characters that draw nothing but are letters or marks to Unicode, so that a name made of them looks empty. */
const INVISIBLE = /^[\s͏ᅟᅠ឴឵⠀ㅤﾠ︀-️\u{e0100}-\u{e01ef}]*$/u;

describe('3d: hostile token text stays inert and visible', () => {
  const hostile = [
    'Free‮ SOL', '​SOL‭', 'USDC⁦', '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg/onload=alert(1)>', '${7*7}{{7*7}}', "'; DROP TABLE tokens; --",
    'javascript:alert(1)', 'https://claim-your-airdrop.example/free', 'data:text/html;base64,PHNjcmlwdD4=', '\u0000\u0001\u001b[31mred\u001b[0m', 'a b c', '\ud800 lone \udc00',
    'СОЛ', 'ＳＯＬ', 'Z̀́̂̃̄̅̆̇̈̉̊̋̌̍̎̏̐̑̒̓a', 'x'.repeat(10_000), '\u{1f4a9}'.repeat(500),
    '﻿BOM', 'tag\u{e0041}\u{e0042}', '﷐￾￿',
  ];

  it.each(hostile.map((h, i) => [i, h] as const))('hostile text %i: no unwanted character, within the cap, and the cleaning is stable', (_i, text) => {
    for (const [clean, cap] of [[sanitizeTokenName(text), TEXT_LIMITS.tokenName], [sanitizeTokenSymbol(text), TEXT_LIMITS.tokenSymbol], [sanitizeUntrusted(text), TEXT_LIMITS.generic]] as const) {
      expect(UNWANTED.test(clean)).toBe(false);
      expect(Array.from(clean).length).toBeLessThanOrEqual(cap);
      expect(sanitizeUntrusted(clean, cap)).toBe(clean);
      expect(clean).toBe(clean.trim());
      expect(/\s{2}/u.test(clean)).toBe(false);
    }
  });

  it.each([
    ['Hangul filler', 'ㅤ'], ['halfwidth Hangul filler', 'ﾠ'], ['Hangul choseong filler', 'ᅟ'], ['Hangul jungseong filler', 'ᅠ'], ['combining grapheme joiner', '͏'],
    ['Khmer inherent vowel', '឴឵'], ['Braille blank', '⠀'], ['variation selectors', '️︎'], ['no-break and ideographic spaces', ' 　 '], ['zero-width and bidi', '​‌‍‮⁦'],
  ])('a name or symbol made only of %s is empty, not a blank that looks like a name', (_name, text) => {
    for (const clean of [sanitizeTokenName(text), sanitizeTokenSymbol(text), sanitizeTokenName(`${text}${text}`)]) expect(INVISIBLE.test(clean) ? clean : 'visible').toBe('');
  });

  it('a symbol that is a URL or an address is never a label: the shortened address is shown, and never the raw mint', () => {
    for (const symbol of ['https://claim.example', 'claim.example/free', 'SOL', 'UЅDC', 'a b', '<b>', '$'.repeat(11), '', null]) {
      expect(tokenLabel(MINT, symbol as never)).toBe(shortAddress(MINT));
    }
    expect(tokenLabel(MINT, 'xORCA')).toBe('xORCA');
  });

  it('a link is made only from a validated address, signature or coin id, on a fixed host', () => {
    const bad = ['javascript:alert(1)', 'https://evil.example', '//evil.example', 'usd-coin/../../evil', 'usd-coin?x=1', 'USD-COIN', 'usd coin', 'usd-coin\n', '', 'a'.repeat(101), '../x', '%2e%2e', 'usd-coin#x', 'usd-coin@evil.example'];
    for (const target of bad) expect([linkTo('coin', target), linkTo('pool', target), linkTo('tx', target)]).toEqual([null, null, null]);
    for (const kind of ['', 'url', 'COIN', 'coin ', 'pool\n', '__proto__', 'constructor']) expect(linkTo(kind, 'usd-coin')).toBeNull();
    for (const target of [1, null, undefined, {}, [], ['usd-coin'], { toString: () => 'usd-coin' }]) expect(linkTo('coin', target)).toBeNull();
    expect(new URL(linkTo('coin', 'usd-coin')!).host).toBe('www.coingecko.com');
    expect(new URL(linkTo('pool', MINT)!).host).toBe('www.geckoterminal.com');
  });

  it.each([
    'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'http://coin-images.coingecko.com/x.png', 'https://coin-images.coingecko.com.evil.example/x.png', 'https://evil.example/?https://coin-images.coingecko.com/x.png',
    'https://coin-images.coingecko.com@evil.example/x.png', 'https://user:pw@coin-images.coingecko.com/x.png', 'https://coin-images.coingecko.com:8443/x.png', 'https://coin-images.coingecko.com./x.png',
    'https://evil.example\\@coin-images.coingecko.com/x.png', '//coin-images.coingecko.com/x.png', 'https://сoin-images.coingecko.com/x.png', 'https://coin-images.coingecko.com%2f@evil.example/', ' https://coin-images.coingecko.com/x.png\n@evil.example',
    `https://coin-images.coingecko.com/${'a'.repeat(2100)}`, 'HTTPS://EVIL.EXAMPLE/x.png', 'blob:https://coin-images.coingecko.com/x', 'ftp://coin-images.coingecko.com/x.png', '',
  ])('an image URL %j is not used', (url) => {
    const accepted = safeImageUrl(url);
    // Only a URL whose parsed host is exactly one of the image hosts, over https, with no credentials or port, can come out.
    if (accepted !== null) {
      const parsed = new URL(accepted);
      expect(IMAGE_HOSTS).toContain(parsed.hostname);
      expect([parsed.protocol, parsed.username, parsed.password, parsed.port]).toEqual(['https:', '', '', '']);
    }
    // A URL that names another host in any way is refused outright.
    if (/evil|\u0441|\.\/|:8443|user:pw|^http:|^data:|^javascript:|^blob:|^ftp:|^\/\/|^$|HTTPS/i.test(url) && !/^ https/.test(url)) expect(accepted).toBeNull();
  });
});

describe('3e: the routes reach only the three upstreams, by fixed paths, whatever is asked', () => {
  const ORIGINS = ['https://mainnet.helius-rpc.com', 'https://pro-api.coingecko.com', 'https://api.jup.ag'];
  const SEGMENT = /^[A-Za-z0-9_.,%-]*$/;
  const upstream = (): Step => ({ status: 200, body: { jsonrpc: '2.0', id: 1, result: { value: [] }, data: [] } });
  const nasty = ['../../etc/passwd', '..%2f..%2fadmin', '%2e%2e/%2e%2e', 'a/b', 'a?b=c', 'a#b', 'a b', 'a\r\nHost: evil.example', 'x@evil.example', 'https://evil.example', '//evil.example', '\u0000', '\ud800', 'A'.repeat(5_000), "' OR 1=1 --", '${jndi:ldap://evil}', `${MINT}/../../x`, `${MINT}?api-key=1`, `${MINT},${MINT}`, '1e999', '-1', '0x10', '१२३'];

  async function hammer() {
    const api = makeApi({ helius: upstream, coingecko: upstream, jupiter: upstream });
    const ip = { ip: '198.51.100.7' };
    for (const v of nasty) {
      const q = encodeURIComponent(v.toWellFormed());
      await api.routes.tokenInfo(request('GET', `/api/cg/token-info?mint=${q}`, undefined, ip));
      await api.routes.tokenPools(request('GET', `/api/cg/token-pools?mint=${q}`, undefined, ip));
      await api.routes.poolOhlcv(request('GET', `/api/cg/pool-ohlcv?pool=${q}&mint=${q}&before=${q}`, undefined, ip));
      await api.routes.tokens(request('POST', '/api/cg/tokens', { mints: [v] }, ip));
      await api.routes.listings(request('POST', '/api/cg/listings', { tokens: [{ mint: v, symbol: v, name: v }] }, ip));
      await api.routes.rpc(request('POST', '/api/rpc', { method: 'getMultipleAccounts', addresses: [v] }, ip));
      await api.routes.rpc(request('POST', '/api/rpc', { method: v, owner: v }, ip));
      await api.routes.rpc(request('POST', '/api/rpc', { method: 'getSignatureStatuses', signatures: [v] }, ip));
      await api.routes.build(request('POST', '/api/jup/build', { inputMint: v, outputMint: v, amount: v, taker: v, slippageBps: v }, ip));
      await api.routes.send(request('POST', '/api/send', { purpose: v, user: v, transaction: v, prepared: v }, ip));
    }
    return api;
  }

  it('every request that reaches an upstream goes to its fixed origin, with no path or query made of hostile text', async () => {
    const api = await hammer();
    for (const call of api.upstreamCalls) {
      const url = new URL(call.url);
      expect(ORIGINS, call.url).toContain(url.origin);
      expect(url.username + url.password).toBe('');
      for (const segment of url.pathname.split('/')) expect(SEGMENT.test(segment), `${url.pathname}`).toBe(true);
      expect(url.pathname.includes('..') || url.pathname.includes('//'), url.pathname).toBe(false);
      for (const [key, value] of url.searchParams) expect(/^[A-Za-z0-9_.,:-]*$/.test(`${key}${value}`), `${key}=${value}`).toBe(true);
      expect(call.url, 'a key in a URL').not.toMatch(/evil|passwd|jndi|\r|\n| /);
    }
  });

  it('what the caller sent is in no body that goes upstream, nor in a log, nor in an error that comes back', async () => {
    const api = await hammer();
    const text = `${api.logText()}${JSON.stringify(api.upstreamCalls.map((c) => c.body))}`;
    for (const secret of [HELIUS_KEY, CG_KEY, JUP_KEY, 'evil.example', 'jndi', 'passwd', '198.51.100.7']) expect(text, secret).not.toContain(secret);
  });

  it('an error body is one of a fixed set of words, never the input, the upstream’s text or a stack', async () => {
    const api = makeApi({ helius: () => ({ status: 500, bodyText: `<html>${HELIUS_KEY} ${WALLET} at /root/secret.js:1:1</html>` }), coingecko: () => ({ status: 500, bodyText: 'Error: boom at Object.<anonymous> (/root/x.js:3:9)' }), jupiter: () => ({ status: 500, bodyText: HELIUS_KEY }) });
    const bodies = [
      await api.routes.rpc(request('POST', '/api/rpc', { method: 'getMultipleAccounts', addresses: [WALLET] })),
      await api.routes.tokens(request('POST', '/api/cg/tokens', { mints: [MINT] })),
      await api.routes.build(request('POST', '/api/jup/build', { inputMint: MINT, outputMint: 'So11111111111111111111111111111111111111112', amount: '5', taker: WALLET, slippageBps: 100 })),
      await api.routes.rpc(request('POST', '/api/rpc', { method: 'nope', owner: WALLET })),
    ];
    for (const response of bodies) {
      const text = await response.text();
      expect(text).not.toMatch(/boom|Object\.<anonymous>|\/root\/|<html>|stack|secret\.js/);
      for (const secret of [HELIUS_KEY, WALLET]) expect(text).not.toContain(secret);
      const error = (JSON.parse(text) as { error: { code: string; message: string } }).error;
      expect(error.message.length).toBeLessThan(120);
      expect(/^[a-z_]+$/.test(error.code)).toBe(true);
    }
  });

  it('AC-2: the coin index costs CoinGecko one load however many wallets ask, and after a failure one load a minute at most (a load is up to three attempts)', async () => {
    const api = makeApi({ coingecko: (_b, call) => (call.url.includes('/coins/list') ? { status: 500, body: {} } : { status: 200, body: { data: [] } }) });
    const asked = () => api.upstreamCalls.filter((c) => c.url.includes('/coins/list')).length;
    const ipOf = (n: number) => ({ ip: `203.0.113.${n}` });
    const burst = async (from: number, count: number) => {
      for (let n = from; n < from + count; n += 1) {
        await api.routes.tokens(request('POST', '/api/cg/tokens', { mints: [addressFrom(n)] }, ipOf((n % 250) + 1)));
        await api.routes.listings(request('POST', '/api/cg/listings', { tokens: [{ mint: addressFrom(n), symbol: 'X', name: 'X' }] }, ipOf((n % 250) + 1)));
      }
      await new Promise((r) => setTimeout(r, 20));
    };
    await burst(1, 60);
    const first = asked();
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(3);
    api.t.advance(30_000);
    await burst(100, 60); // still inside the pause after the failed load
    expect(asked()).toBe(first);
    api.t.advance(40_000);
    await burst(200, 60);
    expect(asked()).toBeLessThanOrEqual(2 * first);
  });
});

describe('3f: no signer, key path or test wallet in the product', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => (name === 'node_modules' || name === '.next' || name.startsWith('.') ? [] : statSync(join(dir, name)).isDirectory() ? files(join(dir, name)) : /\.(ts|tsx|mjs|js|json)$/.test(name) ? [join(dir, name)] : []));
  const read = (dir: string) => files(new URL(`../${dir}`, import.meta.url).pathname).map((f) => [f.replace(/^.*\/(src|scripts)\//, '$1/'), readFileSync(f, 'utf8')] as const);

  it('nothing in src/ or scripts/ names the keypair folder or file, builds a private key, or signs a transaction itself', () => {
    const needles = ['.keypairs', 'test-wallet.json', 'test-wallet-signer', 'createPrivateKey', 'createKeyPairSignerFromBytes', 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX', 'tools/seed'];
    // The secrets guard itself names key files and derives public halves; it is the one place that may.
    const guard = (file: string) => file.startsWith('scripts/check/'); // the guards name what they look for
    // The one exception, the builder's decision of 15 Dec 2026 (check:bundle makes the same one in the build output): the seeded
    // wallet is an example chip. In the one file that lists the examples, its entry's `id`, `address` pair is set aside, once.
    const chip = `id: 'demo', address: 'HFMsAo7e8euZUpPr2bRPYj1GRwictFXoQUzQHVSZqcvX'`;
    const searched = (file: string, text: string) => (file === 'src/core/constants.ts' ? text.replace(chip, '') : text);
    const found = [...read('src'), ...read('scripts')].flatMap(([file, text]) => needles.filter((n) => searched(file, text).includes(n) && !guard(file)).map((n) => `${file}: ${n}`));
    expect(found).toEqual([]);
    expect(read('src').filter(([, text]) => text.includes(chip)).map(([file]) => file)).toEqual(['src/core/constants.ts']);
  });
});


// ---- 3a: what the review of the verifier found, as attempts that stay refused ----------------------------------------------------------------------
describe('3a: the verifier refuses what the independent review showed it could let through', () => {
  const kits = [['route_v2', directKit], ['shared_accounts_route_v2', swapKit]] as const;
  const withAccount = (kit: typeof directKit, address: string, role: 'readonly' | 'writable') => kit.route(kit.parts.instructions, (i) => ({ ...i, accounts: [...i.accounts, { address, role }] }));

  it.each(kits.flatMap(([name, kit]) => AUTHORITY_PROGRAMS.map((program) => [name, kit, program] as const)))('%s: a route that names %s is refused', (_name, kit, program) => {
    for (const role of ['readonly', 'writable'] as const) expect(codes(kit.verify(withAccount(kit, program, role)))).toContain('route_program_not_allowed');
    expect(kit.verify(kit.parts.instructions)).toEqual({ ok: true });
  });

  it.each(kits)('%s: a plan that claims more steps than its bytes can hold is not a plan', (_name, kit) => {
    const jupiter = kit.parts.instructions.find((i) => i.programId === PROGRAM_IDS.jupiterV6)!;
    const planOffset = kit === directKit ? 30 : 31;
    for (const steps of [0xffff_ffff, 0x0100_0000, 1_000]) {
      const data = Uint8Array.from(jupiter.data);
      new DataView(data.buffer).setUint32(planOffset, steps, true);
      expect(codes(kit.verify(kit.route(kit.parts.instructions, (i) => ({ ...i, data }))))).toContain('malformed_instruction');
    }
  });

  it.each(kits)('%s: a close with a byte after its instruction number is refused, in a sale and in a close', (_name, kit) => {
    const list = kit.parts.instructions.map((i) => (i.programId === PROGRAM_IDS.token ? { ...i, data: Uint8Array.of(9, 0) } : i));
    expect(codes(kit.verify(list))).toContain('malformed_instruction');
  });

  it.each(kits)('%s: a sale of nothing, for nothing, or of wrapped SOL is not a sale', (_name, kit) => {
    const sale = (over: Partial<SaleTerms>) => kit.verify(kit.parts.instructions, kit.saleTerms(over));
    expect(codes(sale({ minimumReceived: 0n }))).toContain('sale_terms_invalid');
    expect(codes(sale({ requestedAmount: 0n }))).toContain('sale_terms_invalid');
    expect(codes(sale({ inputMint: { address: WRAPPED_SOL_MINT, token2022: false, transferHookProgram: null, unknownExtension: false } }))).toContain('sale_terms_invalid');
  });

  it.each(kits)('%s: an account named twice, in the static keys and in a table or in two tables, is refused', (_name, kit) => {
    const tx = decodeTransaction(kit.assembleBuild(kit.withLimit(kit.parts.instructions)).bytes, kit.tables);
    const options = kit.swapOptions();
    expect(verifyPolicy(tx, options)).toEqual({ ok: true });
    const twice = { ...tx, loadedAddresses: [...tx.loadedAddresses, tx.staticKeys[1] as string] };
    expect(codes(verifyPolicy(twice, options))).toContain('duplicate_account');
    const loadedTwice = { ...tx, loadedAddresses: [...tx.loadedAddresses, tx.loadedAddresses[0] as string] };
    expect(codes(verifyPolicy(loadedTwice, options))).toContain('duplicate_account');
  });
});

// ---- 3b: what the review of the relay found ----------------------------------------------------------------------------------------------------
describe('3b: the relay checks one reading of the bytes, in the order that costs least', () => {
  const SIGNER = signerAddress('one');
  const asm = (list: readonly InstructionSpec[]) => assembleV0({ feePayer: SIGNER, blockhash: BLOCKHASH, lastValidBlockHeight: 1n, instructions: list }).bytes;
  const closeOf = (n: number) => closeAccount({ account: addressFrom(n), destination: SIGNER, owner: SIGNER, program: 'token' });
  const plan = (closes: number[]) => ({ closes: closes.map((n) => ({ account: addressFrom(n), program: 'token' })), burns: [], harvests: [] });
  const sv = (n: number, padded = 0): number[] => {
    const out: number[] = [];
    let v = n;
    for (;;) {
      const b = v & 0x7f;
      v >>= 7;
      if (v === 0) {
        out.push(b);
        break;
      }
      out.push(b | 0x80);
    }
    if (padded > 0) {
      out[out.length - 1] = (out.at(-1) ?? 0) | 0x80;
      for (let i = 0; i < padded - 1; i += 1) out.push(0x80);
      out.push(0x00);
    }
    return out;
  };
  interface Parts { prefix: number[]; header: number[]; keys: Uint8Array[]; hash: Uint8Array; ixs: { p: number; a: number[]; d: Uint8Array }[]; lookups: number }
  function parse(msg: Uint8Array): Parts {
    let o = 0;
    const prefix = msg[0]! >= 0x80 ? [msg[o++]!] : [];
    const header = [msg[o++]!, msg[o++]!, msg[o++]!];
    const rd = () => {
      let v = 0;
      let sh = 0;
      for (;;) {
        const b = msg[o++]!;
        v |= (b & 0x7f) << sh;
        if (!(b & 0x80)) break;
        sh += 7;
      }
      return v;
    };
    const keys: Uint8Array[] = [];
    const nk = rd();
    for (let i = 0; i < nk; i += 1) {
      keys.push(msg.slice(o, o + 32));
      o += 32;
    }
    const hash = msg.slice(o, o + 32);
    o += 32;
    const ixs: Parts['ixs'] = [];
    const ni = rd();
    for (let i = 0; i < ni; i += 1) {
      const p = msg[o++]!;
      const na = rd();
      const a = [...msg.slice(o, o + na)];
      o += na;
      const nd = rd();
      const d = msg.slice(o, o + nd);
      o += nd;
      ixs.push({ p, a, d });
    }
    const lookups = prefix.length ? rd() : 0;
    return { prefix, header, keys, hash, ixs, lookups };
  }
  function emit(p: Parts, pad: { keys?: number; ixs?: number; acc?: number; data?: number } = {}): Uint8Array {
    const out: number[] = [...p.prefix, ...p.header, ...sv(p.keys.length, pad.keys ?? 0)];
    p.keys.forEach((k) => out.push(...k));
    out.push(...p.hash, ...sv(p.ixs.length, pad.ixs ?? 0));
    p.ixs.forEach((i) => out.push(i.p, ...sv(i.a.length, pad.acc ?? 0), ...i.a, ...sv(i.d.length, pad.data ?? 0), ...i.d));
    if (p.prefix.length) out.push(...sv(p.lookups));
    return Uint8Array.from(out);
  }
  const msgOf = (tx: Uint8Array) => tx.slice(65);
  const sigOver = (msg: Uint8Array) => signWith('one', Uint8Array.from([1, ...new Array<number>(64).fill(0), ...msg])).slice(1, 65);
  const env = (msg: Uint8Array) => Uint8Array.from([1, ...sigOver(msg), ...msg]);
  let ipn = 1;
  async function send(signed: Uint8Array, prepared: Uint8Array, chain = chainAnswers()) {
    const api = makeApi({ helius: chain });
    const body = { purpose: 'close', user: SIGNER, transaction: toBase64(signed), prepared: toBase64(prepared), plan: plan([1]) };
    const response = await api.routes.send(request('POST', '/api/send', body, { ip: `203.0.113.${ipn++ % 250}` }));
    const answer = await jsonOf(response);
    return { status: response.status, reasons: (answer.error?.reasons as string[] | undefined) ?? [], sent: api.upstreamCalls.filter((c) => (c.body ?? '').includes('"sendTransaction"')).length, api };
  }
  const base = asm([setComputeUnitLimit(100_000), closeOf(1)]);

  it('the unchanged transaction is relayed (the baseline of every case below)', async () => {
    expect(await send(signWith('one', base), base)).toMatchObject({ status: 200, sent: 1 });
  });

  it.each([['key count', { keys: 1 }], ['instruction count', { ixs: 1 }], ['accounts of an instruction', { acc: 1 }], ['data length', { data: 1 }]] as const)('a count written in more bytes than it needs (%s), validly signed, is not relayed', async (_name, pad) => {
    const message = emit(parse(msgOf(base)), pad);
    expect(await send(env(message), base)).toMatchObject({ status: 422, reasons: ['undecodable'], sent: 0 });
  });

  it('bytes after the message, validly signed over them, are not relayed', async () => {
    const message = Uint8Array.from([...msgOf(base), 0, 0, 0]);
    expect(await send(env(message), base)).toMatchObject({ status: 422, reasons: ['undecodable'], sent: 0 });
  });

  it('a static key that no instruction names is refused: read-only, writable-looking or already there', async () => {
    const parts = parse(msgOf(base));
    const readonlyExtra = { ...parts, header: [parts.header[0]!, parts.header[1]!, parts.header[2]! + 1], keys: [...parts.keys, new Uint8Array(32).fill(7)] };
    expect(await send(env(emit(readonlyExtra)), base)).toMatchObject({ status: 422, reasons: ['signed_header_differs'], sent: 0 });
    const duplicate = { ...parts, header: [parts.header[0]!, parts.header[1]!, parts.header[2]! + 1], keys: [...parts.keys, parts.keys[1]!] };
    expect((await send(env(emit(duplicate)), base)).sent).toBe(0);
  });

  it('a signature is judged before the chain is asked anything: an unsigned body with lookup tables costs no read', async () => {
    const api = makeApi({ helius: chainAnswers() });
    const body = { purpose: 'close', user: SIGNER, transaction: toBase64(base), prepared: toBase64(base), plan: plan([1]) }; // the unsigned bytes: zero signature
    const response = await api.routes.send(request('POST', '/api/send', body));
    expect((await jsonOf(response)).error?.reasons).toEqual(['signature_missing']);
    expect(api.upstreamCalls).toHaveLength(0);
  });
});

describe('3a: the facts about the input mint are checked against the independent RPC\u2019s own reading of it', () => {
  const HOOK = addressFrom(77);
  const terms = (inputMint: Partial<SaleTerms['inputMint']> = {}) => clientTerms<SaleTerms>({ user: signerAddress('one'), inputAccount: addressFrom(5), inputMint: { address: MINT, token2022: false, transferHookProgram: null, unknownExtension: false, ...inputMint }, requestedAmount: 5n, minimumReceived: 5n });
  const plain = { owner: TOKEN, data: mintBytes({ decimals: 6 }) };
  const hooked = { owner: TOKEN_2022, data: mintBytes({ decimals: 6, extensions: [EXT.transferHook(HOOK)] }) };
  const fee = { owner: TOKEN_2022, data: mintBytes({ decimals: 6, extensions: [EXT.transferFeeConfig()] }) };

  it('agrees with a plain mint, a fee mint and a hooked mint that the terms describe correctly', () => {
    expect(checkInputMint(terms(), plain)).toEqual({ ok: true });
    expect(checkInputMint(terms({ token2022: true }), fee)).toEqual({ ok: true });
    expect(checkInputMint(terms({ token2022: true, transferHookProgram: HOOK }), hooked)).toEqual({ ok: true });
  });

  it.each([
    ['a hook our server did not mention', terms({ token2022: true }), hooked],
    ['a hook of another program than the one named', terms({ token2022: true, transferHookProgram: addressFrom(78) }), hooked],
    ['a hook named that the mint does not have', terms({ token2022: true, transferHookProgram: HOOK }), fee],
    ['a Token-2022 mint presented as a classic one', terms(), fee],
    ['a classic mint presented as Token-2022', terms({ token2022: true }), plain],
    ['an account that is not a mint', terms(), { owner: TOKEN, data: new Uint8Array(165) }],
    ['a mint owned by another program', terms(), { owner: addressFrom(9), data: mintBytes({ decimals: 6 }) }],
    ['a mint that could not be read', terms(), null],
    ['an extension the terms do not know of', terms({ token2022: true }), { owner: TOKEN_2022, data: mintBytes({ decimals: 6, extensions: [Uint8Array.from([0xfe, 0xff, 4, 0, 1, 2, 3, 4])] }) }],
  ])('refuses %s', (_name, sale, mint) => {
    const verdict = checkInputMint(sale, mint);
    expect(verdict.ok).toBe(false);
    expect(!verdict.ok && verdict.violations.map((v) => v.code)).toEqual(['input_mint_mismatch']);
  });
});
