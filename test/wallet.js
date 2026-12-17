// Test wallets for Elysium: secp256k1 keys from a seed, personal_sign signatures, fake tx hashes.
import { createHash } from 'node:crypto';
import * as evm from '../server/evm.js';

export function wallet(n) {
  const k = evm.signer('0x' + createHash('sha256').update('test-wallet-' + n).digest('hex'));
  return { address: k.address, sign: (msg) => k.signPersonal(msg), tx: (i) => '0x' + createHash('sha256').update(`tx-${n}-${i}`).digest('hex') };
}
export const TREASURY = wallet(99).address;
