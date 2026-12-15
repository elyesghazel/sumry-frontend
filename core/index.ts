/**
 * Sumry shared core: API client, types, analytics, formatting and the derived numbers both
 * apps show. Pure TypeScript - no React, DOM or React Native imports. The web repo holds
 * the source; scripts/sync-core.sh vendors it into the phone app.
 */
export * from './types';
export * from './api';
export * from './format';
export * from './analytics';
export * from './today';
export * from './pots';
export * from './iban';
export * from './importing';
export * from './receivables';
export * from './plan';
export * from './subscriptions';
export * from './admin';
export * from './markdown';
