import { describe, expect, test, vi } from 'vitest';
import { getBtcTimeLockScript, getRgbppLockScript } from '@rgbpp-sdk/ckb';
import { makeBitcoinAPI } from '@mempool/mempool.js/lib/services/api';
import type { MempoolConfig } from '@mempool/mempool.js/lib/interfaces';
import type { Cradle } from '../../src/container';
import {
  BTC_GENESIS_BLOCK_HASHES,
  BTC_TESTNET4_SPV_START_BLOCK_HEIGHT,
  NetworkType,
  TestnetTypeMap,
} from '../../src/constants';
import BitcoinClient from '../../src/services/bitcoin';
import { MempoolClient } from '../../src/services/bitcoin/mempool';
import Unlocker from '../../src/services/unlocker';
import { getCellDepsNetworkKey } from '../../src/utils/cell-deps';

const mempoolOptions = vi.hoisted(() => [] as MempoolConfig[]);
vi.mock('@mempool/mempool.js', () => ({
  default: (options: MempoolConfig) => {
    mempoolOptions.push(options);
    return {};
  },
}));

const testnet3Genesis = '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943';
const testnet4Genesis = '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043';

describe('BTC Testnet4 support', () => {
  test('maps testnet4 to the SDK Testnet4 deployment, distinct from Testnet3', () => {
    expect(TestnetTypeMap[NetworkType.testnet4]).toBe('Testnet4');
    expect(getRgbppLockScript(false, 'Testnet4').codeHash).not.toBe(getRgbppLockScript(false, 'Testnet3').codeHash);
    expect(getBtcTimeLockScript(false, 'Testnet4').codeHash).not.toBe(getBtcTimeLockScript(false, 'Testnet3').codeHash);
  });

  test('selects the cell deps service key per BTC network without falling back to Testnet3', () => {
    expect(getCellDepsNetworkKey(true)).toBe('mainnet');
    expect(getCellDepsNetworkKey(true, 'Testnet4')).toBe('mainnet');
    expect(getCellDepsNetworkKey(false)).toBe('testnet');
    expect(getCellDepsNetworkKey(false, 'Testnet3')).toBe('testnet');
    expect(getCellDepsNetworkKey(false, 'Signet')).toBe('signet');
    expect(getCellDepsNetworkKey(false, 'Testnet4')).toBe('testnet4');
  });

  test.each([
    [NetworkType.testnet4, testnet4Genesis, undefined],
    [NetworkType.testnet4, testnet3Genesis, 'Bitcoin client is not running on testnet4'],
    [NetworkType.testnet, testnet4Genesis, 'Bitcoin client is not running on testnet'],
  ])('checks the %s genesis hash', async (network, genesis, error) => {
    expect(BTC_GENESIS_BLOCK_HASHES[NetworkType.testnet4]).toBe(testnet4Genesis);
    const client = { getBlockHeight: vi.fn().mockResolvedValue(genesis) } as unknown as BitcoinClient;
    const verify = BitcoinClient.prototype.checkNetwork.call(client, network);
    if (error) {
      await expect(verify).rejects.toThrow(error);
    } else {
      await expect(verify).resolves.toBeUndefined();
    }
  });

  test('starts BTC time lock unlocking at the Testnet4 SPV start height', () => {
    const unlocker = new Unlocker({
      env: { NETWORK: NetworkType.testnet4, UNLOCKER_CELL_BATCH_SIZE: 100 },
      ckb: { indexer: { collector: () => ({ collect: vi.fn() }) } },
    } as unknown as Cradle);
    expect(unlocker['btcSpvStartBlockHeight']).toBe(BTC_TESTNET4_SPV_START_BLOCK_HEIGHT);
  });

  test.each([
    ['testnet4', 'https://mempool.space', 'https://mempool.space/testnet4/api/'],
    ['testnet4', 'http://localhost:8999', 'http://localhost:8999/testnet4/api/'],
    ['testnet', 'https://mempool.space', 'https://mempool.space/testnet/api/'],
    ['signet', 'https://mempool.space', 'https://mempool.space/signet/api/'],
    ['mainnet', 'https://mempool.space', 'https://mempool.space/api/'],
  ])('points the %s mempool.space client at the network API (%s)', (network, baseURL, expected) => {
    mempoolOptions.length = 0;
    new MempoolClient(baseURL, { env: { NETWORK: network } } as unknown as Cradle);
    const { api } = makeBitcoinAPI(mempoolOptions[0]);
    expect(api.defaults.baseURL).toBe(expected);
  });
});
