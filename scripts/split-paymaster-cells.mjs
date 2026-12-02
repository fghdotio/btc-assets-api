/* eslint-env node */
// Split a CKB address's plain cells into paymaster cells of exactly PAYMASTER_CELL_CAPACITY.
//
// Dry run (default) prints the plan; --send signs with PAYMASTER_PRIVATE_KEY and broadcasts.
//
//   node scripts/split-paymaster-cells.mjs [--ratio 0.8] [--fee-cells 2] [--fee-cell-ckb 200]
//                                          [--fee-rate 2000] [--address ckt1...] [--send]
//
// Reads NETWORK, CKB_RPC_URL, PAYMASTER_PRIVATE_KEY and PAYMASTER_CELL_CAPACITY from the environment or .env.
// Fee cells are plain cells smaller than PAYMASTER_CELL_CAPACITY that the BTC time lock unlocker uses to pay fees.
import 'dotenv/config';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';

const require = createRequire(import.meta.url);
const { config, helpers, hd, commons, Indexer, RPC } = require('@ckb-lumos/lumos');
const { blockchain } = require('@ckb-lumos/base');
const { bytes } = require('@ckb-lumos/codec');

const SHANNONS = 10n ** 8n;
const MIN_CHANGE = 61n * SHANNONS;

const { values: args } = parseArgs({
  options: {
    ratio: { type: 'string', default: '0.8' },
    'fee-cells': { type: 'string', default: '2' },
    'fee-cell-ckb': { type: 'string', default: '200' },
    'fee-rate': { type: 'string', default: '2000' },
    address: { type: 'string' },
    send: { type: 'boolean', default: false },
  },
});

const isMainnet = process.env.NETWORK === 'mainnet';
const lumosConfig = isMainnet ? config.MAINNET : config.TESTNET;
const rpcUrl = process.env.CKB_RPC_URL ?? (isMainnet ? 'https://mainnet.ckb.dev/rpc' : 'https://testnet.ckb.dev/rpc');
const privateKey = process.env.PAYMASTER_PRIVATE_KEY;
const cellCapacity = BigInt(process.env.PAYMASTER_CELL_CAPACITY ?? 316n * SHANNONS);
const ratio = Number(args.ratio);
const feeCells = BigInt(args['fee-cells']);
const feeCellCapacity = BigInt(Math.round(Number(args['fee-cell-ckb']) * 1e8));
const feeRate = BigInt(args['fee-rate']);

if (!(ratio > 0 && ratio <= 1)) throw new Error('--ratio must be in (0, 1]');
if (feeCells > 0n && (feeCellCapacity < MIN_CHANGE || feeCellCapacity >= cellCapacity)) {
  throw new Error('--fee-cell-ckb must be at least 61 CKB and below the paymaster cell capacity');
}

const secp = lumosConfig.SCRIPTS.SECP256K1_BLAKE160;
const keyLock = privateKey && {
  codeHash: secp.CODE_HASH,
  hashType: secp.HASH_TYPE,
  args: hd.key.privateKeyToBlake160(privateKey),
};
const keyAddress = keyLock && helpers.encodeToAddress(keyLock, { config: lumosConfig });
if (args.address && keyAddress && args.address !== keyAddress) {
  throw new Error(`PAYMASTER_PRIVATE_KEY belongs to ${keyAddress}, not ${args.address}`);
}
const address = args.address ?? keyAddress;
if (!address) throw new Error('Set PAYMASTER_PRIVATE_KEY or pass --address for a dry run');
if (args.send && !keyLock) throw new Error('--send requires PAYMASTER_PRIVATE_KEY');
const lock = helpers.parseAddress(address, { config: lumosConfig });

const format = (shannons) => `${(Number(shannons) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 })} CKB`;

// Spend every plain cell (no type, no data) of the address.
const indexer = new Indexer(rpcUrl, rpcUrl);
const inputs = [];
for await (const cell of indexer.collector({ lock, type: 'empty', outputDataLenRange: ['0x0', '0x1'] }).collect()) {
  inputs.push(cell);
}
const total = inputs.reduce((sum, cell) => sum + BigInt(cell.cellOutput.capacity), 0n);
if (inputs.length === 0) throw new Error(`No plain cells at ${address}`);

const count = (total * BigInt(Math.round(ratio * 1e6))) / 1_000_000n / cellCapacity;
const plain = (capacity) => ({ cellOutput: { capacity: '0x' + capacity.toString(16), lock }, data: '0x' });
const outputs = [
  ...Array.from({ length: Number(count) }, () => plain(cellCapacity)),
  ...Array.from({ length: Number(feeCells) }, () => plain(feeCellCapacity)),
];
const allocated = count * cellCapacity + feeCells * feeCellCapacity;

const build = (change) => {
  let skeleton = helpers.TransactionSkeleton({});
  skeleton = skeleton.update('inputs', (list) => list.push(...inputs));
  skeleton = skeleton.update('outputs', (list) => list.push(...outputs, plain(change)));
  skeleton = skeleton.update('cellDeps', (list) =>
    list.push({ outPoint: { txHash: secp.TX_HASH, index: secp.INDEX }, depType: secp.DEP_TYPE }),
  );
  const placeholder = bytes.hexify(blockchain.WitnessArgs.pack({ lock: '0x' + '00'.repeat(65) }));
  skeleton = skeleton.update('witnesses', (list) => list.push(placeholder, ...inputs.slice(1).map(() => '0x')));
  return skeleton;
};
const txSize = (skeleton) => {
  // +4 bytes for the transaction's offset in the block
  return blockchain.Transaction.pack(helpers.createTransactionFromSkeleton(skeleton)).byteLength + 4;
};

const size = txSize(build(total - allocated));
const fee = (BigInt(size) * feeRate + 999n) / 1000n;
const change = total - allocated - fee;
if (change < MIN_CHANGE) throw new Error(`Change ${format(change)} is below 61 CKB; lower --ratio or --fee-cells`);

console.log(`network:          ${isMainnet ? 'mainnet' : 'testnet'} (${rpcUrl})`);
console.log(`address:          ${address}`);
console.log(`inputs:           ${inputs.length} cells, ${format(total)}`);
console.log(`paymaster cells:  ${count} × ${format(cellCapacity)} = ${format(count * cellCapacity)}`);
console.log(`fee cells:        ${feeCells} × ${format(feeCellCapacity)}`);
console.log(`change:           ${format(change)}`);
console.log(`tx size / fee:    ${size} bytes / ${format(fee)} (${feeRate} shannons/KB)`);

if (!args.send) {
  console.log('\nDry run only. Re-run with --send to sign and broadcast.');
  process.exit(0);
}

let skeleton = build(change);
skeleton = commons.common.prepareSigningEntries(skeleton, { config: lumosConfig });
const signatures = skeleton
  .get('signingEntries')
  .map((entry) => hd.key.signRecoverable(entry.message, privateKey))
  .toArray();
const tx = helpers.sealTransaction(skeleton, signatures);
const rpc = new RPC(rpcUrl);
const txHash = await rpc.sendTransaction(tx, 'passthrough');
console.log(`\nsent: ${txHash}`);

for (let i = 0; i < 60; i++) {
  const status = (await rpc.getTransaction(txHash))?.txStatus?.status;
  if (status === 'committed') {
    console.log('committed');
    process.exit(0);
  }
  if (status === 'rejected') throw new Error('Transaction rejected');
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
console.log('Not committed after 5 minutes; check the transaction in the explorer.');
