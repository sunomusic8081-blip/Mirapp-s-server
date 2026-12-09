import 'dotenv/config';
import app from './server-app.js';
import { initDatabase, pool } from './server-db.js';

const port = Number(process.env.PORT || 3000);

async function start() {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
    throw new Error('Configure JWT_SECRET com pelo menos 32 caracteres nas variáveis do Render.');
  }
  await initDatabase();
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[mirapps] API pronta na porta ${port}`);
  });

  const shutdown = async (signal) => {
    console.log(`[mirapps] Recebido ${signal}; encerrando...`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((error) => {
  console.error('[mirapps] Falha ao iniciar:', error.message);
  process.exit(1);
});
