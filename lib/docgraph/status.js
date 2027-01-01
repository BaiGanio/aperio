import { createIndexStatus } from '../helpers/indexStatus.js';

const status = createIndexStatus({ docs: ['docCount', 'docs'], chunks: ['chunkCount', 'chunks'] });

export const getDocgraphStatus = status.get;
export const {
  markEnabled, markRootStarted, markRootProgress, markRootDone, markRootError, markAllDone, addRoot, removeRoot,
} = status;
