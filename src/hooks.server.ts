/**
 * Server Hooks
 *
 * Normal mode: initialise Postgres + preload the embedding model.
 * EVAL_SERVER_MODE (collector container): initialise the SQLite collector store
 * and the bundled question set only — no Postgres, no Ollama, no model weights —
 * and gate routing to /api/external/*.
 */

import { error, type Handle } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { initializeDatabase } from '$lib/server/db/client';
import { preloadModel } from '$lib/server/embeddings/bge-m3';

const EVAL_SERVER_MODE = env.EVAL_SERVER_MODE === '1' || env.EVAL_SERVER_MODE === 'true';

let initialized = false;

async function initialize() {
  if (initialized) return;

  console.log('Initializing server...');

  if (EVAL_SERVER_MODE) {
    // Collector: keep the heavy deps out of this image entirely.
    const { getQuestionSet } = await import('$lib/server/collector/questions');
    const { getCollectorStore } = await import('$lib/server/collector/store');
    const dbPath = env.COLLECTOR_DB_PATH || '/app/data/collector.db';
    getQuestionSet(); // fail fast if questions.json is missing or invalid
    getCollectorStore(dbPath); // create the schema
    initialized = true;
    console.log('Collector initialization complete');
    return;
  }

  try {
    await initializeDatabase();
    console.log('Database initialized');

    preloadModel().catch((err) => {
      console.warn('Failed to preload embedding model:', err);
    });

    initialized = true;
    console.log('Server initialization complete');
  } catch (err) {
    console.error('Server initialization failed:', err);
    throw err;
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  await initialize();

  if (EVAL_SERVER_MODE) {
    const p = event.url.pathname;

    // Serve `/` ourselves: rendering the real page would query Postgres, which
    // this container does not have — it 500s and echoes internal table names
    // back to the partner. A static health response is what they actually want
    // when they open the URL to check the container is alive.
    if (p === '/') {
      return new Response(
        JSON.stringify(
          {
            service: 'rag-arena eval collector',
            status: 'ok',
            endpoints: [
              'GET /api/external/queries',
              'POST /api/external/run',
              'GET /api/external/report?sessionId=…',
            ],
            note: 'All endpoints require Authorization: Bearer $EVAL_API_KEY',
          },
          null,
          2
        ),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (!p.startsWith('/api/external/')) {
      throw error(404, 'Not found');
    }
  }

  return resolve(event);
};
