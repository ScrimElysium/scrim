// The chain adapter for Elysium (EVM, chain id 99901). The ledger only talks to this file.
import * as evm from './evm.js';

export const NAME = 'Elysium', NETWORK = evm.NETWORK, STABLE = evm.USDC, STABLE_SYMBOL = 'USDC', NATIVE_SYMBOL = 'HYPE', NATIVE_DECIMALS = 18;
export const PAYS = ['usdc', 'hype', 'token'];
const EXPLORER = 'https://elysium.kinetiq.xyz/explorer';
export const explorerTx = (tx) => EXPLORER + '/tx/' + tx;
export const explorerAddr = (a) => EXPLORER + '/address/' + a;
export const isAddress = evm.isAddress, isTx = evm.isTxHash, norm = (a) => evm.lower(a || '');
export const signer = (secret) => evm.signer(secret);
export function verifySignIn(address, message, signature) { try { return evm.lower(evm.recoverPersonal(message, String(signature))) === evm.lower(address); } catch { return false; } }
export const nativeUsd = () => evm.usdPrice(evm.WHYPE);
export const tokenUsd = (token) => evm.usdPrice(token);
export const tokenDecimals = (token) => evm.decimalsOf(token);
export const balanceOf = (owner, token) => evm.balanceOf(token, owner);
export const nativeBalance = async (owner) => BigInt(await evm.rpc('eth_getBalance', [owner, 'latest']));
export const assetOf = (pay, token) => (pay === 'usdc' ? STABLE : pay === 'token' ? token : pay === 'hype' ? null : undefined);
export const readPayment = (tx, wallet, treasury, asset) => evm.readPayment(tx, wallet, treasury, asset);
const hex = (n) => '0x' + BigInt(n).toString(16);
// The transaction the browser wallet sends: plain HYPE to the reserve, or a token transfer() to it.
export async function intent(wallet, treasury, pay, asset, atomic, decimals) {
  if (!asset) return { to: treasury, value: hex(atomic), data: '0x', atomic: String(atomic), decimals, chainId: evm.CHAIN_ID };
  return { to: asset, value: '0x0', data: evm.transferData(treasury, atomic), atomic: String(atomic), decimals, token: asset, chainId: evm.CHAIN_ID };
}
export const payOut = (key, to, asset, atomic) => (asset ? evm.send(key, asset, evm.transferData(to, BigInt(atomic))) : evm.send(key, to, '0x', BigInt(atomic)));
// Write one line onchain: a zero-value transaction from the reserve to itself, the text in its calldata.
export const seal = (key, text) => evm.send(key, key.address, '0x' + Buffer.from(text).toString('hex'));
