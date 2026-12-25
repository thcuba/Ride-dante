/**
 * Public API for the standalone AES67 Virtual Soundcard backend package.
 * React UI is exported separately via `./VirtualSoundcardView` so Node.js
 * entrypoints never load browser/TSX code.
 */

export {
  createVirtualSoundcardRouter,
  validateVirtualSoundcardConfig,
  virtualSoundcardManager,
} from './routes.ts';
export * from './aes67Engine.ts';
export type { HostNetworkInterface } from './types.ts';
