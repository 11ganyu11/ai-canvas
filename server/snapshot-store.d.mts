/**
 * 给 `server/snapshot-store.mjs` 配的类型声明。
 *
 * 服务端代码保持**纯 JS + 零依赖**（`node server/sync.mjs` 直接就能跑），
 * 但测试是 TypeScript，所以在这里把它的形状说清楚 —— 一处声明，测试和文档都靠它。
 */

export interface SnapshotStore {
  kind: 'memory' | 'redis';
  get(room: string): Promise<string | null>;
  put(room: string, value: string): Promise<void>;
  close(): Promise<void>;
}

export interface MemorySnapshotStore extends SnapshotStore {
  kind: 'memory';
  size(): number;
}

export interface RedisSnapshotStoreOptions {
  url: string;
  password?: string;
  ttlSeconds?: number;
}

export interface DecodedReply {
  value?: unknown;
  rest?: Buffer;
  error?: Error;
  need?: boolean;
}

export function snapshotKey(room: string): string;
export function encodeCommand(args: readonly (string | number)[]): Buffer;
export function decodeReply(buffer: Buffer): DecodedReply;
export function createRedisSnapshotStore(options: RedisSnapshotStoreOptions): SnapshotStore;
export function createMemorySnapshotStore(options?: { ttlSeconds?: number }): MemorySnapshotStore;
export function createSnapshotStore(env?: Record<string, string | undefined>): SnapshotStore;