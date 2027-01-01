require('dotenv').config();
const app = require('./app');
const pool = require('./db');

const port = process.env.PORT || 3000;

// Local / Render entrypoint only. Vercel uses api/index.js (serverless)
// and must NOT call app.listen().
if (require.main === module) {
  // Do not accept traffic until the session timezone and required schema have
  // been validated. A failure here means the database is unsafe to serve.
  pool.ensureReady()
    .then(() => {
      const server = app.listen(port, () => {
        console.log(`Backend API running on port ${port}`);
        console.log('Database ready (UTC session, required schema present).');
        const { startReminderWorker } = require('./utils/reminders');
        startReminderWorker();
      });

      async function shutdown(signal) {
        console.log(`Received ${signal}, shutting down gracefully...`);
        const { stopReminderWorker } = require('./utils/reminders');
        stopReminderWorker();
        server.close(async () => {
          try {
            await pool.end();
          } finally {
            process.exit(0);
          }
        });
        setTimeout(() => process.exit(1), 10_000).unref();
      }
      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      console.error('Refusing to start: database validation failed.');
      console.error(err.message);
      process.exit(1);
    });
}

module.exports = app;
