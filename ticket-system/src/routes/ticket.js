const express = require('express');
const router = express.Router();
const { buyTicketUnsafe, buyTicketSafe } = require('../redis');
const { publishToQueue } = require('../rabbitmq');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

/**
 * POST /buy/unsafe
 * Phase 1: Buys a ticket WITHOUT any lock — demonstrates Race Condition.
 */
router.post('/unsafe', async (req, res) => {
  try {
    const buyerId = req.body.buyerId || uuidv4();
    const result = await buyTicketUnsafe(buyerId);
    const status = result.success ? 200 : 409;
    res.status(status).json(result);
  } catch (err) {
    logger.error(`[ROUTE /buy/unsafe] ${err.message}`);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

/**
 * POST /buy/safe
 * Phase 2: Buys a ticket WITH Redis Distributed Lock (Mutex).
 */
router.post('/safe', async (req, res) => {
  try {
    const buyerId = req.body.buyerId || uuidv4();
    const result = await buyTicketSafe(buyerId);
    const status = result.success ? 200 : 409;
    res.status(status).json(result);
  } catch (err) {
    logger.error(`[ROUTE /buy/safe] ${err.message}`);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

/**
 * POST /buy/queue
 * Phase 2: Enqueues purchase request to RabbitMQ (Semaphore via worker).
 */
router.post('/queue', async (req, res) => {
  try {
    const buyerId = req.body.buyerId || uuidv4();
    const sent = await publishToQueue(buyerId);
    if (sent) {
      res.status(202).json({
        success: true,
        message: 'Purchase request queued',
        buyerId,
      });
    } else {
      res.status(503).json({
        success: false,
        message: 'Failed to enqueue request',
        buyerId,
      });
    }
  } catch (err) {
    logger.error(`[ROUTE /buy/queue] ${err.message}`);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

module.exports = router;
