import { createIndexStatus } from '../helpers/indexStatus.js';

const status = createIndexStatus({ files: ['files'], symbols: ['symbols'], edges: ['edges'] });

export const getCodegraphStatus = status.get;
export const {
  markEnabled, markRootStarted, markRootProgress, markRootDone, markRootError, markAllDone, addRoot, removeRoot,
} = status;
