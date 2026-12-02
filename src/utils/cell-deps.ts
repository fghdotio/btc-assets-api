import type { BTCTestnetType } from '@rgbpp-sdk/ckb';
import { CKBRawTransaction, CellDep } from '../routes/rgbpp/types';

export type CellDepsNetworkKey = 'mainnet' | 'testnet' | 'signet' | 'testnet4';

/**
 * Get the key of the typeid-contract-cell-deps service entry for the RGB++ and BTC time lock deployment
 * The `testnet` key holds the BTC Testnet3 deployment, so Signet and Testnet4 must use their own keys
 */
export function getCellDepsNetworkKey(isMainnet: boolean, btcTestnetType?: BTCTestnetType): CellDepsNetworkKey {
  if (isMainnet) {
    return 'mainnet';
  }
  switch (btcTestnetType) {
    case 'Signet':
      return 'signet';
    case 'Testnet4':
      return 'testnet4';
    default:
      return 'testnet';
  }
}

/**
 * Check and add cell dependency if needed
 * @param ckbRawTx - the CKB raw transaction to modify
 * @param latestCellDep - the latest cell dependency to add
 * @param required - whether the dependency is required
 * @returns true if the dependency was added, false otherwise
 */
export function addLatestCellDepIfNeeded(
  ckbRawTx: CKBRawTransaction,
  latestCellDep: CellDep,
  required: boolean,
): boolean {
  if (!required) {
    return false;
  }

  if (!latestCellDep) {
    throw new Error('Cell dependency is required but not provided');
  }

  // Check if cell dep already exists to avoid duplicates
  const hasLatestDep = ckbRawTx.cellDeps.some(
    (dep) =>
      dep.outPoint?.txHash === latestCellDep.outPoint?.txHash &&
      dep.outPoint?.index === latestCellDep.outPoint?.index &&
      dep.depType === latestCellDep.depType,
  );

  if (!hasLatestDep) {
    if (!latestCellDep.outPoint) {
      throw new Error('Cell dependency missing outPoint - cannot repair transaction');
    }

    ckbRawTx.cellDeps.unshift(latestCellDep, {
      ...latestCellDep,
      outPoint: { ...latestCellDep.outPoint, index: '0x1' },
    } as CellDep);

    return true;
  }

  return false;
}
