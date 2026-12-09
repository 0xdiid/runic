import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { gameCacheRoot, readGame } from '../../tools/game.mjs';
import { cachePlugin, clientGame, gameClientAliases, gameFilesPlugin, gameHtmlPlugin, shaderPlugin, resourceHeaders, emscriptenUrlPlugin, waterMapsPlugin } from './tooling/vite-plugins.mjs';

// Game identity comes from the game manifest; RUNIC_GAME is a game dir relative to the repo root.
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const clientDir = fileURLToPath(new URL('.', import.meta.url));
const { dir: gameDir, game: manifest } = readGame(repoRoot);
const game = clientGame(manifest);

// Base and Base Sepolia, the only chains with character contracts.
const CHAIN_RPC = { 8453: 'https://mainnet.base.org', 84532: 'https://sepolia.base.org' };
const chainId = Number(process.env.RUNIC_CLIENT_CHAIN_ID || 84532);
if (!CHAIN_RPC[chainId]) throw new Error(`RUNIC_CLIENT_CHAIN_ID ${chainId} is not Base (8453) or Base Sepolia (84532)`);

export default defineConfig(() => ({
  // A game's own public folder (game.json `client.public`); other games serve only their declared files and cache.
  publicDir: manifest.client?.public ? path.join(gameDir, manifest.client.public) : false,
  define: {
    __RUNIC_GAME__: JSON.stringify(game),
    // Public: both go in the client bundle, so the RPC URL here must hold no API key.
    __CHARACTER_TOKEN__: JSON.stringify(process.env.RUNIC_CHARACTER_TOKEN || ''),
    __CHAIN_ID__: JSON.stringify(chainId),
    __CHAIN_RPC_URL__: JSON.stringify(process.env.RUNIC_CLIENT_RPC_URL || CHAIN_RPC[chainId]),
  },
  plugins: [react(), gameHtmlPlugin(manifest), shaderPlugin(), emscriptenUrlPlugin(), cachePlugin(gameCacheRoot(repoRoot, manifest)), gameFilesPlugin(gameDir, manifest), waterMapsPlugin(clientDir)],
  resolve: { alias: gameClientAliases(gameDir, manifest, clientDir), extensions: ['.web.ts', '.web.js', '.mts', '.ts', '.mjs', '.js', '.jsx', '.tsx', '.json'] },
  optimizeDeps: { rolldownOptions: { plugins: [emscriptenUrlPlugin()] } },
  server: { host: '127.0.0.1', port: 3000, strictPort: true, headers: resourceHeaders, ...(process.env.RUNIC_CLIENT_HMR === '0' ? { hmr: false } : {}) },
  preview: { host: '127.0.0.1', port: 3000, strictPort: true, headers: resourceHeaders },
  build: { outDir: 'build', target: 'es2020' },
  worker: { format: 'es', plugins: () => [shaderPlugin(), emscriptenUrlPlugin()] },
}));
