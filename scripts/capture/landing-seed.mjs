// Records the transactions that set up the project's own test wallet for the demonstration (planning/R19_SEED_RECORD.md), so that
// the landing page's disclosure (the date and the counts of tokens bought and minted) is computed from the chain. Read-only
// requests to Solana's public keyless mainnet RPC, one at a time with a pause. Each answer is kept whole except its logs, which
// nothing reads. Run: node scripts/capture/landing-seed.mjs
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ORIGIN = 'https://api.mainnet-beta.solana.com';
const SIGNATURES = [
  '49gpFAx7G1p22zMZaBtCda48EzNb7Xv3ASrWvBeBYmhgDdgQGbSprw6Ld7pwPJN6EgZb1LbxM5sbERy36MbK2NPK',
  '2CazYEtnaqSAdewtfJKDNd9kWcRCX8si2Tg6ye1xCPwTiJo7mugZx5ZhVvakcjK89SjBVpqKfHfThxCQqGK8Ffv8',
  '2fwrSyVYbRgdxspLFGB9Rwx7MJUrPLZTu9ixkat1fu3wEz85bXkrhdk22gfxM8yx6BHaWKnBNt1gTPaxuhJM3kyb',
  'n1NcavdDJbAHffkhF4gzd6A7hRdS8CzGJu2xkzBoohFfiXgoCopQvMdsovmPSvtzc7STtz9WxAVekitGUbxEnb1',
  '2Ku5ru9ViAR9QYPRXZcRGx9jssmy3omLuR3pwchEWR4JAC3yobpSDJCrHR9fDoQsxXyNfVKmLu1WMGcLnUyoMHee',
  '2Ya8nuzkaQBeHSz5zHdmmQ7AwX8z93CvwYQ33Mmyixyd833UvrHZrnPYuV3zv6TZCeaEvFshxiZPiytcmuiSbScW',
  '41JC5hVUgsadyjRtqhKnF5nfY8ECea3esgKb3XLQpbdg7kKit8jHgDCmao7CF7UYYnrjZYaAXUkZutyj4wNeWr6C',
  '2jUYCt2u1R8c4YgBnDyRsPvjgJut7vWyRKXEiGrdmnSQD9PwjrSjdcwoTGhQ5cgb2FbbVYtqjnHUGoog9rcGPFeq',
  '52iHijtLTtNPmaGt3w7y5kgrBYA8ag1dzLvaCvrEiA8hBYNKoCWeftuBtWgG3E9qQguEWqzMjDqHcgd63nNHz7kc',
  '3o9ddRSWYpjADLjEvyV8kEuTe9hmRTBYYmgLpWd7fZGhTQmxZHap4oWiH9YYstH3pX4e4wtu6YaqiftLTBFP54LF',
  '2BdoPjpJAmRyKbPNPjCd3QFju1YQdFPtc4gCDxhCZTP4K3LxUV6duJWAMhQcdqeeYDoPTpQqsgLgQwvHVJ8GdDPq',
  'vseMiuAczZF66fXnHHubYZVao9LPkXUw6xfYC2EUxTbwv1wsseHUERoaaneuHUMTYft5RxrDEHKEnQAC96nfHLX',
  '52kt49FimXMB41GCQwDrkLcj1fb8kJgPUW2FF8zAP7YdKSQzg6CKrevcfHu3Q1QTHMNWmHwLo5pHt7xiETT4KttL',
  '3dNbHi2xzz7KW4HjnDecbt28yRwpiJyP54BeomM8XWpGZG289dF7cgtQ9hExx9nZRQrWspSzApVY12y85S43VwSd',
  '4kbeCkZbVu258zEhisa2Vgmc4e4RWv9ZZLS138bvn9fVbYbm2enwcFP1vbAXZTMpAKeVDKabVMPtXtvDQcp4qdtK',
  'mdahgvR4qnXF6EZhPGZJb5ue5Vf6XpJCvqkFG74Nwyzuy6YhHf4Npv5SPmxSQF9rKU7yRiHrNBdknHNPCBKtH8Y',
  '5fPKJu44EznnyvNrNLih9Y7Ui4vBrWS1DhtqCoHAKF5rpB3icvMnfnu9EVUdTUoYdGu6U4nfvzg7DG6QrWK9c8AJ',
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const answers = [];
for (const signature of SIGNATURES) {
  const requestBody = { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] };
  let body = null;
  for (let attempt = 0; attempt < 2 && !body?.result; attempt += 1) {
    const response = await fetch(ORIGIN, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody), signal: AbortSignal.timeout(30_000) });
    if (response.status === 429 && attempt === 0) await sleep(15_000);
    else body = await response.json();
  }
  if (!body?.result) throw new Error(`no record for ${signature.slice(0, 8)}`);
  delete body.result.meta.logMessages;
  answers.push(body.result);
  await sleep(2_500);
}

const fixture = {
  provenance: { upstream: 'solana-rpc', kind: 'recorded', origin: ORIGIN, method: 'POST', path: '/', query: {}, capturedAt: new Date().toISOString(), script: 'scripts/capture/landing-seed.mjs', requestBody: SIGNATURES, note: 'getTransaction for each signature; results in order, logMessages removed. Transactions of the project’s own test wallet, public on chain' },
  response: { status: 200, headers: {}, body: answers },
};
writeFileSync(fileURLToPath(new URL('../../test/fixtures/solana-rpc/seed-transactions.json', import.meta.url)), `${JSON.stringify(fixture)}\n`);
const day = (t) => new Date(t * 1000).toISOString();
console.log(answers.length, 'recorded;', day(Math.min(...answers.map((a) => a.blockTime))), 'to', day(Math.max(...answers.map((a) => a.blockTime))), '| failed:', answers.filter((a) => a.meta.err !== null).length);
