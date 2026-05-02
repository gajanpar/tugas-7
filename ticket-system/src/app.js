const express = require('express');
const logger = require('./utils/logger');
const { initTicketStock, getTicketStock, redis } = require('./redis');
const { connectRabbitMQ, closeRabbitMQ } = require('./rabbitmq');
const ticketRoutes = require('./routes/ticket');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const INITIAL_TICKETS = parseInt(process.env.INITIAL_TICKETS, 10) || 100;

// Middleware
app.use(express.json());

// Request logging middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.debug(`${req.method} ${req.url} → ${res.statusCode} (${duration}ms)`);
  });
  next();
});

// Routes
app.use('/buy', ticketRoutes);

/**
 * GET /status — Returns current ticket stock and system health.
 */
app.get('/status', async (req, res) => {
  try {
    const stock = await getTicketStock();
    res.json({ sisa_tiket: stock, status: 'ok' });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * POST /reset — Resets ticket stock to INITIAL_TICKETS.
 */
app.post('/reset', async (req, res) => {
  try {
    const count = req.body.count || INITIAL_TICKETS;
    await initTicketStock(count);
    res.json({ message: `Stock reset to ${count}`, sisa_tiket: count });
  } catch (err) {
    res.status(500).json({ status: 'error', message: err.message });
  }
});

/**
 * Starts the Express server and initializes Redis + RabbitMQ.
 */
async function startServer() {
  try {
    // Initialize ticket stock in Redis
    await initTicketStock(INITIAL_TICKETS);

    // Connect to RabbitMQ
    await connectRabbitMQ();

    app.listen(PORT, () => {
      logger.info(`=== Ticket Booking System running on port ${PORT} ===`);
      logger.info(`Initial tickets: ${INITIAL_TICKETS}`);
      logger.info(`Endpoints:`);
      logger.info(`  POST /buy/unsafe  — No lock (Race Condition demo)`);
      logger.info(`  POST /buy/safe    — Redis Mutex (Distributed Lock)`);
      logger.info(`  POST /buy/queue   — RabbitMQ Semaphore (prefetch=1)`);
      logger.info(`  GET  /status      — Current ticket stock`);
      logger.info(`  POST /reset       — Reset ticket stock`);
    });
  } catch (err) {
    logger.error(`Failed to start server: ${err.message}`);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down...');
  await closeRabbitMQ();
  await redis.quit();
  process.exit(0);
});

startServer();

module.exports = app;
